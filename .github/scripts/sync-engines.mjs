// Only runs from the downstream main checkout. The plan step treats downloads as
// data. The App step publishes an allowlisted Git tree, never a checkout or patch
// supplied by another job. No upstream JS/WASM is evaluated in this workflow.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { currentLock, lockURL, resolveLock } from "../../tools/electromagnetism-package.mjs";
import { readJSON, sourcePin } from "../../tools/wasm-artifact.mjs";

const repo = "wsxiaolin/Phy-Engine-Web";
const { GITHUB_SHA: base, ENGINE: engine, GH_TOKEN: token, SYNC_BOT: bot } = process.env;
const circuit = engine === "circuit";
const source = circuit ? "wsxiaolin/Phy-Engine" : "wsxiaolin/electromagnetism-engine-rust";
const branch = circuit ? "master" : "main";
const pin = "tools/wasm-source.json";
const wasm = "build/wasm/phy_engine.wasm";
const lock = "build/wasm/wasm-lock.json";
const runtime = ["build/wasm/phy_engine.js", wasm, lock];
const rust = "tools/electromagnetism-lock.json";
const digest = (value) => { assert.match(value, /^[a-f0-9]{40}$/); return value; };
const output = (key, value) => appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const stage = (...paths) => git("add", "--", ...paths);
const candidate = (sha) => `automation/circuit-build/${base}-${sha}`;
const prefix = `automation/sync-${engine}/`;

