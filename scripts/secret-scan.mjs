#!/usr/bin/env node
// Refuses a push (and fails CI) if a tracked file is a database, backup, key or private-key text.
// The repository is public: production data and credentials must never be committed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const BAD_NAME = /^(data\/)?(verified-backups|preserved|backups)\/|(^|\/)verified-backups\/|\.(db|db-wal|db-shm|sqlite|sqlite3|swbk|pem|key|p12|tar|tar\.gz|tgz)$|(^|\/)\.env(\.|$)(?!example)/i;
const BAD_TEXT = [/-----BEGIN (RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/, /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, /\bgithub_pat_[A-Za-z0-9_]{40,}\b/, /\bsk-ant-[A-Za-z0-9_-]{20,}/, /\bsk-[A-Za-z0-9]{40,}\b/];
const problems = [];
for (const f of files) {
  if (BAD_NAME.test(f)) problems.push(`${f}: this kind of file must never be committed`);
  let st;
  try { st = fs.statSync(f); } catch { continue; }
  if (!st.isFile() || st.size > 2_000_000) continue;
  const buf = fs.readFileSync(f);
  if (buf.subarray(0, 16).toString("latin1").startsWith("SQLite format 3")) { problems.push(`${f}: is a SQLite database`); continue; }
  const text = buf.toString("utf8");
  for (const re of BAD_TEXT) if (re.test(text)) problems.push(`${f}: looks like it contains a secret (${re.source.slice(0, 30)}…)`);
}
if (problems.length) {
  console.error("[secret-scan] BLOCKED:\n  " + problems.join("\n  "));
  process.exit(1);
}
console.log(`[secret-scan] ${files.length} tracked files: no databases, backups, keys or tokens`);
