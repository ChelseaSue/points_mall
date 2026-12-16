import express from "express";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import {
  createAccount, endSession, hashPassword, HttpError, loginThrottle, matchesPassword,
  newPassword, newUsername, requireAvailableUsername, sessionUser, startSession, usernameOf,
} from "./accounts.js";
import { transaction } from "./database.js";
import { decodeImage, storeImage } from "./images.js";
import {
  changeAvailability, cleanText, decideOrder, decideRequest, publishTask,
  issueCoupon, redeemProduct, removeProduct, saveProduct, shopState, submitRequest,
} from "./shop.js";

const frontend = fileURLToPath(new URL("../family-points-shop-ui/", import.meta.url));
const safeMethods = new Set(["GET", "HEAD"]);
const avatarTones = new Set(["leaf", "sun", "lavender"]);
const body = req => req.body ?? {};
const ok = (res, id) => res.json({ ok: true, ...(id ? { id } : {}) });

function verifyBrowserAccount(req, account) {
  const expected = req.get("x-points-account");
  if (expected && expected !== account?.id) {
    throw new HttpError(409, "此浏览器的账号已切换，请刷新页面。");
  }
}

function safeHost(host) {
  if (typeof host !== "string" || !/^[a-z0-9.]+(?::[0-9]{1,5})?$/.test(host)) return false;
  const [name] = host.split(":");
  return name === "localhost" || isIP(name) === 4;
}

