#!/usr/bin/env node
// Built-in Node APIs only: used by npm predev/prebuild on every platform.
import { currentLock, download, sha256 } from "./electromagnetism-package.mjs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { commit, files } = currentLock();
const destination = fileURLToPath(new URL("../web/public/wasm/electromagnetism/", import.meta.url));
const pending = [];
await mkdir(destination, { recursive: true });
for (const [name, checksum] of Object.entries(files)) {
  const current = await readFile(path.join(destination, name)).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (current && sha256(current) === checksum) continue;
  const bytes = await download(commit, name);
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
