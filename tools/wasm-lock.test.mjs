import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const files = ["phy_engine.js", "phy_engine.wasm"];
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("checked-in 8-bit WASM runtime matches the verified source and digest lock", () => {
  const lockPath = join(here, "../build/wasm/wasm-lock.json");
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  assert.equal(lock.schemaVersion, 1);
  assert.equal(lock.engine.repository, "wsxiaolin/Phy-Engine");
  assert.match(lock.engine.sha, /^[0-9a-f]{40}$/);
  assert.equal(lock.emsdk.version, "4.0.22");
  assert.match(lock.emsdk.sha, /^[0-9a-f]{40}$/);
  assert.equal(lock.provenance.repository, "wsxiaolin/Phy-Engine-Web");
  assert.equal(lock.provenance.workflow, ".github/workflows/circuit-wasm.yml");
  assert.match(lock.provenance.headSha, /^[0-9a-f]{40}$/);
  assert.match(String(lock.provenance.runId), /^[1-9][0-9]*$/);
  assert.match(String(lock.provenance.runAttempt), /^[1-9][0-9]*$/);
  assert.equal(lock.smoke.passed, true);
  assert.deepEqual(lock.smoke.checks, ["8bit:255", "8bit:165", "8bit:60", "8bit:0", "switch:1", "switch:0", "heap-growth"]);
  assert.deepEqual(Object.keys(lock.files).sort(), files.slice().sort());
  for (const file of files) {
    const path = join(here, `../build/wasm/${file}`);
    const bytes = readFileSync(path);
    assert.ok(!bytes.toString("utf8").startsWith("version https://git-lfs.github.com/spec/v1\n"), `${file} must not be an LFS pointer`);
    assert.equal(digest(path), lock.files[file].sha256, `${file} sha256`);
    assert.equal(statSync(path).size, lock.files[file].size, `${file} byte length`);
  }
  assert.equal(readFileSync(join(here, "../build/wasm/phy_engine.wasm")).subarray(0, 8).toString("hex"), "0061736d01000000");
});
