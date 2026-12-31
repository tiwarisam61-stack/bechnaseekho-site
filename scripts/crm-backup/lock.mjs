import { constants, createCipheriv, createDecipheriv, privateDecrypt, publicEncrypt, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

// A locked file: "CRMBAK1", the AES key locked with the RSA public key (512 bytes), nonce (12), tag (16), data.
const MAGIC = Buffer.from("CRMBAK1");
const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };

export function lock(data, publicKey) {
  const key = randomBytes(32), nonce = randomBytes(12);
  const wrapped = publicEncrypt({ key: publicKey, ...padding }, key);
  if (wrapped.length !== 512) throw new Error("The backup key must be a 4096-bit RSA key.");
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(gzipSync(data)), cipher.final()]);
  return Buffer.concat([MAGIC, wrapped, nonce, cipher.getAuthTag(), body]);
}

export function unlock(locked, privateKey) {
  if (!locked.subarray(0, 7).equals(MAGIC)) throw new Error("This is not a CRM backup file.");
  const key = privateDecrypt({ key: privateKey, ...padding }, locked.subarray(7, 519));
  const decipher = createDecipheriv("aes-256-gcm", key, locked.subarray(519, 531));
  decipher.setAuthTag(locked.subarray(531, 547));
  return gunzipSync(Buffer.concat([decipher.update(locked.subarray(547)), decipher.final()]));
}
