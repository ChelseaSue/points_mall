import { randomUUID } from "node:crypto";
import { HttpError } from "./accounts.js";
import { transaction } from "./database.js";
import { decodeImage, imageUrl, storeImage } from "./images.js";

const familyDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const startingOrder = " ORDER BY createdAt DESC, rowid DESC";
const maxPoints = 1_000_000;

export function periodOf(frequency, now) {
  if (frequency === "once" || frequency === "limited") return "once";
  const date = familyDate.format(now);
  if (frequency === "daily") return date;
  const monday = new Date(date + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return monday.toISOString().slice(0, 10);
}

export function cleanText(input, max, label, optional = false) {
  const value = typeof input === "string" ? input.trim() : "";
  if ((!value && !optional) || value.length > max) {
    throw new HttpError(400, label + "最多 " + max + " 个字符" + (optional ? "。" : "，请检查后再提交。"));
  }
  return value;
}

function integer(input, label, max = maxPoints, min = 1) {
  if (!Number.isSafeInteger(input) || input < min || input > max) {
    throw new HttpError(400, label + "须为 " + min + "–" + max + " 的整数。");
  }
  return input;
}

function requestKey(input) {
  if (typeof input !== "string" || !/^[a-zA-Z0-9-]{16,64}$/.test(input)) {
    throw new HttpError(400, "请重新打开表单后提交。");
  }
  return input;
}

function serializeProduct(product) {
  return {
    id: product.id, name: product.name, type: product.type, minutes: product.minutes,
    cost: product.cost, stock: product.stock, active: Boolean(product.active), removedAt: product.removedAt,
    image: imageUrl(product.imageId),
    photo: product.templateIndex,
    revision: product.revision,
  };
}

function balanceOf(db, childId) {
  return db.prepare("SELECT coalesce(sum(amount), 0) AS balance FROM ledger WHERE childId = ?").get(childId).balance;
}

function addLedger(db, { childId, actorId, kind, referenceId, description, amount, now }) {
  db.prepare(`
    INSERT INTO ledger (id, childId, actorId, kind, referenceId, description, amount, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), childId, actorId, kind, referenceId, description, amount, now);
}

export function shopState(db, user, now) {
  const parent = user.role === "parent";
  const children = db.prepare(`
    SELECT id, username, name, tone, avatarImageId FROM users WHERE role = 'child'
  ` + (parent ? " ORDER BY rowid" : " AND id = ?")).all(...(parent ? [] : [user.id]))
    .map(({ avatarImageId, ...child }) => ({ ...child, avatar: imageUrl(avatarImageId), balance: balanceOf(db, child.id) }));
  const products = db.prepare("SELECT * FROM products" + (parent ? "" : " WHERE active = 1") + startingOrder)
    .all().map(serializeProduct);
  const privateFilter = parent ? "" : " WHERE childId = ?";
  const today = familyDate.format(now);
  const taskFilter = parent ? "" : " WHERE (assigneeId IS NULL OR assigneeId = ?) AND (deadline IS NULL OR deadline >= ?)";
  const userParams = parent ? [] : [user.id];
  const tasks = db.prepare(`
    SELECT id, title, description, points, discount, validDays, frequency, deadline, assigneeId, createdAt FROM tasks
  ` + taskFilter + startingOrder).all(...(parent ? [] : [user.id, today]))
    .map(task => ({ ...task, periodKey: periodOf(task.frequency, now),
      expired: task.deadline !== null && task.deadline < today }));
  const requests = db.prepare(`
    SELECT id, childId, taskId, periodKey, reason, taskDescription, points, discount, validDays, awardedPoints, status, note, createdAt,
           decidedAt, decidedBy, (SELECT name FROM users WHERE id = requests.decidedBy) AS decidedByName
    FROM requests
  ` + privateFilter + startingOrder).all(...userParams);
  const coupons = db.prepare(`
    SELECT id, childId, discount, expiresAt, createdAt,
      CASE WHEN EXISTS (SELECT 1 FROM orders WHERE couponId = coupons.id AND status <> 'refunded')
        THEN 'used' WHEN expiresAt <= ? THEN 'expired' ELSE 'available' END AS status
    FROM coupons
  ` + privateFilter + startingOrder).all(now.toISOString(), ...userParams);
  const orders = db.prepare(`
    SELECT id, childId, title, couponId,
           (SELECT discount FROM coupons WHERE id = orders.couponId) AS discount, productSnapshot, cost, status, createdAt, decidedAt, decidedBy,
           (SELECT name FROM users WHERE id = orders.decidedBy) AS decidedByName
    FROM orders
  ` + privateFilter + startingOrder).all(...userParams)
    .map(({ productSnapshot, ...order }) => ({ ...order, product: JSON.parse(productSnapshot) }));
  const ledger = parent ? [] : db.prepare(`
    SELECT id, kind, description, amount, createdAt FROM ledger WHERE childId = ?
  ` + startingOrder).all(user.id);
  const { id, role, username, name, tone, avatarImageId } = user;
  return { viewer: { id, role, username, name, tone, avatar: imageUrl(avatarImageId) }, children, products, tasks, requests, coupons, orders, ledger };
}

export function publishTask(db, actor, input, now) {
  const title = cleanText(input.title, 42, "任务名称");
  const description = cleanText(input.description, 180, "完成说明", true);
  const { frequency, assigneeId = null, rewardType = "points" } = input;
  if (!["points", "coupon"].includes(rewardType)) throw new HttpError(400, "请选择任务奖励类型。");
  const points = rewardType === "points" ? integer(input.points, "奖励积分") : null;
  const discount = rewardType === "coupon" ? integer(input.discount, "折扣", 9) : null;
  const validDays = discount ? integer(input.validDays, "优惠券有效天数", 3650) : null;
  const deadline = frequency === "limited" ? input.deadline : null;
  if (frequency === "limited") {
    if (typeof deadline !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)
      || !Number.isFinite(Date.parse(deadline)) || new Date(deadline).toISOString().slice(0, 10) !== deadline) {
      throw new HttpError(400, "请选择有效的截止日期。");
    }
    if (deadline < familyDate.format(now)) throw new HttpError(400, "截止日期不能早于今天。");
  }
  if (!["once", "daily", "weekly", "limited"].includes(frequency)) throw new HttpError(400, "请选择正确的任务周期。");
  if (assigneeId !== null && (typeof assigneeId !== "string"
    || !db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'child'").get(assigneeId))) {
    throw new HttpError(400, "找不到这个孩子账户。");
  }
  db.prepare(`
    INSERT INTO tasks (id, title, description, points, discount, validDays, frequency, deadline, assigneeId, publishedBy, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), title, description, points, discount, validDays, frequency, deadline, assigneeId, actor.id, now.toISOString());
}

export function submitRequest(db, child, input, now, taskId = null) {
  const clientKey = requestKey(input.clientKey);
  return transaction(db, () => {
    const existing = db.prepare("SELECT id, taskId FROM requests WHERE childId = ? AND clientKey = ?")
      .get(child.id, clientKey);
    if (existing) {
      if (existing.taskId !== taskId) throw new HttpError(409, "请打开新的申请表单。");
      return existing.id;
    }
    let reason, description, points, periodKey, discount = null, validDays = null;
    if (taskId) {
      const task = db.prepare("SELECT * FROM tasks WHERE id = ? AND (assigneeId IS NULL OR assigneeId = ?)")
        .get(taskId, child.id);
      if (!task) throw new HttpError(404, "找不到这个任务。");
      if (task.deadline && task.deadline < familyDate.format(now)) throw new HttpError(409, "任务已过期，无法提交。");
      periodKey = periodOf(task.frequency, now);
      if (input.periodKey !== periodKey) throw new HttpError(409, "已进入新的任务周期，请刷新任务列表。");
      if (db.prepare(`
        SELECT 1 FROM requests
        WHERE childId = ? AND taskId = ? AND periodKey = ? AND status IN ('pending', 'approved')
      `).get(child.id, task.id, periodKey)) {
        throw new HttpError(409, "这个周期的任务已提交。");
      }
      reason = task.title;
      description = task.description;
      ({ points, discount, validDays } = task);
    } else {
      reason = cleanText(input.reason, 180, "完成事项");
      points = integer(input.points, "申请积分");
    }
    const id = randomUUID();
    db.prepare(`
      INSERT INTO requests (id, childId, taskId, periodKey, reason, taskDescription, points, discount, validDays, createdAt, clientKey)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, child.id, taskId, periodKey ?? null, reason, description ?? null, points, discount, validDays, now.toISOString(), clientKey);
    return id;
  });
}

export function decideRequest(db, actor, id, input, now) {
  const { decision } = input;
  if (!["approve", "reject"].includes(decision)) throw new HttpError(400, "请选择审批结果。");
  const timestamp = now.toISOString();
  transaction(db, () => {
    const entry = db.prepare("SELECT * FROM requests WHERE id = ?").get(id);
    if (!entry) throw new HttpError(404, "找不到这条申请。");
    if (entry.status !== "pending") throw new HttpError(409, "这条申请已处理。");
    const approved = decision === "approve";
    const points = approved ? (entry.taskId ? entry.points : integer(input.points, "批准积分")) : null;
    const note = cleanText(input.note, 180, "留言", true);
    if (approved && entry.discount) {
      const expiresAt = new Date(now.getTime() + entry.validDays * 86400000).toISOString();
      insertCoupon(db, actor.id, entry.childId, entry.discount, expiresAt, timestamp, "task:" + id);
    } else if (approved) {
      addLedger(db, {
        childId: entry.childId, actorId: actor.id, kind: "award", referenceId: id,
        description: entry.reason, amount: points, now: timestamp,
      });
    }
    db.prepare("UPDATE requests SET status = ?, awardedPoints = ?, note = ?, decidedAt = ?, decidedBy = ? WHERE id = ?")
      .run(approved ? "approved" : "rejected", points, note, timestamp, actor.id, id);
  });
}

export function saveProduct(db, id, input, now) {
  const name = cleanText(input.name, 42, "商品名");
  const { type } = input;
  if (type !== "item" && type !== "time") throw new HttpError(400, "请选择商品类型。");
  const minutes = type === "time" ? integer(input.minutes, "游戏分钟数", 1440) : null;
  const cost = integer(input.cost, "积分价格");
  const stock = input.stock == null ? null : integer(input.stock, "库存", maxPoints, 0);
  const image = decodeImage(input.image);
  const template = input.template == null ? null : integer(input.template, "内置商品配图", 5, 0);
  if (image && template !== null) throw new HttpError(400, "请只选择一种商品图片。");
  const createKey = id || input.clientKey === undefined ? null : requestKey(input.clientKey);
  return transaction(db, () => {
    if (createKey) {
      const previous = db.prepare("SELECT id FROM products WHERE createKey = ?").get(createKey);
      if (previous) return previous.id;
    }
    const product = id ? db.prepare("SELECT * FROM products WHERE id = ?").get(id) : null;
    if (id && !product) throw new HttpError(404, "找不到这件商品。");
    if (product?.removedAt) throw new HttpError(409, "商品已移除，无法编辑。");
    if (product && (input.revision !== product.revision || input.expectedStock !== product.stock)) {
      throw new HttpError(409, "商品或库存已变化，请重新打开商品编辑。");
    }
    if (!product && !image && template === null) throw new HttpError(400, "请为新商品选择一张图片。");
    const replaceImage = image || template !== null;
    const imageId = image ? storeImage(db, image) : replaceImage ? null : product?.imageId ?? null;
    const templateIndex = replaceImage ? template : product?.templateIndex ?? null;
    if (product) {
      db.prepare(`
        UPDATE products SET name = ?, type = ?, minutes = ?, cost = ?, stock = ?, imageId = ?, templateIndex = ?,
          revision = revision + 1
        WHERE id = ?
      `).run(name, type, minutes, cost, stock, imageId, templateIndex, id);
      return id;
    }
    const productId = randomUUID();
    db.prepare(`
      INSERT INTO products (id, name, type, minutes, cost, stock, imageId, templateIndex, createKey, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(productId, name, type, minutes, cost, stock, imageId, templateIndex, createKey, now.toISOString());
    return productId;
  });
}

export function changeAvailability(db, id, { active, revision }) {
  if (typeof active !== "boolean") throw new HttpError(400, "请选择商品的上架状态。");
  const result = db.prepare("UPDATE products SET active = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND removedAt IS NULL")
    .run(Number(active), id, integer(revision, "商品版本", Number.MAX_SAFE_INTEGER));
  if (result.changes === 0) throw new HttpError(409, "商品已变化，请刷新列表。");
}

export function removeProduct(db, id, { revision }, now) {
  const result = db.prepare(`
    UPDATE products SET removedAt = ?, revision = revision + 1
    WHERE id = ? AND revision = ? AND active = 0 AND removedAt IS NULL
  `).run(now.toISOString(), id, integer(revision, "商品版本", Number.MAX_SAFE_INTEGER));
  if (!result.changes) throw new HttpError(409, "只能移除已下架且未发生变化的商品，请刷新列表。");
}

function insertCoupon(db, actorId, childId, discount, expiresAt, createdAt, clientKey) {
  const id = randomUUID();
  db.prepare(`INSERT INTO coupons (id, childId, issuedBy, discount, expiresAt, createdAt, clientKey)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, childId, actorId, discount, expiresAt, createdAt, clientKey);
  return id;
}

export function issueCoupon(db, actor, input, now) {
  const clientKey = requestKey(input.clientKey);
  const childId = cleanText(input.childId, 64, "孩子编号");
  const discount = integer(input.discount, "折扣", 9);
  const expiresAt = input.expiresAt;
  if (typeof expiresAt !== "string" || expiresAt.length !== 24 || !Number.isFinite(Date.parse(expiresAt))
    || new Date(expiresAt).toISOString() !== expiresAt) throw new HttpError(400, "请选择有效的到期时间。");
  return transaction(db, () => {
    const previous = db.prepare("SELECT * FROM coupons WHERE issuedBy = ? AND clientKey = ?").get(actor.id, clientKey);
    if (previous) {
      if (previous.childId !== childId || previous.discount !== discount || previous.expiresAt !== expiresAt) {
        throw new HttpError(409, "优惠券已经发放，请重新打开表单。");
      }
      return previous.id;
    }
    if (expiresAt <= now.toISOString()) throw new HttpError(400, "到期时间必须晚于现在。");
    if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'child'").get(childId)) {
      throw new HttpError(400, "找不到这个孩子账户。");
    }
    return insertCoupon(db, actor.id, childId, discount, expiresAt, now.toISOString(), clientKey);
  });
}

export function redeemProduct(db, child, input, now) {
  const clientKey = requestKey(input.clientKey);
  const couponId = input.couponId == null ? null : cleanText(input.couponId, 64, "优惠券编号");
  const productId = cleanText(input.productId, 64, "商品编号");
  const timestamp = now.toISOString();
  return transaction(db, () => {
    const previous = db.prepare("SELECT id, productId, couponId FROM orders WHERE childId = ? AND clientKey = ?")
      .get(child.id, clientKey);
    if (previous) {
      if (previous.productId !== productId || previous.couponId !== couponId) throw new HttpError(409, "请重新选择商品。");
      return previous.id;
    }
    const product = db.prepare("SELECT * FROM products WHERE id = ?").get(productId);
    if (!product?.active || product.revision !== input.revision) {
      throw new HttpError(409, "商品已变化，请返回商城重新确认。");
    }
    if (product.stock === 0) throw new HttpError(409, "这个奖励已经兑完。");
    let cost = product.cost;
    if (couponId) {
      const coupon = db.prepare(`
        SELECT discount FROM coupons WHERE id = ? AND childId = ? AND expiresAt > ?
          AND NOT EXISTS (SELECT 1 FROM orders WHERE couponId = coupons.id AND status <> 'refunded')
      `).get(couponId, child.id, timestamp);
      if (!coupon) throw new HttpError(409, "优惠券已过期或不可用，请重新选择。");
      cost = Math.max(1, Math.min(product.cost - 1, Math.ceil(product.cost * coupon.discount / 10)));
      if (cost === product.cost) throw new HttpError(409, "这张券无法减免积分，请保留给其他商品。");
    }
    if (balanceOf(db, child.id) < cost) throw new HttpError(409, "可用积分不足。");
    const id = randomUUID();
    const stockTaken = Number(product.stock !== null);
    const title = product.type === "time" ? product.name + " " + product.minutes + " 分钟" : product.name;
    if (stockTaken) db.prepare("UPDATE products SET stock = stock - 1 WHERE id = ?").run(product.id);
    db.prepare(`
      INSERT INTO orders (id, childId, productId, title, productSnapshot, cost, stockTaken, createdAt, clientKey, couponId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, child.id, product.id, title, JSON.stringify(serializeProduct(product)), cost, stockTaken,
      timestamp, clientKey, couponId);
    addLedger(db, {
      childId: child.id, actorId: child.id, kind: "redeem", referenceId: id, description: title,
      amount: -cost, now: timestamp,
    });
    return id;
  });
}

export function decideOrder(db, actor, id, input, now) {
  const { decision } = input;
  if (!["deliver", "refund"].includes(decision)) throw new HttpError(400, "请选择交付结果。");
  const timestamp = now.toISOString();
  transaction(db, () => {
    const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
    if (!order) throw new HttpError(404, "找不到这条兑换。");
    if (order.status !== "pending") throw new HttpError(409, "这条兑换已处理。");
    const refund = decision === "refund";
    if (refund) {
      if (order.stockTaken) db.prepare("UPDATE products SET stock = stock + 1 WHERE id = ?").run(order.productId);
      addLedger(db, {
        childId: order.childId, actorId: actor.id, kind: "refund", referenceId: id, description: order.title,
        amount: order.cost, now: timestamp,
      });
    }
    db.prepare("UPDATE orders SET status = ?, decidedAt = ?, decidedBy = ? WHERE id = ?")
      .run(refund ? "refunded" : "delivered", timestamp, actor.id, id);
  });
}
