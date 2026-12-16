import { createHash, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt);
const dummyHash = hashPassword("unused");
const sessionSeconds = 14 * 24 * 60 * 60;
const cookieName = "points_session";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function usernameOf(input) {
  return typeof input === "string" ? input.trim().normalize("NFKC").toLowerCase() : "";
}

export function newUsername(input) {
  const username = usernameOf(input);
  if (!/^[\p{L}\p{N}_.-]{2,32}$/u.test(username)) {
    throw new HttpError(400, "用户名须为 2–32 位文字、数字、点、下划线或短横线。");
  }
  return username;
}

export function newPassword(input) {
  if (typeof input !== "string" || input.length < 8 || input.length > 128) {
    throw new HttpError(400, "密码须为 8–128 个字符。");
  }
  return input;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(password, salt, 64).toString("hex");
}

export async function matchesPassword(input, passwordHash) {
  if (typeof input !== "string" || input.length > 128) return false;
  const [salt, key] = (passwordHash ?? dummyHash).split(":");
  return timingSafeEqual(await deriveKey(input, salt, 64), Buffer.from(key, "hex"));
}

export function createAccount(db, { username, passwordHash, role, name, tone }) {
  const id = randomUUID();
  db.prepare("INSERT INTO users (id, username, passwordHash, role, name, tone) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, username, role === "parent" ? passwordHash : "", role, name, tone);
  return id;
}

export function requireAvailableUsername(db, username, ownerId = "") {
  if (db.prepare("SELECT 1 FROM users WHERE username = ? AND id <> ?").get(username, ownerId)) {
    throw new HttpError(409, "这个用户名已被使用。");
  }
}

const tokenHash = token => createHash("sha256").update(token).digest("hex");
const cookie = (value, seconds) => cookieName + "=" + value
  + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + seconds;

export function sessionToken(req) {
  const match = new RegExp("(?:^|;\\s*)" + cookieName + "=([a-f0-9]{64})(?:;|$)").exec(req.headers.cookie ?? "");
  return match ? tokenHash(match[1]) : null;
}

export function sessionUser(db, req) {
  const token = sessionToken(req);
  if (!token) return null;
  return db.prepare(`
    SELECT users.* FROM users JOIN sessions ON sessions.userId = users.id
    WHERE sessions.tokenHash = ? AND sessions.expires > ?
  `).get(token, Date.now()) ?? null;
}

export function startSession(db, req, res, userId) {
  endSession(db, req);
  db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions (tokenHash, userId, expires) VALUES (?, ?, ?)")
    .run(tokenHash(token), userId, Date.now() + sessionSeconds * 1000);
  res.set("Set-Cookie", cookie(token, sessionSeconds));
}

export function endSession(db, req, res) {
  const token = sessionToken(req);
  if (token) db.prepare("DELETE FROM sessions WHERE tokenHash = ?").run(token);
  if (res) res.set("Set-Cookie", cookie("", 0));
}

export function loginThrottle() {
  const attempts = new Map();
  const windowMs = 15 * 60 * 1000;
  let sweepAt = 0;
  return (address, username, currentUserId) => {
    const now = Date.now();
    if (now >= sweepAt) {
      for (const [key, entry] of attempts) {
        if (entry.until <= now) attempts.delete(key);
      }
      sweepAt = now + windowMs;
    }
    const limits = [
      { key: "network:" + address, limit: 60 },
      { key: "account:" + address + ":" + (currentUserId ?? username), limit: 10 },
    ];
    for (const { key, limit } of limits) {
      const previous = attempts.get(key);
      if (previous && previous.until > now && previous.count >= limit) {
        throw new HttpError(429, "尝试次数过多，请稍后再试。");
      }
    }
    for (const { key } of limits) {
      const previous = attempts.get(key);
      if (previous && previous.until > now) previous.count++;
      else attempts.set(key, { count: 1, until: now + windowMs });
    }
    return () => attempts.delete(limits[1].key);
  };
}
