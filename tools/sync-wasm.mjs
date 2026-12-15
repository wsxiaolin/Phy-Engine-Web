#!/usr/bin/env node
// Download ONE verified Actions artifact. Never compile, run npm, or pull LFS assets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { root, sourcePin, recipe, buildInputPaths, verifyPayload, runtimeFiles, payloadFiles, sha256, readJSON, digestFile } from "./wasm-artifact.mjs";

const repository = "wsxiaolin/Phy-Engine-Web";
function command(bin, args, options = {}) {
  return execFileSync(bin, args, { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options });
}
function api(path) { return JSON.parse(command("gh", ["api", path])); }
async function downloadArchive(artifact, destination) {
  // Keep the GitHub token in memory. Fetch the API redirect manually so it is
  // never sent to the external storage host; fetch its signed URL with no auth.
  mkdirSync(destination, { recursive: true });
  const token = command("gh", ["auth", "token", "--hostname", "github.com"]).trim();
  assert.ok(token, "gh auth token is required for the GitHub Actions API");
  const response = await fetch(`https://api.github.com/repos/${repository}/actions/artifacts/${artifact.id}/zip`, {
    redirect: "manual", signal: AbortSignal.timeout(30000),
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
  });
  let zip;
  if (response.status === 301 || response.status === 302 || response.status === 303) {
    const location = response.headers.get("location");
    assert.ok(location, "artifact API did not return a download location");
    const url = new URL(location);
    assert.equal(url.protocol, "https:", "artifact download must use HTTPS");
    assert.ok(url.hostname.endsWith(".blob.core.windows.net") || url.hostname.endsWith(".githubusercontent.com"), "unexpected artifact storage host");
    const body = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60000) });
    assert.equal(body.status, 200, `artifact storage returned HTTP ${body.status}`);
    const length = Number(body.headers.get("content-length") || 0);
    assert.ok(!length || length < 64 * 1024 * 1024, "artifact archive size limit");
    const chunks = [];
    let total = 0;
    for await (const chunk of body.body) {
      total += chunk.length;
      assert.ok(total < 64 * 1024 * 1024, "artifact archive size limit");
      chunks.push(Buffer.from(chunk));
    }
    zip = Buffer.concat(chunks, total);
  } else {
    assert.equal(response.status, 200, `artifact API returned HTTP ${response.status}`);
    zip = Buffer.from(await response.arrayBuffer());
  }
  assert.ok(zip.length > 0 && zip.length < 64 * 1024 * 1024, "artifact archive size limit");
  if (artifact.digest) assert.equal(`sha256:${sha256(zip)}`, artifact.digest, "GitHub artifact archive digest");
  const archive = join(destination, "artifact.zip");
  writeFileSync(archive, zip);
  const payload = join(destination, "payload");
  mkdirSync(payload);
  const python = String.raw`import json, os, pathlib, stat, sys, zipfile
archive, destination, names_json = sys.argv[1:]
expected = set(json.loads(names_json))
with zipfile.ZipFile(archive) as z:
    infos = z.infolist()
    names = [i.filename for i in infos]
    if len(names) != len(expected) or set(names) != expected:
        raise SystemExit("artifact ZIP contains missing or unexpected entries")
    if sum(i.file_size for i in infos) > 64 * 1024 * 1024:
        raise SystemExit("artifact ZIP expands beyond size limit")
    for i in infos:
        p = pathlib.PurePosixPath(i.filename)
        mode = (i.external_attr >> 16) & 0xffff
        if p.is_absolute() or len(p.parts) != 1 or ".." in p.parts or stat.S_ISLNK(mode) or not stat.S_ISREG(mode):
            raise SystemExit("artifact ZIP contains an unsafe path or file type")
    bad = z.testzip()
    if bad is not None:
        raise SystemExit("artifact ZIP CRC failure: " + bad)
    z.extractall(destination)
`;
  command("python3", ["-c", python, archive, payload, JSON.stringify(payloadFiles)]);
  return payload;
}
function argumentsFor(argv) {
  const opts = {};
  while (argv.length) {
    const key = argv.shift();
    if (key === "--check") { opts.check = true; continue; }
    if (key === "--verify-only") { opts.verifyOnly = true; continue; }
    assert.ok(["--run", "--from-dir"].includes(key), `unknown option ${key}`);
    const value = argv.shift();
    assert.ok(value && !value.startsWith("--"), `value required: ${key}`);
    opts[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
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
  const currentRecipe = recipe();
  for (const path of buildInputPaths) assert.equal(lock.recipe[path], currentRecipe[path], `lock build recipe: ${path}`);
  for (const file of runtimeFiles) assert.deepEqual(digestFile(join(targetDir, file)), lock.files[file], `${file}: missing materialized LFS object or digest mismatch`);
  console.log(`Verified checked-in runtime: ${lock.engine.sha}`);
  process.exit(0);
}
assert.match(opts.run || "", /^[1-9][0-9]*$/, "usage: node tools/sync-wasm.mjs --run RUN_ID [--from-dir DIR] [--verify-only], or --check");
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
assert.match(artifact.digest || "", /^sha256:[0-9a-f]{64}$/, "GitHub archive SHA-256 is required");
assert.ok(artifact.size_in_bytes < 64 * 1024 * 1024, "unexpectedly large artifact");
assert.equal(artifact.workflow_run.id, run.id);
assert.equal(artifact.workflow_run.head_sha, run.head_sha);

// Cache remains inside this worktree, is ignored, and is retained for inspection.
mkdirSync(join(root, ".cache"), { recursive: true });
const staging = mkdtempSync(join(root, ".cache/wasm-sync-"));
const official = await downloadArchive(artifact, staging);
const downloaded = opts.fromDir ? resolve(opts.fromDir) : official;
assert.ok(lstatSync(downloaded).isDirectory() && !lstatSync(downloaded).isSymbolicLink(), "payload directory must not be a symlink");
assert.deepEqual(readdirSync(downloaded).sort(), [...payloadFiles].sort(), "unexpected payload entries");
for (const name of payloadFiles) {
  assert.ok(lstatSync(join(downloaded, name)).isFile(), `regular file required: ${name}`);
  assert.equal(sha256(readFileSync(join(downloaded, name))), sha256(readFileSync(join(official, name))), `official archive file digest: ${name}`);
}
const manifest = verifyPayload(downloaded);
assert.equal(manifest.provenance.runId, String(run.id));
assert.equal(manifest.provenance.runAttempt, String(run.run_attempt));
assert.equal(manifest.provenance.headSha, run.head_sha);
// A download-only review leaves build/wasm untouched; it verifies the exact
// archive without requiring a separately configured local LFS smudge filter.
if (opts.verifyOnly) {
  for (const [path, expected] of Object.entries(manifest.recipe)) {
    const remote = command("gh", ["api", "-H", "Accept: application/vnd.github.raw+json", `repos/${repository}/contents/${path}?ref=${run.head_sha}`], { encoding: "buffer" });
    assert.equal(sha256(remote), expected, `remote recipe digest: ${path}`);
  }
  console.log(`Verified archive and source recipe only (no runtime changes): ${manifest.provenance.url}`);
  console.log(`Payload retained at ${downloaded}`);
  process.exit(0);
}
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
