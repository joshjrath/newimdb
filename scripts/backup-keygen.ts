// Make the key pair for encrypted off-site backups.
//   node scripts/backup-keygen.ts <folder>
// Writes <folder>/backup-private-key.pem (keep it in your password manager; never on the server)
// and <folder>/backup-public-key.pem, and prints the one-line value for the BACKUP_PUBLIC_KEY variable.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { keyFingerprint } from "../src/lib/backup/guard/envelope.ts";

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: node scripts/backup-keygen.ts <folder>");
  process.exit(2);
}
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const priv = path.join(dir, "backup-private-key.pem");
if (fs.existsSync(priv)) {
  console.error(`${priv} already exists: refusing to overwrite a key that may protect existing backups.`);
  process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 4096, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
fs.writeFileSync(priv, privateKey, { mode: 0o600, flag: "wx" });
fs.writeFileSync(path.join(dir, "backup-public-key.pem"), publicKey, { mode: 0o644, flag: "wx" });
console.log(`Private key: ${priv}  (fingerprint ${keyFingerprint(publicKey)})`);
console.log(`BACKUP_PUBLIC_KEY=${publicKey.trim().replace(/\n/g, "\\n")}`);
