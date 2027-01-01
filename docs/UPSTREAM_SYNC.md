# Synchronizing upstream engines

[Sync upstream engines](../.github/workflows/sync-engines.yml) runs once a day at 23:23 UTC and accepts **Run workflow** on `main`. It commits directly to `main` with the workflow's own `GITHUB_TOKEN`; there is no pull request, no GitHub App and no stored secret.

After a push it dispatches [Editor CI](../.github/workflows/ci.yml) and [the Pages deployment](../.github/workflows/pages.yml) explicitly, because GitHub does not start `push`-triggered workflows for `GITHUB_TOKEN` pushes.

## What happens when a pin moves

- **Rust** (`wsxiaolin/electromagnetism-engine-rust:main`): downloads the five `pkg/` files, hashes them, writes [the lock](../tools/electromagnetism-lock.json), then installs and smoke-tests the pinned runtime before committing.
- **C++** (`wsxiaolin/Phy-Engine:master`): writes the new pin on a temporary build branch, dispatches [the existing WASM build](../.github/workflows/circuit-wasm.yml) on it, waits for that run, then reuses [the downloader and checks](WASM_SYNC.md) to stage only the pin, glue, WASM and lock on `main`. The temporary branch is deleted afterwards.
- An unchanged pin does nothing. A failed build, missing artifact, digest mismatch or malformed file stops the run without touching `main`; the next daily run retries.

The lock and pin are the source of truth: `node tools/sync-wasm.mjs --check` and the regular build verify them locally.

## Recovery

- If a run was interrupted, start **Sync upstream engines** again on current `main`.
- To pause the automation, disable the workflow in the Actions tab.