export function createApp(db, { clock = () => new Date() } = {}) {
  const app = express();
  const limitLogin = loginThrottle();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "img-src 'self' data: blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
    });
    const host = req.get("host");
    if (!safeHost(host)) return next(new HttpError(400, "请使用商城的局域网 IP 地址访问。"));
    if (!safeMethods.has(req.method) && req.get("origin") !== "http://" + host) {
      return next(new HttpError(403, "请从商城页面提交操作。"));
    }
    next();
  });

  app.get("/", (_req, res) => res.sendFile("index.html", { root: frontend, maxAge: 0 }));
  for (const path of ["app.js", "styles.css", "assets/rewards.png", "assets/rewards.jpg"]) {
    app.get("/" + path, (_req, res) => res.sendFile(path, { root: frontend, maxAge: 0 }));
  }
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/api/health", (_req, res) => {
    const ready = Boolean(db.prepare("SELECT 1 FROM users WHERE role = 'parent' LIMIT 1").get());
    res.status(ready ? 200 : 503).json({ status: ready ? "ok" : "setup-required" });
  });
  app.use("/api", express.json({ limit: "8mb" }));

  app.get("/api/children/options", (_req, res) => {
    const children = db.prepare("SELECT id, name, username FROM users WHERE role = 'child' ORDER BY rowid").all();
    res.json({ children });
  });
  app.get("/api/parents/options", (_req, res) => {
    const parents = db.prepare("SELECT name, username FROM users WHERE role = 'parent' ORDER BY rowid").all();
    res.json({ parents });
  });

  app.post("/api/session", async (req, res) => {
    const { password, role, childId, username: inputUsername } = body(req);
    if (role === "child") {
      verifyBrowserAccount(req, sessionUser(db, req));
      if (typeof childId !== "string" || !childId) throw new HttpError(400, "请先选择孩子。");
      const child = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'child'").get(childId);
      if (!child) throw new HttpError(404, "找不到这个孩子账号。");
      startSession(db, req, res, child.id);
      return ok(res);
    }
    if (role !== "parent") throw new HttpError(400, "请选择正确的账号类型。");
    const username = usernameOf(inputUsername);
    const clearLimit = limitLogin(req.ip, username.slice(0, 32));
    const user = db.prepare("SELECT * FROM users WHERE username = ? AND role = 'parent'").get(username);
    const matches = await matchesPassword(password, user?.passwordHash);
    if (!user || !matches
      || db.prepare("SELECT passwordHash FROM users WHERE id = ?").get(user.id).passwordHash !== user.passwordHash) {
      throw new HttpError(401, "用户名、密码或账号类型不正确。");
    }
    verifyBrowserAccount(req, sessionUser(db, req));
    clearLimit();
    startSession(db, req, res, user.id);
    ok(res);
  });
  app.delete("/api/session", (req, res) => {
    verifyBrowserAccount(req, sessionUser(db, req));
    endSession(db, req, res);
    ok(res);
  });

  app.use("/api", (req, _res, next) => {
    req.account = sessionUser(db, req);
    if (!req.account) return next(new HttpError(401, "请先登录。"));
    if (!safeMethods.has(req.method)) verifyBrowserAccount(req, req.account);
    next();
  });
  function role(expected) {
    return (req, _res, next) => {
      if (req.account.role !== expected) return next(new HttpError(403, "当前账号没有这个操作权限。"));
      next();
    };
  }
  const parent = role("parent");
  const child = role("child");

  app.get("/api/state", (req, res) => res.json(shopState(db, req.account, clock())));
  app.patch("/api/account", async (req, res) => {
    const user = req.account;
    const { currentPassword, password, username: inputUsername, name: inputName, tone: inputTone, avatar } = body(req);
    const username = newUsername(inputUsername);
    const name = inputName === undefined ? null : cleanText(inputName, 18, "显示名称");
    const isParent = user.role === "parent";
    if (!isParent && password) throw new HttpError(400, "孩子账号通过选择姓名登录。");
    const tone = inputTone ?? null;
    if (tone !== null && !avatarTones.has(tone)) throw new HttpError(400, "请选择正确的头像颜色。");
    if (isParent) {
      const clearLimit = limitLogin(req.ip, user.username);
      if (!await matchesPassword(currentPassword, user.passwordHash)) throw new HttpError(400, "当前密码不正确。");
      clearLimit();
    }
    const changePassword = isParent && Boolean(password);
    const passwordHash = changePassword ? hashPassword(newPassword(password)) : user.passwordHash;
    const updateAvatar = avatar !== undefined;
    const newAvatar = updateAvatar ? decodeImage(avatar) : null;
    transaction(db, () => {
      requireAvailableUsername(db, username, user.id);
      const result = db.prepare(`
        UPDATE users SET username = ?, passwordHash = ?, name = coalesce(?, name), tone = coalesce(?, tone)
        WHERE id = ? AND passwordHash = ?
      `).run(username, passwordHash, name, tone, user.id, user.passwordHash);
      if (!result.changes) throw new HttpError(409, "账号已更新，请重新登录。");
      if (updateAvatar) {
        const { avatarImageId } = db.prepare("SELECT avatarImageId FROM users WHERE id = ?").get(user.id);
        db.prepare("UPDATE users SET avatarImageId = ? WHERE id = ?").run(newAvatar ? storeImage(db, newAvatar) : null, user.id);
        if (avatarImageId) db.prepare("DELETE FROM images WHERE id = ?").run(avatarImageId);
      }
      if (changePassword) {
        db.prepare("DELETE FROM sessions WHERE userId = ?").run(user.id);
      }
      if (isParent) startSession(db, req, res, user.id);
    });
    ok(res);
  });
  app.post("/api/children", parent, (req, res) => {
    const data = body(req);
    const username = newUsername(data.username);
    const name = cleanText(data.name, 18, "孩子昵称");
    const tone = avatarTones.has(data.tone) ? data.tone : "sun";
    const id = transaction(db, () => {
      requireAvailableUsername(db, username);
      return createAccount(db, { username, name, tone, role: "child" });
    });
    ok(res, id);
  });

  app.post("/api/tasks", parent, (req, res) => {
    publishTask(db, req.account, body(req), clock());
    ok(res);
  });
  app.post("/api/tasks/:id/submissions", child, (req, res) => {
    ok(res, submitRequest(db, req.account, body(req), clock(), req.params.id));
  });
  app.post("/api/requests", child, (req, res) => {
    ok(res, submitRequest(db, req.account, body(req), clock()));
  });
  app.patch("/api/requests/:id", parent, (req, res) => {
    decideRequest(db, req.account, req.params.id, body(req), clock());
    ok(res);
  });

  app.post("/api/products", parent, (req, res) => {
    ok(res, saveProduct(db, null, body(req), clock()));
  });
  app.patch("/api/products/:id", parent, (req, res) => {
    saveProduct(db, req.params.id, body(req), clock());
    ok(res);
  });
  app.patch("/api/products/:id/availability", parent, (req, res) => {
    changeAvailability(db, req.params.id, body(req));
    ok(res);
  });
  app.post("/api/products/:id/remove", parent, (req, res) => {
    removeProduct(db, req.params.id, body(req), clock());
    ok(res);
  });
  app.get("/api/images/:id", (req, res) => {
    const image = db.prepare("SELECT * FROM images WHERE id = ?").get(req.params.id);
    if (!image) throw new HttpError(404, "找不到商品图片。");
    res.type(image.mime).send(Buffer.from(image.bytes));
  });
  app.post("/api/coupons", parent, (req, res) => {
    ok(res, issueCoupon(db, req.account, body(req), clock()));
  });
  app.post("/api/orders", child, (req, res) => {
    ok(res, redeemProduct(db, req.account, body(req), clock()));
  });
  app.patch("/api/orders/:id", parent, (req, res) => {
    decideOrder(db, req.account, req.params.id, body(req), clock());
    ok(res);
  });

  app.use((_req, _res, next) => next(new HttpError(404, "页面或接口不存在。")));
  app.use((error, _req, res, _next) => {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error.type === "entity.too.large") return res.status(413).json({ error: "内容太大，请使用较小的商品图片。" });
    if (error.type === "entity.parse.failed") return res.status(400).json({ error: "无法读取提交的内容。" });
    if (error.status === 404) return res.status(404).json({ error: "页面或文件不存在。" });
    console.error(error);
    res.status(500).json({ error: "暂时无法处理，请稍后再试。" });
  });
  return app;
}