async function request(repository, path, method = "GET", body, optional = false) {
  // Never present an installation token to an upstream repository.
  const response = await fetch(`https://api.github.com/repos/${repository}${path ? `/${path}` : ""}`, {
    method, redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { Accept: "application/vnd.github+json", "Content-Type": "application/json",
      ...(repository === repo ? { Authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  if (optional && response.status === 404) return null;
  assert.ok(response.ok, `${method} ${repository}/${path}: HTTP ${response.status}`);
  return response.json();
}
const api = (...args) => request(repo, ...args);
const ref = async (name) => (await api(`git/ref/heads/${name}`, "GET", undefined, true))?.object.sha;
const upstream = async () => {
  const metadata = await request(source, "");
  assert.ok(metadata.full_name === source && metadata.visibility === "public" && !metadata.archived &&
    !metadata.disabled && metadata.default_branch === branch, "upstream identity or default branch changed");
  const tip = await request(source, `git/ref/heads/${branch}`);
  assert.equal(tip.ref, `refs/heads/${branch}`);
  assert.equal(tip.object.type, "commit");
  return digest(tip.object.sha);
};

export async function forward(repository, from, to, lookup = request) {
  digest(from); digest(to);
  if (from === to) return false;
  const result = await lookup(repository, `compare/${from}...${to}?per_page=1`);
  assert.ok(result.status === "ahead" && result.merge_base_commit.sha === from && result.behind_by === 0,
    `${repository}: refusing a rewind or divergent history`);
  return true;
}

async function exactCommit(sha, tree) {
  const commit = await api(`git/commits/${digest(sha)}`);
  assert.equal(commit.tree.sha, tree, "unexpected tree on reserved branch");
  assert.deepEqual(commit.parents.map((p) => p.sha), [base], "candidate must be based only on this main");
}

// Only workflow_dispatch on our exact, pin-only tree is eligible. Never use the
// last successful artifact on some other ref, attempt, workflow, or fork.
export async function buildState(name, sha, get = api) {
  const params = new URLSearchParams({ event: "workflow_dispatch", branch: name, head_sha: sha, per_page: 1 });
  const [run] = (await get(`actions/workflows/circuit-wasm.yml/runs?${params}`)).workflow_runs;
  if (!run) return "dispatch";
  assert.equal(run.head_sha, sha);
  assert.equal(run.head_branch, name);
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.head_repository.full_name, repo);
  assert.equal(run.repository.full_name, repo);
  assert.equal(run.path, ".github/workflows/circuit-wasm.yml");
  if (run.status !== "completed") return "pending";
  if (run.conclusion !== "success") {
    if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch" || run.conclusion === "cancelled") return "dispatch";
    throw new Error(`Circuit build ${run.id} failed; inspect it before manually retrying Sync upstream engines`);
  }
  const listing = await get(`actions/runs/${run.id}/artifacts?per_page=100`);
  const matches = listing.artifacts.filter((a) => a.name === `circuit-wasm-${run.run_attempt}` && !a.expired);
  if (matches.length === 0) return "dispatch";
  assert.equal(matches.length, 1);
  assert.match(matches[0].digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(matches[0].workflow_run.head_sha, sha);
  return run;
}

async function plan() {
  const target = await upstream();
  const before = circuit ? sourcePin().engine.sha : currentLock().commit;
  if (!await forward(source, before, target)) return console.log(`${engine} already at ${target}`);
  output("target", target);
  if (circuit) {
    const inputs = sourcePin();
    assert.deepEqual(readJSON(lock).engine, inputs.engine);
    inputs.engine.sha = target;
    write(pin, inputs);
    stage(pin);
    const name = candidate(target);
    const sha = await ref(name);
    if (!sha) return output("mode", "candidate");
    await exactCommit(sha, git("write-tree"));
    const state = await buildState(name, sha);
    if (state === "pending") return console.log(`Waiting for ${name}`);
    if (state === "dispatch") return output("mode", "candidate");
    const node = (args) => execFileSync(process.execPath, ["tools/sync-wasm.mjs", ...args], { stdio: "inherit" });
    node(["--run", String(state.id)]);
    node(["--check"]);
    const provenance = readJSON(lock).provenance;
    assert.equal(provenance.headSha, sha);
    assert.equal(provenance.runAttempt, String(state.run_attempt));
    stage(...runtime);
  } else {
    write(lockURL, await resolveLock(target));
    stage(rust);
  }
  output("mode", "pr");
}

function uploadLfs() {
  const { sha256, size } = readJSON(lock).files["phy_engine.wasm"];
  assert.match(sha256, /^[a-f0-9]{64}$/);
  assert.equal(git("show", `:${wasm}`), `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${size}`);
  assert.equal(git("remote", "get-url", "origin").replace(/\.git$/, ""), `https://github.com/${repo}`);
  // No push hook runs for a Git Data API ref. Explicitly upload the *one*
  // object before creating the ref, with a transient Git credential helper.
  const helper = '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
  git("-c", "credential.helper=", "-c", `credential.helper=${helper}`, "lfs", "push", "--object-id", "origin", sha256);
}

async function createBranch(name, tree, paths, message) {
  const existing = await ref(name);
  if (existing) {
    await exactCommit(existing, tree);
    return existing;
  }
  const entries = [];
  for (const path of paths) {
    const bytes = execFileSync("git", ["show", `:${path}`], { maxBuffer: 16 * 1024 * 1024 });
    const blob = await api("git/blobs", "POST", { content: bytes.toString("base64"), encoding: "base64" });
    entries.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const built = await api("git/trees", "POST", { base_tree: git("rev-parse", "HEAD^{tree}"), tree: entries });
  assert.equal(built.sha, tree, "published tree must match the verified index");
  const commit = await api("git/commits", "POST", { message, parents: [base], tree });
  assert.equal(await ref("main"), base);
  await api("git/refs", "POST", { ref: `refs/heads/${name}`, sha: commit.sha });
  return digest(commit.sha);
}

// Preflight *all* older App proposals before creating a PR. The upstream
// default can rewind relative to an open proposal while still ahead of main.
export async function predecessors(name, target, owner, refPrefix, get = api, compare = forward) {
  const older = [];
  for (let page = 1; ; page++) {
    const open = await get(`pulls?state=open&base=main&per_page=100${page === 1 ? "" : `&page=${page}`}`);
    for (const pr of open) {
      if (pr.user.login !== owner || pr.head.repo?.full_name !== repo || pr.head.ref === name ||
          !pr.head.ref.startsWith(refPrefix)) continue;
      const match = /^([a-f0-9]{40})-([a-f0-9]{40})-([a-f0-9]{40})$/.exec(pr.head.ref.slice(refPrefix.length));
      if (!match) continue;
      const [, oldBase, oldTarget, tree] = match;
      const commit = await get(`git/commits/${digest(pr.head.sha)}`);
      if (commit.tree.sha !== tree || commit.parents.length !== 1 || commit.parents[0].sha !== oldBase) continue;
      await compare(repo, oldBase, base);
      await compare(source, oldTarget, target);
      if (!pr.draft) older.push(pr);
    }
    if (open.length < 100) return older;
  }
}

async function publish() {
  const { MODE: mode, TARGET: target } = process.env;
  assert.ok(mode === "pr" || (mode === "candidate" && circuit));
  assert.match(bot, /^[a-z0-9-]+\[bot\]$/i);
  assert.equal(await upstream(), digest(target), "upstream moved; retry from a fresh plan");
  const allowed = circuit ? (mode === "pr" ? [pin, ...runtime] : [pin]) : [rust];
  assert.equal(circuit ? sourcePin().engine.sha : currentLock().commit, target);
  const paths = git("diff", "--cached", "--name-only", "--no-renames").split("\n");
  assert.ok(paths.includes(allowed[0]) && paths.every((path) => allowed.includes(path)));
  const tree = digest(git("write-tree"));
  const title = `Sync ${source} to ${target.slice(0, 12)}`;
  if (mode === "candidate") {
    assert.deepEqual(paths, [pin]);
    const name = candidate(target);
    const sha = await createBranch(name, tree, paths, `Build only: ${title}`);
    output("candidate", name);
    return output("revision", sha);
  }
  const name = `${prefix}${base}-${target}-${tree}`;
  const older = await predecessors(name, target, bot, prefix);
  if (circuit) {
    assert.ok(paths.includes(lock));
    assert.equal(readJSON(lock).engine.sha, target);
    uploadLfs();
  }
  const sha = await createBranch(name, tree, paths, title);
  assert.equal(await ref("main"), base);
  assert.equal(await ref(name), sha);
  const prior = await api(`pulls?state=all&head=${encodeURIComponent(`wsxiaolin:${name}`)}`);
  assert.ok(prior.length <= 1, "ambiguous branch history");
  if (prior[0]?.state === "closed") return console.log("Respecting a closed proposal");
  const body = `Upstream: https://github.com/${source}/commit/${target}\n\n` + (circuit
    ? `Verified circuit build: ${readJSON(lock).provenance.url}. Runtime stored in Git + LFS.`
    : "All five pkg/ files pinned by SHA-256. Editor CI will verify the installed runtime.");
  const pr = prior[0] ?? await api("pulls", "POST", { base: "main", head: name, title, body });
  assert.equal(pr.user.login, bot);
  assert.equal(pr.head.sha, sha);
  assert.equal(pr.head.repo.full_name, repo);
  assert.equal(pr.base.ref, "main");
  assert.equal(pr.base.sha, base);
  // Never force-push a reviewed branch. Close only previously checked App
  // proposals with intact heads after the replacement exists.
  for (const old of older) {
    if (old.number === pr.number || await ref(old.head.ref) !== old.head.sha) continue;
    await api(`pulls/${old.number}`, "PATCH", { state: "closed" });
  }
  output("pr", pr.number);
  output("head", sha);
  output("branch", name);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(process.env.GITHUB_REPOSITORY, repo);
  assert.equal(process.env.GITHUB_REF, "refs/heads/main");
  assert.ok(token && ["rust", "circuit"].includes(engine));
  assert.equal(git("rev-parse", "HEAD"), digest(base));
  assert.equal(await ref("main"), base, "stale main checkout");
  if (process.argv[2] === "plan") await plan();
  else if (process.argv[2] === "publish") await publish();
  else throw new Error("Expected plan or publish");
}
