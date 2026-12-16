import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const dataDirectory = resolve(fileURLToPath(new URL("../data/", import.meta.url)));
export const databasePath = process.env.POINTS_DB_PATH || resolve(dataDirectory, "mall.sqlite");
export const databaseVersion = 6;

const taskSchema = `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    points INTEGER CHECK(points > 0),
    discount INTEGER CHECK(discount BETWEEN 1 AND 9),
    validDays INTEGER CHECK(validDays BETWEEN 1 AND 3650)
      CHECK((points IS NULL) = (discount IS NOT NULL) AND (discount IS NULL) = (validDays IS NULL)),
    frequency TEXT NOT NULL CHECK(frequency IN ('once', 'daily', 'weekly', 'limited')),
    deadline TEXT CHECK((frequency = 'limited') = (deadline IS NOT NULL)),
    assigneeId TEXT REFERENCES users(id),
    publishedBy TEXT NOT NULL REFERENCES users(id),
    createdAt TEXT NOT NULL
  ) STRICT;

  CREATE TABLE requests (
    id TEXT PRIMARY KEY,
    childId TEXT NOT NULL REFERENCES users(id),
    taskId TEXT REFERENCES tasks(id),
    periodKey TEXT,
    reason TEXT NOT NULL,
    taskDescription TEXT,
    points INTEGER CHECK(points > 0),
    discount INTEGER CHECK(discount BETWEEN 1 AND 9),
    validDays INTEGER CHECK(validDays BETWEEN 1 AND 3650)
      CHECK((points IS NULL) = (discount IS NOT NULL) AND (discount IS NULL) = (validDays IS NULL)),
    awardedPoints INTEGER CHECK(awardedPoints > 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
    note TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    decidedAt TEXT,
    decidedBy TEXT REFERENCES users(id),
    clientKey TEXT NOT NULL,
    UNIQUE(childId, clientKey),
    CHECK((taskId IS NULL) = (periodKey IS NULL))
  ) STRICT;
  CREATE UNIQUE INDEX one_reward_per_period ON requests(childId, taskId, periodKey)
    WHERE taskId IS NOT NULL AND status IN ('pending', 'approved');
`;

const schema = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    passwordHash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('parent', 'child')),
    name TEXT NOT NULL,
    tone TEXT NOT NULL
  ) STRICT;

  CREATE TABLE sessions (
    tokenHash TEXT PRIMARY KEY,
    userId TEXT NOT NULL REFERENCES users(id),
    expires INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_by_user ON sessions(userId);

  ${taskSchema}

  CREATE TABLE images (
    id TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL
  ) STRICT;

  CREATE TABLE products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('item', 'time')),
    minutes INTEGER CHECK(minutes > 0),
    cost INTEGER NOT NULL CHECK(cost > 0),
    stock INTEGER CHECK(stock >= 0),
    imageId TEXT REFERENCES images(id),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
    revision INTEGER NOT NULL DEFAULT 1,
    createdAt TEXT NOT NULL,
    CHECK((type = 'time') = (minutes IS NOT NULL))
  ) STRICT;

  CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    childId TEXT NOT NULL REFERENCES users(id),
    productId TEXT NOT NULL REFERENCES products(id),
    title TEXT NOT NULL,
    productSnapshot TEXT NOT NULL,
    cost INTEGER NOT NULL CHECK(cost > 0),
    stockTaken INTEGER NOT NULL CHECK(stockTaken IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'delivered', 'refunded')),
    createdAt TEXT NOT NULL,
    decidedAt TEXT,
    decidedBy TEXT REFERENCES users(id),
    clientKey TEXT NOT NULL,
    UNIQUE(childId, clientKey)
  ) STRICT;

  CREATE TABLE ledger (
    id TEXT PRIMARY KEY,
    childId TEXT NOT NULL REFERENCES users(id),
    actorId TEXT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK(kind IN ('award', 'redeem', 'refund')),
    referenceId TEXT NOT NULL,
    description TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount <> 0),
    createdAt TEXT NOT NULL,
    UNIQUE(kind, referenceId)
  ) STRICT;
  CREATE INDEX ledger_by_child ON ledger(childId);
`;

export function transaction(db, write) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openDatabase(path = databasePath) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    db.exec("PRAGMA journal_mode = WAL");
    const { user_version: version } = db.prepare("PRAGMA user_version").get();
    if (version < 0 || version > databaseVersion) throw new Error("Unsupported database version: " + version);
    if (version < databaseVersion) {
      transaction(db, () => {
        const current = db.prepare("PRAGMA user_version").get().user_version;
        if (current > databaseVersion) throw new Error("Unsupported database version: " + current);
        if (current === databaseVersion) return;
        if (current === 0) db.exec(schema);
        if (current < 2) db.exec("ALTER TABLE users ADD COLUMN avatarImageId TEXT REFERENCES images(id)");
        if (current < 3) {
          db.exec(`
            ALTER TABLE products ADD COLUMN templateIndex INTEGER CHECK(templateIndex BETWEEN 0 AND 5);
            ALTER TABLE products ADD COLUMN createKey TEXT;
            CREATE UNIQUE INDEX products_create_key ON products(createKey);
          `);
        }
        if (current < 4) {
          db.exec(`
            CREATE TABLE coupons (
              id TEXT PRIMARY KEY,
              childId TEXT NOT NULL REFERENCES users(id),
              issuedBy TEXT NOT NULL REFERENCES users(id),
              discount INTEGER NOT NULL CHECK(discount BETWEEN 1 AND 9),
              expiresAt TEXT NOT NULL,
              createdAt TEXT NOT NULL,
              clientKey TEXT NOT NULL,
              UNIQUE(issuedBy, clientKey)
            ) STRICT;
            ALTER TABLE orders ADD COLUMN couponId TEXT REFERENCES coupons(id);
            CREATE UNIQUE INDEX one_order_per_coupon ON orders(couponId)
              WHERE couponId IS NOT NULL AND status <> 'refunded';
          `);
        }
        if (current > 0 && current < 5) {
          db.exec(`
            DROP INDEX one_reward_per_period;
            ALTER TABLE tasks RENAME TO old_tasks;
            ALTER TABLE requests RENAME TO old_requests;
            ${taskSchema}
            INSERT INTO tasks (id, title, description, points, frequency, assigneeId, publishedBy, createdAt)
              SELECT id, title, description, points, frequency, assigneeId, publishedBy, createdAt FROM old_tasks;
            INSERT INTO requests (id, childId, taskId, periodKey, reason, taskDescription, points, awardedPoints,
              status, note, createdAt, decidedAt, decidedBy, clientKey)
              SELECT id, childId, taskId, periodKey, reason, taskDescription, points, awardedPoints,
                status, note, createdAt, decidedAt, decidedBy, clientKey FROM old_requests;
            DROP TABLE old_requests;
            DROP TABLE old_tasks;
          `);
        }
        if (current < 6) {
          db.exec("ALTER TABLE products ADD COLUMN removedAt TEXT CHECK(removedAt IS NULL OR active = 0)");
        }
        db.exec("PRAGMA user_version = " + databaseVersion);
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
