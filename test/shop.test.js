import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createAccount, hashPassword } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/database.js";
import { periodOf } from "../server/shop.js";

const password = "test-password-123";
const passwordHash = hashPassword(password);
const image = {
  type: "image/png",
  base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQZkAAAAASUVORK5CYII=",
};

async function fixture(t) {
  const db = openDatabase(":memory:");
  const accounts = {};
  for (const role of ["parent", "child"]) {
    for (const index of [1, 2]) {
      const username = role + index;
      accounts[username] = createAccount(db, { role, username, passwordHash, name: username, tone: "sun" });
    }
  }
  let now = new Date("2026-12-13T15:59:59Z");
  const server = createApp(db, { clock: () => now }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  function client() {
    let cookie;
    return async (path, { method = "GET", data, expect = 200, overrideOrigin, headers = {} } = {}) => {
      const response = await fetch(origin + "/api" + path, {
        method,
        headers: {
          ...(method === "GET" ? {} : { Origin: overrideOrigin ?? origin }),
          ...(data ? { "Content-Type": "application/json" } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
        body: data ? JSON.stringify(data) : undefined,
      });
      if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
      const type = response.headers.get("content-type");
      const result = type?.startsWith("image/")
        ? { type, base64: Buffer.from(await response.arrayBuffer()).toString("base64") }
        : await response.json();
      if (Array.isArray(expect)) {
        assert.ok(expect.includes(response.status), method + " " + path + ": " + JSON.stringify(result));
        return { status: response.status, result };
      }
      assert.equal(response.status, expect, method + " " + path + ": " + JSON.stringify(result));
      return result;
    };
  }
  async function login(username, role = username.replace(/\d+$/, "")) {
    const call = client();
    const data = role === "child" ? { childId: accounts[username], role } : { username, password, role };
    await call("/session", { method: "POST", data });
    return call;
  }
  return { accounts, client, login, advance: date => { now = new Date(date); } };
}

const post = (call, path, data, expect) => call(path, { method: "POST", data, expect });
const patch = (call, path, data, expect) => call(path, { method: "PATCH", data, expect });

test("children can sign in and switch by selection while parent accounts still require passwords", async t => {
  const { accounts, client, login } = await fixture(t);
  const anonymous = client();
  await anonymous("/state", { expect: 401 });
  assert.deepEqual((await anonymous("/parents/options")).parents, [
    { username: "parent1", name: "parent1" },
    { username: "parent2", name: "parent2" },
  ]);
  const choices = await anonymous("/children/options");
  assert.deepEqual(choices.children, [
    { id: accounts.child1, username: "child1", name: "child1" },
    { id: accounts.child2, username: "child2", name: "child2" },
  ]);
  await post(anonymous, "/session", { childId: accounts.parent1, role: "child" }, 404);
  await post(anonymous, "/session", { childId: "", role: "child" }, 400);
  await post(anonymous, "/session", { username: "parent1", role: "parent" }, 401);
  await post(anonymous, "/session", { username: "child1", password, role: "parent" }, 401);
  await anonymous("/session", { method: "POST", data: { username: "parent1", role: "parent", password },
    overrideOrigin: "http://different.example", expect: 403 });
  const family = await login("parent1");
  const oldParentSession = await login("parent1");
  const child = await login("child1");
  const sibling = await login("child2");
  const starting = await child("/state");
  assert.deepEqual(starting.children.map(account => account.id), [accounts.child1]);
  assert.equal(starting.children[0].balance, 0);
  assert.deepEqual(starting.products, []);
  await post(child, "/tasks", {}, 403);
  await family("/products/missing", { method: "PATCH", data: {}, headers: { "X-Points-Account": accounts.parent2 }, expect: 409 });
  await patch(child, "/account", { username: "parent1" }, 409);
  await patch(child, "/account", { username: "child1", name: "   " }, 400);
  await patch(child, "/account", { username: "child1", tone: "invalid" }, 400);
  await patch(child, "/account", { username: "child1", password: "not-a-child-password" }, 400);
  assert.equal((await child("/state")).viewer.name, "child1");
  await patch(child, "/account", { username: "reader", name: " 小禾 ", tone: "lavender", role: "parent" });
  const { viewer } = await child("/state");
  assert.deepEqual(viewer, { id: accounts.child1, role: "child", username: "reader", name: "小禾", tone: "lavender", avatar: null });
  assert.equal((await family("/state")).children.find(user => user.id === accounts.child1).name, "小禾");
  const updatedChoices = (await anonymous("/children/options")).children;
  assert.deepEqual(updatedChoices[0], { id: accounts.child1, name: "小禾", username: "reader" });
  await child("/session", { method: "POST", data: { childId: accounts.child2, role: "child" },
    headers: { "X-Points-Account": accounts.child1 } });
  assert.deepEqual((await child("/state")).children.map(account => account.id), [accounts.child2]);
  await child("/session", { method: "POST", data: { childId: accounts.child1, role: "child" },
    headers: { "X-Points-Account": accounts.child1 }, expect: 409 });
  assert.equal((await sibling("/state")).viewer.id, accounts.child2);

  await patch(family, "/account", { username: "parent1", name: "妈妈" }, 400);
  await patch(family, "/account", { username: "mum", name: "妈妈", currentPassword: password, password: "new-parent-password" });
  assert.equal((await family("/state")).viewer.name, "妈妈");
  await oldParentSession("/state", { expect: 401 });
  assert.deepEqual((await anonymous("/parents/options")).parents[0], { username: "mum", name: "妈妈" });
  await post(anonymous, "/session", { username: "parent1", password: "new-parent-password", role: "parent" }, 401);
  await post(anonymous, "/session", { username: "mum", password, role: "parent" }, 401);
  await post(anonymous, "/session", { username: "mum", password: "new-parent-password", role: "parent" });
  const selectedParent = { "X-Points-Account": accounts.parent1 };
  await anonymous("/session", { method: "POST", data: { username: "parent2", password: "new-parent-password", role: "parent" },
    headers: selectedParent, expect: 401 });
  assert.equal((await anonymous("/state")).viewer.id, accounts.parent1);
  await anonymous("/session", { method: "POST", data: { username: "parent2", password, role: "parent" },
    headers: selectedParent });
  assert.equal((await anonymous("/state")).viewer.id, accounts.parent2);
  await anonymous("/session", { method: "POST", data: { username: "mum", password: "new-parent-password", role: "parent" },
    headers: selectedParent, expect: 409 });
  const added = await post(family, "/children", { username: "child3", name: "新用户", tone: "leaf" });
  await post(child, "/session", { childId: added.id, role: "child" });
  assert.equal((await child("/state")).viewer.id, added.id);
});

test("a child's uploaded avatar is visible to parents and can be replaced or removed", async t => {
  const { accounts, client, login } = await fixture(t);
  const child = await login("child1");
  const parent = await login("parent1");
  const stranger = client();
  await patch(child, "/account", { username: "child1", avatar: image });
  const first = (await child("/state")).viewer.avatar;
  assert.match(first, /^\/api\/images\//);
  const asset = first.slice("/api".length);
  await stranger(asset, { expect: 401 });
  assert.deepEqual(await parent(asset), image);
  assert.equal((await parent("/state")).children.find(user => user.id === accounts.child1).avatar, first);
  await patch(child, "/account", { username: "child1", avatar: { ...image, type: "image/jpeg" } }, 400);
  await patch(child, "/account", { username: "child1", name: "Updated" });
  assert.equal((await child("/state")).viewer.avatar, first);
  await patch(child, "/account", { username: "child1", avatar: image });
  const second = (await child("/state")).viewer.avatar;
  assert.notEqual(second, first);
  await parent(asset, { expect: 404 });
  await patch(child, "/account", { username: "child1", avatar: null });
  assert.equal((await child("/state")).viewer.avatar, null);
  await child(second.slice("/api".length), { expect: 404 });
  await patch(parent, "/account", { username: "parent1", avatar: image }, 400);
  assert.equal((await parent("/state")).viewer.avatar, null);
  await patch(parent, "/account", { username: "parent1", avatar: image, tone: "lavender", currentPassword: password });
  const { viewer } = await parent("/state");
  assert.equal(viewer.tone, "lavender");
  assert.deepEqual(await parent(viewer.avatar.slice("/api".length)), image);
});

test("Beijing date and Monday rollover are independent of server timezone", () => {
  const sunday = new Date("2026-12-13T15:59:59Z");
  const monday = new Date("2026-12-13T16:00:00Z");
  assert.equal(periodOf("once", monday), "once");
  assert.equal(periodOf("daily", sunday), "2026-12-13");
  assert.equal(periodOf("daily", monday), "2026-12-14");
  assert.equal(periodOf("weekly", sunday), "2026-12-07");
  assert.equal(periodOf("weekly", monday), "2026-12-14");
  assert.equal(periodOf("weekly", new Date("2027-01-01T00:00:00Z")), "2026-12-28");
});

test("products can save a built-in picture by index and retry creation safely", async t => {
  const { login } = await fixture(t);
  const parent = await login("parent1");
  const child = await login("child1");
  const input = { name: "iPad", type: "time", minutes: 30, cost: 8, stock: 5, template: 1, clientKey: randomUUID() };
  await post(parent, "/products", { ...input, template: 6 }, 400);
  await post(parent, "/products", { ...input, image }, 400);
  const created = await post(parent, "/products", input);
  assert.equal((await post(parent, "/products", input)).id, created.id);
  const { products } = await child("/state");
  assert.equal(products.length, 1);
  assert.equal(products[0].photo, 1);
  assert.equal(products[0].image, null);
  assert.equal(products[0].stock, 5);
  const path = "/products/" + created.id;
  await patch(parent, path, { ...input, template: null, image, revision: 1, expectedStock: 5 });
  const updated = (await child("/state")).products[0];
  assert.equal(updated.photo, null);
  assert.deepEqual(await child(updated.image.slice("/api".length)), image);
  await patch(parent, path, { ...input, template: 0, revision: 2, expectedStock: 5 });
  const restored = (await child("/state")).products[0];
  assert.equal(restored.photo, 0);
  assert.equal(restored.image, null);
});

test("task rewards enforce one award per child and period, with rejects and old approvals", async t => {
  const { accounts, login, advance } = await fixture(t);
  const parent = await login("parent1");
  const otherParent = await login("parent2");
  const child = await login("child1");
  const sibling = await login("child2");
  for (const frequency of ["once", "daily", "weekly"]) {
    await post(parent, "/tasks", { title: frequency, frequency, points: 10, assigneeId: accounts.child1 });
  }
  assert.equal((await sibling("/state")).tasks.length, 0);
  const task = async frequency => (await child("/state")).tasks.find(entry => entry.frequency === frequency);
  const submit = (entry, expect) => post(child, "/tasks/" + entry.id + "/submissions",
    { periodKey: entry.periodKey, clientKey: randomUUID() }, expect);
  const onceTask = await task("once");
  const rejected = await submit(onceTask);
  await patch(parent, "/requests/" + rejected.id, { decision: "reject", note: "Complete the whole task." });
  const revised = await submit(onceTask);
  const approval = { decision: "approve", points: 999 };
  const requestPath = "/requests/" + revised.id;
  const results = await Promise.all([
    patch(parent, requestPath, approval, [200, 409]),
    patch(otherParent, requestPath, approval, [200, 409]),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  await submit(onceTask, 409);
  const sundayTask = await task("daily");
  const sunday = await submit(sundayTask);
  const weekTask = await task("weekly");
  const week = await submit(weekTask);
  advance("2026-12-13T16:00:00Z");
  await submit(sundayTask, 409);
  await submit(weekTask, 409);
  const monday = await submit(await task("daily"));
  const newWeek = await submit(await task("weekly"));
  for (const entry of [sunday, week, monday, newWeek]) {
    await patch(parent, "/requests/" + entry.id, { decision: "approve" });
  }
  const snapshot = await child("/state");
  assert.equal(snapshot.children[0].balance, 50);
  assert.equal(snapshot.ledger.length, 5);
  assert.equal(snapshot.requests.find(entry => entry.id === rejected.id).note, "Complete the whole task.");
  assert.deepEqual((await sibling("/state")).requests, []);
});

test("requests and orders update balances and stock atomically across sessions", async t => {
  const { login } = await fixture(t);
  const parent = await login("parent1");
  const child = await login("child1");
  const sibling = await login("child2");
  for (const account of [child, sibling]) {
    const application = { reason: "Reviewed homework", points: 20, clientKey: randomUUID() };
    const entry = await post(account, "/requests", application);
    assert.equal((await post(account, "/requests", application)).id, entry.id);
    await patch(parent, "/requests/" + entry.id, { decision: "approve", points: 80 });
  }
  await post(parent, "/products", { name: "Book", type: "item", cost: 65, stock: 1, image });
  const [product] = (await child("/state")).products;
  const redemption = () => ({ productId: product.id, revision: product.revision, clientKey: randomUUID() });
  const contenders = [{ account: child, payload: redemption() }, { account: sibling, payload: redemption() }];
  const outcomes = await Promise.all(contenders.map(({ account, payload }) => post(account, "/orders", payload, [200, 409])));
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 409]);
  const winnerIndex = outcomes.findIndex(result => result.status === 200);
  const { id } = outcomes[winnerIndex].result;
  const { account: winner, payload } = contenders[winnerIndex];
  const loser = contenders[1 - winnerIndex].account;
  assert.equal((await post(winner, "/orders", payload)).id, id);
  assert.equal((await winner("/state")).children[0].balance, 15);
  assert.equal((await parent("/state")).products[0].stock, 0);
  assert.equal((await loser("/state")).orders.length, 0);
  await patch(parent, "/products/" + product.id, {
    name: "Book edited", type: "item", cost: 70, stock: 1, expectedStock: 1, revision: product.revision,
  }, 409);
  await patch(parent, "/orders/" + id, { decision: "refund" });
  await patch(parent, "/orders/" + id, { decision: "refund" }, 409);
  assert.equal((await winner("/state")).children[0].balance, 80);
  assert.deepEqual((await winner("/state")).ledger.map(entry => entry.amount), [65, -65, 80]);
  assert.equal((await parent("/state")).products[0].stock, 1);
  await patch(parent, "/products/" + product.id, {
    name: "Renamed book", type: "item", cost: 70, stock: 1, expectedStock: 1, revision: product.revision,
  });
  await post(loser, "/orders", redemption(), 409);
  const [current] = (await loser("/state")).products;
  const renewed = await post(loser, "/orders", { ...redemption(), revision: current.revision });
  await patch(parent, "/orders/" + renewed.id, { decision: "deliver" });
  await patch(parent, "/orders/" + renewed.id, { decision: "refund" }, 409);
  assert.equal((await loser("/state")).children[0].balance, 10);
  assert.equal((await winner("/state")).orders[0].title, "Book");
});

test("coupons are private, single-use, expire at the deadline and return on refund", async t => {
  const { accounts, login, advance } = await fixture(t);
  const parent = await login("parent1");
  const child = await login("child1");
  const sibling = await login("child2");
  const issue = { childId: accounts.child1, discount: 5, expiresAt: "2026-12-13T16:00:00.000Z", clientKey: randomUUID() };
  await post(child, "/coupons", issue, 403);
  for (const invalid of [{ discount: 0 }, { discount: 10 }, { discount: 1.5 }, { childId: accounts.parent1 },
    { expiresAt: "invalid" }, { expiresAt: "2026-12-13T15:59:59.000Z" }]) {
    await post(parent, "/coupons", { ...issue, ...invalid }, 400);
  }
  const { id: couponId } = await post(parent, "/coupons", issue);
  assert.equal((await post(parent, "/coupons", issue)).id, couponId);
  assert.equal((await sibling("/state")).coupons.length, 0);
  assert.equal((await parent("/state")).coupons.length, 1);
  for (const account of [child, sibling]) {
    const request = await post(account, "/requests", { points: 10, reason: "Reading", clientKey: randomUUID() });
    await patch(parent, "/requests/" + request.id, { decision: "approve", points: 10 });
  }
  await post(parent, "/products", { name: "Book", type: "item", cost: 7, stock: 3, image });
  const [product] = (await child("/state")).products;
  const order = () => ({ couponId, productId: product.id, revision: product.revision, clientKey: randomUUID() });
  await post(sibling, "/orders", order(), 409);
  const payload = order();
  const { id } = await post(child, "/orders", payload);
  assert.equal((await post(child, "/orders", payload)).id, id);
  await post(child, "/orders", order(), 409);
  const used = await child("/state");
  assert.equal(used.coupons[0].status, "used");
  assert.equal(used.children[0].balance, 6);
  assert.equal(used.orders[0].cost, 4);
  assert.equal(used.orders[0].product.cost, 7);
  assert.equal(used.orders[0].discount, 5);
  assert.equal(used.products[0].stock, 2);
  await patch(parent, "/orders/" + id, { decision: "refund" });
  const restored = await child("/state");
  assert.equal(restored.coupons[0].status, "available");
  assert.equal(restored.children[0].balance, 10);
  const again = await post(child, "/orders", order());
  advance(issue.expiresAt);
  await patch(parent, "/orders/" + again.id, { decision: "refund" });
  await post(child, "/orders", order(), 409);
  const expired = await child("/state");
  assert.equal(expired.coupons[0].status, "expired");
  assert.equal(expired.children[0].balance, 10);
  assert.equal(expired.products[0].stock, 3);
});

test("a 9折 coupon saves one point on a 5-point poster and is preserved at the price floor", async t => {
  const { accounts, login } = await fixture(t);
  const parent = await login("parent1");
  const child = await login("child1");
  const req = await post(child, "/requests", { points: 8, reason: "Reading", clientKey: randomUUID() });
  await patch(parent, "/requests/" + req.id, { decision: "approve", points: 8 });
  const { id: couponId } = await post(parent, "/coupons", {
    childId: accounts.child1, discount: 9, expiresAt: "2026-12-27T13:21:00.000Z", clientKey: randomUUID(),
  });
  for (const cost of [1, 5]) {
    const { id: productId } = await post(parent, "/products", { name: "Poster", type: "item", cost, template: 0 });
    await post(child, "/orders", { productId, revision: 1, couponId, clientKey: randomUUID() }, cost === 1 ? 409 : 200);
    const state = await child("/state");
    assert.equal(state.coupons[0].status, cost === 1 ? "available" : "used");
    assert.equal(state.children[0].balance, cost === 1 ? 8 : 4);
    if (cost === 5) assert.equal(state.orders[0].cost, 4);
  }
});

test("limited tasks close at Beijing midnight, preserving pending approvals and awarding one coupon", async t => {
  const { login, advance } = await fixture(t);
  const parent = await login("parent1");
  const child = await login("child1");
  const sibling = await login("child2");
  const input = { title: "Poster", frequency: "limited", deadline: "2026-12-13",
    rewardType: "coupon", discount: 8, validDays: 7 };
  for (const invalid of [{ deadline: null }, { deadline: "2026-12-12" }, { deadline: "2027-02-29" },
    { discount: 10 }, { validDays: 0 }, { validDays: 2.5 }, { rewardType: "cash" }]) {
    await post(parent, "/tasks", { ...input, ...invalid }, 400);
  }
  await post(parent, "/tasks", input);
  const [task] = (await child("/state")).tasks;
  assert.equal(task.expired, false);
  assert.equal(task.points, null);
  const submit = (who, expect) => post(who, "/tasks/" + task.id + "/submissions",
    { periodKey: task.periodKey, clientKey: randomUUID(), discount: 1 }, expect);
  const { id } = await submit(child);
  await submit(child, 409);
  const rejected = await submit(sibling);
  await patch(parent, "/requests/" + rejected.id, { decision: "reject" });
  advance("2026-12-13T16:00:00Z");
  assert.deepEqual((await child("/state")).tasks, []);
  assert.deepEqual((await sibling("/state")).tasks, []);
  const history = await parent("/state");
  assert.equal(history.tasks[0].expired, true);
  assert.equal(history.requests.find(request => request.id === id).status, "pending");
  assert.equal((await child("/state")).requests[0].id, id);
  await submit(sibling, 409);
  await patch(parent, "/requests/" + id, { decision: "approve", points: 100 });
  await patch(parent, "/requests/" + id, { decision: "approve" }, 409);
  const state = await child("/state");
  assert.equal(state.requests[0].awardedPoints, null);
  assert.equal(state.ledger.length, 0);
  assert.equal(state.coupons.length, 1);
  assert.equal(state.coupons[0].discount, 8);
  assert.equal(state.coupons[0].expiresAt, "2026-12-20T16:00:00.000Z");
  assert.equal((await sibling("/state")).coupons.length, 0);
});

test("daily coupon tasks renew and limited points tasks pay points", async t => {
  const { login, advance } = await fixture(t);
  const parent = await login("parent1");
  const child = await login("child1");
  await post(parent, "/tasks", { title: "Read", frequency: "daily", rewardType: "coupon", discount: 5, validDays: 3 });
  await post(parent, "/tasks", { title: "Run", frequency: "limited", points: 12, deadline: "2026-12-13" });
  for (const time of ["2026-12-13T15:59:59Z", "2026-12-13T16:00:00Z"]) {
    advance(time);
    for (const task of (await child("/state")).tasks) {
      const entry = await post(child, "/tasks/" + task.id + "/submissions",
        { clientKey: randomUUID(), periodKey: task.periodKey });
      await patch(parent, "/requests/" + entry.id, { decision: "approve" });
    }
  }
  const state = await child("/state");
  assert.equal(state.children[0].balance, 12);
  assert.equal(state.coupons.length, 2);
});

test("only parents can permanently remove offline products, preserving pending orders", async t => {
  const { login } = await fixture(t);
  const parent = await login("parent1");
  const child = await login("child1");
  const input = { name: "Poster", type: "item", cost: 5, stock: 1, template: 0 };
  const { id } = await post(parent, "/products", input);
  const path = "/products/" + id;
  await post(parent, path + "/remove", { revision: 1 }, 409);
  const req = await post(child, "/requests", { reason: "Reading", points: 5, clientKey: randomUUID() });
  await patch(parent, "/requests/" + req.id, { decision: "approve", points: 5 });
  const order = await post(child, "/orders", { productId: id, revision: 1, clientKey: randomUUID() });
  await patch(parent, path + "/availability", { active: false, revision: 1 });
  await post(child, path + "/remove", { revision: 2 }, 403);
  await post(parent, path + "/remove", { revision: 1 }, 409);
  await post(parent, path + "/remove", { revision: 2 });
  const [removed] = (await parent("/state")).products;
  assert.ok(removed.removedAt);
  assert.equal(removed.active, false);
  const revision = removed.revision;
  await post(parent, path + "/remove", { revision }, 409);
  await patch(parent, path + "/availability", { active: true, revision }, 409);
  await patch(parent, path, { ...input, revision, expectedStock: 0 }, 409);
  await patch(parent, "/orders/" + order.id, { decision: "refund" });
  const state = await child("/state");
  assert.equal(state.products.length, 0);
  assert.equal(state.orders[0].product.name, input.name);
  assert.equal(state.children[0].balance, 5);
  await post(child, "/orders", { productId: id, revision, clientKey: randomUUID() }, 409);
});
