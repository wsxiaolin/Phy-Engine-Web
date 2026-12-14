#!/usr/bin/env node
// Download ONE verified Actions artifact. Never compile, run npm, or pull LFS assets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { root, sourcePin, recipe, verifyPayload, runtimeFiles, payloadFiles, sha256, readJSON, digestFile } from "./wasm-artifact.mjs";

const repository = "wsxiaolin/Phy-Engine-Web";
function command(bin, args, options = {}) {
  return execFileSync(bin, args, { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options });
}
function api(path) { return JSON.parse(command("gh", ["api", path])); }
function argumentsFor(argv) {
  const opts = { via: "gh" };
  while (argv.length) {
    const key = argv.shift();
    if (key === "--check") { opts.check = true; continue; }
    assert.ok(["--run", "--via", "--from-dir"].includes(key), `unknown option ${key}`);
    const value = argv.shift();
    assert.ok(value && !value.startsWith("--"), `value required: ${key}`);
    opts[key.slice(2)] = value;
  }
  assert.ok(["gh", "api"].includes(opts.via), "--via gh|api");
  return opts;
}
const opts = argumentsFor(process.argv.slice(2));
const targetDir = join(root, "build/wasm");
const lockPath = join(targetDir, "wasm-lock.json");
if (opts.check) {
  const lock = readJSON(lockPath);
  assert.equal(lock.schemaVersion, 1);
  const pin = sourcePin();
  assert.deepEqual(lock.engine, pin.engine, "lock engine pin");
  assert.deepEqual(lock.emsdk, pin.emsdk, "lock emsdk pin");
  assert.deepEqual(lock.recipe, recipe(), "lock recipe");
  for (const file of runtimeFiles) assert.deepEqual(digestFile(join(targetDir, file)), lock.files[file], `${file}: missing materialized LFS object or digest mismatch`);
  console.log(`Verified checked-in runtime: ${lock.engine.sha}`);
  process.exit(0);
}
assert.match(opts.run || "", /^[1-9][0-9]*$/, "usage: node tools/sync-wasm.mjs --run RUN_ID [--via gh|api] [--from-dir DIR], or --check");
const run = api(`repos/${repository}/actions/runs/${opts.run}`);
assert.equal(run.status, "completed", "run must complete first");
assert.equal(run.conclusion, "success", "only successful runs can be synchronized");
assert.equal(run.repository.full_name, repository);
assert.equal(run.head_repository.full_name, repository, "review a fork's code in this repository before syncing");
assert.equal(run.path, ".github/workflows/circuit-wasm.yml", "expected build workflow");
const artifactName = `circuit-wasm-${run.run_attempt}`;
const listing = api(`repos/${repository}/actions/runs/${opts.run}/artifacts?per_page=100`);
const matches = listing.artifacts.filter((a) => a.name === artifactName && !a.expired);
assert.equal(matches.length, 1, "exactly one unexpired artifact for this run attempt is required");
const artifact = matches[0];
assert.ok(artifact.size_in_bytes < 64 * 1024 * 1024, "unexpectedly large artifact");
assert.equal(artifact.workflow_run.id, run.id);
assert.equal(artifact.workflow_run.head_sha, run.head_sha);

// Cache remains inside this worktree, is ignored, and is retained for inspection.
mkdirSync(join(root, ".cache"), { recursive: true });
const staging = mkdtempSync(join(root, ".cache/wasm-sync-"));
let downloaded = staging;
if (opts["from-dir"]) {
  downloaded = resolve(opts["from-dir"]);
} else if (opts.via === "gh") {
  command("gh", ["run", "download", opts.run, "--repo", repository, "--name", artifactName, "--dir", downloaded], { stdio: "inherit" });
} else {
  // gh api handles GitHub's authenticated redirect without putting tokens in argv.
  const zip = command("gh", ["api", `repos/${repository}/actions/artifacts/${artifact.id}/zip`], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  if (artifact.digest) assert.equal(`sha256:${sha256(zip)}`, artifact.digest, "GitHub artifact archive digest");
  const archive = join(staging, "artifact.zip");
  writeFileSync(archive, zip);
  const names = command("unzip", ["-Z1", archive]).trim().split("\n").sort();
  assert.deepEqual(names, [...payloadFiles].sort(), "archive must contain only expected top-level files");
  downloaded = join(staging, "payload");
  mkdirSync(downloaded);
  command("unzip", ["-q", archive, "-d", downloaded]);
}
assert.deepEqual(readdirSync(downloaded).sort(), [...payloadFiles].sort(), "unexpected payload entries");
for (const name of payloadFiles) assert.ok(lstatSync(join(downloaded, name)).isFile(), `regular file required: ${name}`);
const manifest = verifyPayload(downloaded);
assert.equal(manifest.provenance.runId, String(run.id));
assert.equal(manifest.provenance.runAttempt, String(run.run_attempt));
assert.equal(manifest.provenance.headSha, run.head_sha);
// Inspect trusted remote source at run SHA too, not just self-described metadata.
for (const [path, expected] of Object.entries(manifest.recipe)) {
  const remote = command("gh", ["api", "-H", "Accept: application/vnd.github.raw+json", `repos/${repository}/contents/${path}?ref=${run.head_sha}`], { encoding: "buffer" });
  assert.equal(sha256(remote), expected, `remote recipe digest: ${path}`);
}
const dirty = command("git", ["status", "--porcelain", "--", ...runtimeFiles.map((f) => `build/wasm/${f}`), "build/wasm/wasm-lock.json"]);
assert.equal(dirty.trim(), "", "commit or preserve local runtime changes before syncing");
const attr = command("git", ["check-attr", "filter", "--", "build/wasm/phy_engine.wasm"]);
assert.match(attr, /: filter: lfs\s*$/, "WASM must remain tracked by Git LFS");
command("git", ["lfs", "version"]);
assert.ok(targetDir.startsWith(root) && targetDir.endsWith(`${sep}build${sep}wasm`));
assert.ok(!lstatSync(targetDir).isSymbolicLink(), "runtime directory must not be a symlink");
for (const name of [...runtimeFiles, "wasm-lock.json"]) {
  if (existsSync(join(targetDir, name))) assert.ok(!lstatSync(join(targetDir, name)).isSymbolicLink(), "runtime files must not be symlinks");
}
// All network and validation steps precede the small local update. No git add,
// commits, configuration changes, force pushes, or writes to any other checkout.
for (const name of runtimeFiles) copyFileSync(join(downloaded, name), join(targetDir, name));
const lock = { ...manifest, artifact: { id: artifact.id, name: artifact.name, archiveDigest: artifact.digest || null }, smoke: readJSON(join(downloaded, "smoke.json")) };
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
for (const name of runtimeFiles) assert.deepEqual(digestFile(join(targetDir, name)), manifest.files[name]);
console.log(`Synchronized ${manifest.engine.sha} from ${run.html_url}`);
console.log("Review and commit build/wasm/phy_engine.js, phy_engine.wasm (Git LFS), and wasm-lock.json.");
console.log(`Downloaded payload retained at ${downloaded}`);
