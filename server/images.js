import { randomUUID } from "node:crypto";
import { HttpError } from "./accounts.js";

const maxImageBytes = 5 * 1024 * 1024;
const imageSignatures = {
  "image/png": bytes => bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
  "image/jpeg": bytes => bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")),
  "image/webp": bytes => bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP",
};

export function decodeImage(image) {
  if (image == null) return null;
  const { type, base64 } = image;
  if (typeof type !== "string" || !Object.hasOwn(imageSignatures, type) || typeof base64 !== "string"
    || base64.length > Math.ceil(maxImageBytes / 3) * 4) {
    throw new HttpError(400, "请选择 5 MB 以内的 JPEG、PNG 或 WebP 图片。");
  }
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > maxImageBytes || bytes.toString("base64") !== base64 || !imageSignatures[type](bytes)) {
    throw new HttpError(400, "无法识别这张图片，请换一张。");
  }
  return { type, bytes };
}

export function storeImage(db, image) {
  const id = randomUUID();
  db.prepare("INSERT INTO images (id, mime, bytes) VALUES (?, ?, ?)").run(id, image.type, image.bytes);
  return id;
}

export function imageUrl(id) {
  return id ? "/api/images/" + id : null;
}
