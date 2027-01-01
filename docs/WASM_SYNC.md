# Reproducible circuit WASM updates

The frontend serves the **committed** `build/wasm/phy_engine.js` and Git LFS object `build/wasm/phy_engine.wasm`. Production never downloads a GitHub Actions artifact. `build/wasm/wasm-lock.json` records the runtime digests, complete upstream SHA, SDK revision, recipe hashes, successful CI run, and smoke results. Actions artifacts are a short-lived hand-off for maintainers; committing the verified files makes the deployed runtime durable.

## Source of truth

Edit `tools/wasm-source.json` in a Web PR. `engine.sha` must be the complete 40-character commit in **wsxiaolin/Phy-Engine**, normally the reviewed upstream PR's merge commit. The initial pin is the merge commit of engine PR #3, `e52b7bbb4eff0bce077ff81161779314792699b8`. Never use `master`, a moving branch, a short SHA, or a tag for the engine ref.

Emscripten is **4.0.22**; the emsdk checkout is pinned to its full 4.0.22 tag commit too. The builder compiles the engine's own vendored Abseil implementations, retains C++ exception catching, exports every extern-C function in `dll_main.cpp`, and publishes heap views through getters that follow memory growth. It does not patch upstream sources or depend on a host Abseil library.

## Build and verify remotely

1. Push the pin/recipe changes and open a PR to `main`. The **Circuit WASM build** workflow has path filters and a single compile job, read-only `contents` permission, no secrets or persisted checkout credentials, repository-wide compile concurrency of one, and a 45-minute timeout. No npm install, browser, all-assets LFS checkout, or local C++ build is needed.
2. Find its completed run:

   ```sh
   gh run list --repo wsxiaolin/Phy-Engine-Web \
     --workflow circuit-wasm.yml --branch YOUR_BRANCH --limit 5
   gh run view RUN_ID --repo wsxiaolin/Phy-Engine-Web
   ```

3. Wait for the **entire Circuit WASM build run** to succeed. Its smoke loads the **just-built** JS/WASM through the real C API: eight `b7..b0` wires from 8bit Input to 8bit Display, values **255 → 0xA5 → 0x3C → 0** in the same circuit with input synchronization, per-pin write-back checks, a grounded 3 V/100 Ω switch loop open and closed, and forced allocator memory growth with all public heap views checked. Frontend component contract tests run on the same revision.

## Synchronize one successful run

Requirements: Node.js 24, Python 3 (standard-library ZIP reader), `gh` authenticated for Actions read access, Git and Git LFS. Run from this checkout, with no uncommitted runtime/lock edits:

```sh
node tools/sync-wasm.mjs --run RUN_ID
```

The downloader uses the authenticated GitHub Actions API to obtain a temporary signed HTTPS link and downloads it without forwarding the GitHub token. It needs Actions read access even with `--verify-only`. It checks GitHub's archive SHA-256, bounds the download and zip expansion, rejects unexpected files, path traversal and symlinks, and unpacks with Python's standard library. Some managed local proxy setups block `gh run download` when it follows Azure redirects, so this path uses a standard HTTPS client for storage instead. `node tools/sync-wasm.mjs --run RUN_ID --verify-only` validates the archive and remote recipe without changing runtime files; it still writes downloaded verification data under this checkout's ignored `.cache/`.

The engine/SDK pin and build/smoke input hashes must match the current checkout. The manifest also records the packaging/downloader hashes at the run's source revision and verifies them against GitHub, but downloader-only maintenance does not require recompiling identical C++ output. A changed source pin, compiler settings, heap-view implementation or smoke contract does require a fresh successful build.

For a manually downloaded artifact, retain the run association. `--from-dir` compares every file with a separately archive-digest-verified copy of that official run (so it still needs network access; a self-written manifest is not trusted):

```sh
gh run download RUN_ID --repo wsxiaolin/Phy-Engine-Web \
  --name circuit-wasm-ATTEMPT --dir .cache/downloaded-wasm
node tools/sync-wasm.mjs --run RUN_ID --from-dir .cache/downloaded-wasm
```

The command only replaces the two runtime files and `wasm-lock.json`; it never stages, commits, pushes, modifies Git configuration, fetches all LFS objects, or touches another checkout. Downloads remain in this worktree's ignored `.cache/` for inspection. It refuses symlinks and dirty runtime paths. Re-running with a committed identical runtime is safe. A changed recipe must be built and tested again before synchronization.

Review and commit all three files:

```sh
node tools/sync-wasm.mjs --check
git diff --stat -- build/wasm
git add build/wasm/phy_engine.js build/wasm/phy_engine.wasm build/wasm/wasm-lock.json
git show :build/wasm/phy_engine.wasm    # must be a small Git LFS pointer
git diff --cached --stat
git commit -m "Update circuit WASM from pinned upstream source"
git push
```

`git add` applies the existing `*.wasm` LFS filter, and ordinary `git push` uploads that single new LFS object through the normal hook. Do not disable the LFS hook. A fresh frontend checkout can materialize just this binary with:

```sh
git lfs pull --include='build/wasm/phy_engine.wasm' --exclude=''
node tools/sync-wasm.mjs --check
```

After the synchronized commit, require Editor CI and the remote circuit smoke to pass, including frontend 8-bit support, before merging. Build artifacts expire after 14 days; if synchronization is delayed, rerun the same pinned workflow. Once committed, the runtime and digest lock survive that expiration. Manual `workflow_dispatch` is also available once the workflow exists on the default branch. The build itself only produces an artifact. The separate [upstream synchronizer](UPSTREAM_SYNC.md) can propose reviewed updates and optionally request GitHub's protected auto-merge.
