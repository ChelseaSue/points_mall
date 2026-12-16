import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { createAccount, hashPassword } from "./accounts.js";
import { databasePath, databaseVersion, openDatabase, transaction } from "./database.js";

process.umask(0o077);
const [command, source, destination] = process.argv.slice(2);

function setup() {
  const db = openDatabase();
  const credentials = resolve(dirname(databasePath), "initial-accounts.txt");
  let created = false;
  try {
    transaction(db, () => {
      if (db.prepare("SELECT 1 FROM users LIMIT 1").get()) {
        console.log("Accounts already exist. No data changed.");
        return;
      }
      const accounts = [
        { role: "parent", username: "parent1", name: "家长一", tone: "leaf" },
        { role: "parent", username: "parent2", name: "家长二", tone: "lavender" },
        { role: "child", username: "child1", name: "孩子一", tone: "sun" },
        { role: "child", username: "child2", name: "孩子二", tone: "lavender" },
      ];
      const lines = accounts.map(account => {
        const password = account.role === "parent" ? randomBytes(12).toString("base64url") : null;
        createAccount(db, { ...account, passwordHash: password ? hashPassword(password) : undefined });
        return [account.name, account.username, password ?? "免密码"].join("\t");
      });
      writeFileSync(credentials, "角色\t用户名\t初始密码\n" + lines.join("\n") + "\n", { flag: "wx", mode: 0o600 });
      created = true;
    });
    if (created) console.log("Initial credentials saved to " + credentials);
  } catch (error) {
    if (created) unlinkSync(credentials);
    throw error;
  } finally {
    db.close();
  }
}

async function copyDatabase(from, to, checkIntegrity = false) {
  if (!existsSync(from)) throw new Error("Database does not exist: " + from);
  const db = new DatabaseSync(from, { readOnly: true, timeout: 5000 });
  let reserved = false;
  try {
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version < 1 || version > databaseVersion) throw new Error("Unknown backup format");
    if (checkIntegrity && db.prepare("PRAGMA quick_check").get().quick_check !== "ok") {
      throw new Error("Database integrity check failed");
    }
    closeSync(openSync(to, "wx", 0o600));
    reserved = true;
    await backup(db, to);
    console.log("Database copied to " + to);
  } catch (error) {
    if (reserved) unlinkSync(to);
    throw error;
  } finally {
    db.close();
  }
}

if (command === "setup") setup();
else if (command === "backup" && source) await copyDatabase(databasePath, resolve(source));
else if (command === "restore" && source && destination) await copyDatabase(resolve(source), resolve(destination), true);
else throw new Error("Use setup, backup OUTPUT, or restore BACKUP NEW_DATABASE");
