import crypto from "node:crypto";

/**
 * Encryption for off-site copies. Each file gets a fresh random AES-256-GCM key; that key is encrypted
 * with your RSA public key (RSA-OAEP, SHA-256). Only the matching private key, which you keep and the
 * server never has, can decrypt it. The header is authenticated with the data, so any change to either
 * is detected when decrypting.
 *
 * Layout: "SWBK1\n" | header length (4 bytes, big-endian) | header (JSON) | ciphertext | GCM tag (16 bytes)
 */
const MAGIC = Buffer.from("SWBK1\n");

export interface EnvelopeHeader {
  alg: "RSA-OAEP-256+A256GCM";
  wrappedKey: string;
  iv: string;
  /** SHA-256 of the plaintext, checked again after decrypting. */
  plaintextSha256: string;
  name: string;
  createdAt: string;
}

export function encryptEnvelope(plain: Buffer, publicKeyPem: string, meta: { name: string; createdAt: string }): Buffer {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const header: EnvelopeHeader = {
    alg: "RSA-OAEP-256+A256GCM",
    wrappedKey: crypto.publicEncrypt({ key: publicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key).toString("base64"),
    iv: iv.toString("base64"),
    plaintextSha256: crypto.createHash("sha256").update(plain).digest("hex"),
    name: meta.name,
    createdAt: meta.createdAt,
  };
  const h = Buffer.from(JSON.stringify(header));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(h.length);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.concat([MAGIC, len, h]));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, len, h, body, c.getAuthTag()]);
}

export function readEnvelopeHeader(buf: Buffer): EnvelopeHeader {
  if (buf.length < MAGIC.length + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("not an encrypted Specular backup");
  const n = buf.readUInt32BE(MAGIC.length);
  return JSON.parse(buf.subarray(MAGIC.length + 4, MAGIC.length + 4 + n).toString("utf8")) as EnvelopeHeader;
}

export function decryptEnvelope(buf: Buffer, privateKeyPem: string): { plain: Buffer; header: EnvelopeHeader } {
  const header = readEnvelopeHeader(buf);
  const n = buf.readUInt32BE(MAGIC.length);
  const start = MAGIC.length + 4 + n;
  const key = crypto.privateDecrypt({ key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(header.wrappedKey, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64"));
  d.setAAD(buf.subarray(0, start));
  d.setAuthTag(buf.subarray(buf.length - 16));
  const plain = Buffer.concat([d.update(buf.subarray(start, buf.length - 16)), d.final()]);
  if (crypto.createHash("sha256").update(plain).digest("hex") !== header.plaintextSha256) throw new Error("decrypted data does not match its checksum");
  return { plain, header };
}

/** A short fingerprint of a public key, shown on the dashboard so you can match it to your private key. */
export function keyFingerprint(publicKeyPem: string): string {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return crypto.createHash("sha256").update(der).digest("hex").slice(0, 16).replace(/(.{4})(?=.)/g, "$1:");
}
