#!/usr/bin/env node
// Daily, direct-push sync of the two pinned engines. No App, no PR, no secrets
// beyond the workflow's GITHUB_TOKEN. Push-triggered workflows do not run for
// GITHUB_TOKEN pushes, so this script dispatches the normal CI and Pages runs.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const repository = "wsxiaolin/Phy-Engine-Web";
const rustRepository = "wsxiaolin/electromagnetism-engine-rust";
const circuitRepository = "wsxiaolin/Phy-Engine";
const rustLockPath = "tools/electromagnetism-lock.json";
const circuitPinPath = "tools/wasm-source.json";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function command(bin, args, options = {}) {
  return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options });
}
const git = (...args) => command("git", args);
const gh = (...args) => command("gh", args);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function remoteHead(repo, branch) {
  const output = git("ls-remote", `https://github.com/${repo}.git`, `refs/heads/${branch}`);
  const sha = output.trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`cannot resolve ${repo}:${branch}`);
  return sha;
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function syncRustLock() {
  const lock = readJson(rustLockPath);
  const commit = remoteHead(rustRepository, "main");
  if (commit === lock.commit) {
    console.log(`Rust engine already pinned at ${commit}`);
    return false;
  }
  const files = {};
  for (const name of Object.keys(lock.files)) {
    const url = `https://raw.githubusercontent.com/${rustRepository}/${commit}/pkg/${name}`;
    files[name] = digest(await download(url));
  }
  writeFileSync(rustLockPath, `${JSON.stringify({ commit, files }, null, 2)}\n`);
  // Verify the pinned bytes install and the runtime answers a real request.
  command("node", ["tools/sync-electromagnetism-engine.mjs"]);
  command("node", ["tools/electromagnetism_smoke.mjs"]);
  console.log(`Rust engine ${lock.commit} -> ${commit}`);
  return true;
}

async function waitForWorkflow(branch, expectedSha) {
  const deadline = Date.now() + 30 * 60 * 1000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(
      gh("run", "list", "--repo", repository, "--workflow", "circuit-wasm.yml", "--branch", branch, "--limit", "1",
        "--json", "databaseId,status,conclusion,headSha,url").trim() || "[]",
    );
    const run = listed[0];
    if (run && run.headSha === expectedSha && run.status === "completed") return run;
    await sleep(15000);
  }
  throw new Error(`circuit build for ${branch} did not finish in time`);
}

function syncCircuitRuntime() {
  const pin = readJson(circuitPinPath);
  const sha = remoteHead(circuitRepository, "master");
  if (sha === pin.engine.sha) {
    console.log(`Circuit engine already pinned at ${sha}`);
    return null;
  }
  const base = git("rev-parse", "HEAD").trim();
  const branch = `automation/circuit-build/${process.env.GITHUB_RUN_ID || Date.now()}-${sha}`;
  writeFileSync(circuitPinPath, `${JSON.stringify({ ...pin, engine: { ...pin.engine, sha } }, null, 2)}\n`);
  git("checkout", "-B", branch);
  git("commit", "-am", `build: pin Phy-Engine ${sha}`);
  const candidate = git("rev-parse", "HEAD").trim();
  git("push", "origin", `HEAD:refs/heads/${branch}`);
  gh("workflow", "run", "circuit-wasm.yml", "--repo", repository, "--ref", branch);
  return { branch, candidate, base, pin, sha };
}

async function finishCircuitRuntime(plan) {
  const run = await waitForWorkflow(plan.branch, plan.candidate);
  if (run.conclusion !== "success") throw new Error(`circuit build failed: ${run.url}`);
  // Back to the exact main revision before writing the verified runtime.
  git("checkout", "--force", plan.base);
  command("node", ["tools/sync-wasm.mjs", "--run", String(run.databaseId)]);
  writeFileSync(circuitPinPath, `${JSON.stringify({ ...plan.pin, engine: { ...plan.pin.engine, sha: plan.sha } }, null, 2)}\n`);
  command("node", ["tools/wasm-smoke.mjs"]);
  git("push", "origin", "--delete", plan.branch, { stdio: ["ignore", "pipe", "ignore"] });
  console.log(`Circuit engine ${plan.pin.engine.sha} -> ${plan.sha} (run ${run.databaseId})`);
  return true;
}

function commitAndPush() {
  if (!git("status", "--porcelain").trim()) {
    console.log("Nothing to synchronize");
    return false;
  }
  git("config", "user.name", "github-actions[bot]");
  git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  git("add", "--", rustLockPath, circuitPinPath, "build/wasm");
  git("commit", "-m", "chore: sync upstream engine pins and verified runtimes");
  git("fetch", "origin", "main");
  try {
    git("rebase", "origin/main");
  } catch (error) {
    git("rebase", "--abort");
    throw error;
  }
  git("push", "origin", "HEAD:refs/heads/main");
  return true;
}

// Circuit builds run through workflow_dispatch and are awaited, so the two
// engines are synchronized one after another rather than concurrently.
async function main() {
  const circuit = syncCircuitRuntime();
  let changed = false;
  if (circuit) changed = await finishCircuitRuntime(circuit);
  if (await syncRustLock()) changed = true;
  if (changed) {
    commitAndPush();
    // GITHUB_TOKEN pushes do not trigger push workflows: run them explicitly.
    gh("workflow", "run", "ci.yml", "--repo", repository, "--ref", "main");
    gh("workflow", "run", "pages.yml", "--repo", repository, "--ref", "main");
  }
}

await main();
