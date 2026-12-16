import { createApp } from "./app.js";
import { openDatabase } from "./database.js";

process.umask(0o077);
const port = Number(process.env.POINTS_PORT ?? 8765);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid POINTS_PORT");
const host = process.env.POINTS_HOST ?? "0.0.0.0";
const db = openDatabase();
const server = createApp(db).listen(port, host, () => {
  console.log("Family Points Shop is listening on " + host + ":" + port);
});

function shutdown() {
  server.close(() => db.close());
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
