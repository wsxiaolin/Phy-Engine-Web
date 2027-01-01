// Keep the path allowlist outside the lock: a lock is data, never a download recipe.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const lockURL = new URL("./electromagnetism-lock.json", import.meta.url);
export const names = [
  "electromagnetism_engine.js", "electromagnetism_engine_bg.wasm",
  "electromagnetism_engine.d.ts", "electromagnetism_engine_bg.wasm.d.ts", "package.json",
];
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function validateLock(lock) {
  assert.match(lock.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(lock.files).sort(), [...names].sort());
  for (const name of names) assert.match(lock.files[name], /^[0-9a-f]{64}$/);
  return lock;
}
export const currentLock = () => validateLock(JSON.parse(readFileSync(lockURL, "utf8")));

export async function download(commit, name) {
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.ok(names.includes(name));
  const url = `https://raw.githubusercontent.com/wsxiaolin/electromagnetism-engine-rust/${commit}/pkg/${name}`;
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, `${name} at ${commit}: HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    assert.ok(size <= 16 * 1024 * 1024, `${name} exceeds package size limit`);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  assert.ok(size > 0 && !bytes.subarray(0, 80).toString().startsWith("version https://git-lfs.github.com"), name);
  if (name.endsWith(".wasm")) {
    assert.equal(bytes.subarray(0, 8).toString("hex"), "0061736d01000000", "expected a WASM v1 module");
  } else {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (name === "package.json") assert.equal(JSON.parse(text).type, "module");
    if (name.endsWith(".js")) assert.match(text, /\brun_json\b/);
  }
  return bytes;
}

export async function resolveLock(commit) {
  const files = {};
  for (const name of names) files[name] = sha256(await download(commit, name));
  return validateLock({ commit, files });
}
