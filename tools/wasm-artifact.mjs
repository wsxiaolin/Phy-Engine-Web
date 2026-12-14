// Shared by CI packaging and the read-only downloader. Uses only Node built-ins.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const recipePaths = [
  ".github/workflows/circuit-wasm.yml", "tools/wasm-source.json",
  "tools/build_wasm.sh", "tools/wasm-heap-views.js", "tools/wasm-smoke.mjs",
  "tools/wasm-artifact.mjs", "tools/sync-wasm.mjs",
];
export const runtimeFiles = ["phy_engine.js", "phy_engine.wasm"];
export const buildInputPaths = [
  ".github/workflows/circuit-wasm.yml", "tools/wasm-source.json",
  "tools/build_wasm.sh", "tools/wasm-heap-views.js", "tools/wasm-smoke.mjs",
];
export const payloadFiles = [...runtimeFiles, "smoke.json", "wasm-manifest.json", "SHA256SUMS"];
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const digestFile = (path) => {
  const bytes = readFileSync(path);
  return { sha256: sha256(bytes), size: bytes.length };
};
export const readJSON = (path) => JSON.parse(readFileSync(path, "utf8"));
export const recipe = () => Object.fromEntries(recipePaths.map((p) => [p, sha256(readFileSync(join(root, p)))]));
export function sourcePin() {
  const pin = readJSON(join(root, "tools/wasm-source.json"));
  assert.equal(pin.schemaVersion, 1);
  assert.equal(pin.engine.repository, "wsxiaolin/Phy-Engine");
  assert.match(pin.engine.sha, /^[0-9a-f]{40}$/);
  assert.equal(pin.emsdk.version, "4.0.22");
  assert.match(pin.emsdk.sha, /^[0-9a-f]{40}$/);
  return pin;
}
export function verifyPayload(dir) {
  const manifest = readJSON(join(dir, "wasm-manifest.json"));
  assert.equal(manifest.schemaVersion, 1);
  const pin = sourcePin();
  assert.deepEqual(manifest.engine, pin.engine, "artifact engine must match tracked full SHA pin");
  assert.deepEqual(manifest.emsdk, pin.emsdk, "artifact SDK must match tracked pin");
  assert.deepEqual(Object.keys(manifest.recipe).sort(), Object.keys(recipe()).sort(), "artifact recipe file list");
  const currentRecipe = recipe();
  for (const path of buildInputPaths) assert.equal(manifest.recipe[path], currentRecipe[path], `artifact build recipe: ${path}`);
  for (const [path, digest] of Object.entries(manifest.recipe)) assert.match(digest, /^[0-9a-f]{64}$/, `recipe SHA256: ${path}`);
  assert.equal(manifest.provenance.repository, "wsxiaolin/Phy-Engine-Web");
  assert.equal(manifest.provenance.workflow, ".github/workflows/circuit-wasm.yml");
  assert.match(manifest.provenance.headSha, /^[0-9a-f]{40}$/);
  for (const name of runtimeFiles) assert.deepEqual(digestFile(join(dir, name)), manifest.files[name], `${name} digest/size`);
  assert.equal(readFileSync(join(dir, "phy_engine.wasm")).subarray(0, 8).toString("hex"), "0061736d01000000", "real WASM v1, not an LFS pointer");
  assert.ok(manifest.files["phy_engine.js"].size > 1000, "real JS glue");
  const checksums = [...runtimeFiles, "smoke.json", "wasm-manifest.json"].map((name) => `${sha256(readFileSync(join(dir, name)))}  ${name}\n`).join("");
  assert.equal(readFileSync(join(dir, "SHA256SUMS"), "utf8"), checksums, "complete SHA256SUMS");
  const smoke = readJSON(join(dir, "smoke.json"));
  assert.equal(smoke.passed, true);
  assert.deepEqual(smoke.checks, ["8bit:255", "8bit:165", "8bit:60", "8bit:0", "switch:1", "switch:0", "heap-growth"]);
  return manifest;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2]);
  const pin = sourcePin();
  assert.equal(process.env.GITHUB_REPOSITORY, "wsxiaolin/Phy-Engine-Web");
  assert.match(process.env.WASM_CODE_SHA || "", /^[0-9a-f]{40}$/);
  const manifest = {
    schemaVersion: 1, engine: pin.engine, emsdk: pin.emsdk, recipe: recipe(),
    provenance: {
      repository: process.env.GITHUB_REPOSITORY,
      workflow: ".github/workflows/circuit-wasm.yml",
      headSha: process.env.WASM_CODE_SHA,
      runId: process.env.GITHUB_RUN_ID,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT,
      url: `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
    },
    files: Object.fromEntries(runtimeFiles.map((name) => [name, digestFile(join(dir, name))])),
  };
  writeFileSync(join(dir, "wasm-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(join(dir, "SHA256SUMS"), [...runtimeFiles, "smoke.json", "wasm-manifest.json"].map((name) => `${sha256(readFileSync(join(dir, name)))}  ${name}\n`).join(""));
  verifyPayload(dir);
  console.log("Packaged and verified", manifest.provenance.url);
}
