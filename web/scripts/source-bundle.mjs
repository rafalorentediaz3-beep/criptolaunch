// Stream a deterministic, secret-free source overlay to a remote build sandbox.
// Usage: git ls-files -m -o --exclude-standard | node web/scripts/source-bundle.mjs 0 8000
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
const files = [...new Set(readFileSync(0, "utf8").trim().split(/\r?\n/))].filter((name) => name
  && !name.startsWith("secrets/") && !(basename(name).startsWith(".env") && !name.endsWith(".example"))
  && !/\.keypair\.json$|\.(pem|key)$|\.sqlite/.test(name)).sort();
const chunks = [];
for (const name of files) {
  if (Buffer.byteLength(name) > 99 || name.startsWith("/") || name.split("/").includes("..")) throw new Error("Invalid source path");
  const data = readFileSync(name), header = Buffer.alloc(512);
  header.write(name, 0, 100); header.write("0000644\0", 100, 8); header.write("0000000\0", 108, 8); header.write("0000000\0", 116, 8);
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12); header.write("00000000000\0", 136, 12);
  header.fill(32, 148, 156); header.write("0", 156); header.write("ustar\0", 257, 6); header.write("00", 263, 2);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
}
chunks.push(Buffer.alloc(1024));
const bytes = gzipSync(Buffer.concat(chunks)), base64 = bytes.toString("base64");
if (process.argv[2] === "--write") {
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ files: files.length, bytes: bytes.length }));
  process.exit(0);
}
const offset = Number(process.argv[2] || 0), length = Number(process.argv[3] || 0);
process.stdout.write(JSON.stringify({ sha: createHash("sha256").update(bytes).digest("hex"), total: base64.length,
  files: files.length, offset, data: base64.slice(offset, offset + length) }));
