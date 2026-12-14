#!/usr/bin/env node
// Built-in Node APIs only: used by npm predev/prebuild on every platform.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const commit = "f6572a1f944a2a89349a7b65effe92db0df74e3d";
const source = `https://raw.githubusercontent.com/wsxiaolin/electromagnetism-engine-rust/${commit}/pkg/`;
const destination = fileURLToPath(new URL("../web/public/wasm/electromagnetism/", import.meta.url));
const files = {
  "electromagnetism_engine.js": "5c537fff1724f5f32222da45e6ec074f517c34b417d058e4e3f18d1197af3fe0",
  "electromagnetism_engine_bg.wasm": "e182b5466938cc616e8851f8f7e720853cad57e1647c79c83aafe0347f85a05b",
  "electromagnetism_engine.d.ts": "e21c5520a666f1157dc19c2763fe52aef929e08a18b84fb8c40c3ac8e1ccc386",
  "electromagnetism_engine_bg.wasm.d.ts": "1475e48d1b908fe5570708294bb8f1bd6fdc3765bd67e079932ecb1a19a67ec4",
  "package.json": "3ca9d4afd21425087cf31893b8f9f63c81b0b8408db5e343ca76e5f8aa26ab9a",
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pending = [];
await mkdir(destination, { recursive: true });
for (const [name, checksum] of Object.entries(files)) {
  const current = await readFile(path.join(destination, name)).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (current && sha256(current) === checksum) continue;
  const response = await fetch(new URL(name, source), { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Electromagnetism download failed: ${name} (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== checksum) throw new Error(`SHA256 mismatch: ${name} at ${commit}; no files installed`);
  pending.push({ name, bytes });
}
// All remote files are verified before changing the installed package.
if (pending.length) {
  const temporary = await mkdtemp(path.join(destination, ".sync-"));
  try {
    for (const { name, bytes } of pending) await writeFile(path.join(temporary, name), bytes);
    for (const { name } of pending) await rename(path.join(temporary, name), path.join(destination, name));
  } finally {
    const resolved = path.resolve(temporary);
    if (path.dirname(resolved) !== path.resolve(destination) || !path.basename(resolved).startsWith(".sync-")) {
      throw new Error("Refusing to clean unexpected sync directory");
    }
    await rm(resolved, { recursive: true, force: true });
  }
}
for (const [name, checksum] of Object.entries(files)) {
  if (sha256(await readFile(path.join(destination, name))) !== checksum) throw new Error(`Final SHA256 mismatch: ${name}`);
}
console.log(`Electromagnetism package verified: ${commit}`);
