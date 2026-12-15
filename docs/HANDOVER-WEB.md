# Web editor maintenance notes

This document describes the current web editor layout and the commands used to maintain it. The root [README](../README.md) is the first stop for setup and normal build commands. Old dated handover logs were removed from this file because they described earlier repository states.

## Source layout

| Path | Responsibility |
|---|---|
| `web/src/main.js` | Standalone editor bootstrap |
| `web/src/embed.js` | Embed entry that reuses the standalone bootstrap |
| `web/src/embed-bridge.js` | Same-origin portal message bridge and delegated API requests |
| `web/src/app.js` | Editor lifecycle, pointer input, simulation controls, and UI actions |
| `web/src/state.js` | Experiment model and Unity compatible `.plsave` conversion |
| `web/src/engine.js` | WASM loading and C API adapter |
| `web/src/catalog.js` | Asset catalogue, categories, pin layout, and supported ModelID set |
| `web/src/components.js` | Three.js component instances and pin anchors |
| `web/src/wires.js` | Wire routing, rendering, and terminal interaction |
| `web/src/meters.js` | Frontend expansion and readings for meter models |
| `web/src/community.js` | Community API client for standalone use; delegates requests to the host when embedded |
| `web/vite.config.js` | Vite entries, development asset serving, build asset copying, and community API proxy |
| `tools/` | WASM build, asset extraction, smoke checks, and browser verification scripts |
| `build/assets/` | Unity derived GLB files and JSON catalogues |
| `build/wasm/` | C++ Phy-Engine WebAssembly runtime used by the editor |

`web/package.json` defines the normal Vite commands. There is no root `package.json`; use `--prefix web` in repository root, or change into `web/` first.

## Development and build

From the repository root:

```sh
git lfs install
git lfs pull
npm ci --prefix web
npm run dev --prefix web
```

For a production build and local preview:

```sh
npm run build --prefix web
npm run preview --prefix web
```

Vite serves `/assets/*` and `/wasm/*` from `build/` during development. A production build copies both directories into `web/dist/`; deploy that directory as the static site root. `vite.config.js` uses a relative base so the site can run beneath a path prefix, including a GitHub Pages project path.

The `build/` asset files are tracked through Git LFS. If Vite reports a missing binary asset or sees a short pointer file, run `git lfs pull` before rebuilding.

## Verification commands

These commands are used by `.github/workflows/ci.yml`:

```sh
npm ci --prefix web
npm run build --prefix web
node --test tools/embed_bridge.test.mjs
node tools/smoke_test.mjs
node tools/verify_plsave.mjs
```

`smoke_test.mjs` exercises a small resistor circuit through load, build, analyze, write-back, and dump. `verify_plsave.mjs` checks save compatibility and engine round trips. `embed_bridge.test.mjs` checks message origin/source validation, request ordering, snapshots, and embed autosave behavior.

The browser checks named `tools/verify_*.mjs` are optional and require a Chromium executable plus Playwright. Most accept `CHROMIUM_PATH` and `UI_URL`; inspect the script before invoking it because some write screenshots or start their own local server. Browser checks are not part of the CI workflow.

## Portal embed contract

The host loads `web/embed.html?portal=1` in a same-origin iframe. The bridge in `web/src/embed-bridge.js` accepts messages only when both the `event.source` is the parent window and `event.origin` matches the editor origin. Messages use channel `plweb2:phy-engine-web:v1`.

The editor reports `editor:ready`, `editor:error`, `editor:changed`, and `editor:back`. The host can send `editor:load` with a circuit `.plsave` document and `editor:snapshot` to request the latest document and optional thumbnail. Requests are serialized so a snapshot cannot race a previous document load. Community API requests are sent to the parent as `api:request` and resolved by matching `api:response` ids. The parent shell and its routing/API authorization live in the separate `plweb2` repository.

When the page is embedded, standalone autosave restoration is skipped and editor changes are reported to the host. A standalone page uses local storage. Community browsing requires a same-origin `/community-api` route: Vite proxies it in development and preview, while a static production host must provide an equivalent reverse proxy. Portal mode delegates those requests to the parent shell.

## WASM and asset rebuilds

The checked-in WASM and Unity derived assets are sufficient for normal web development. Rebuild them only when the corresponding upstream code or source assets change.

- Circuit engine updates use the pinned-source remote build and verified sync procedure in [WASM_SYNC.md](WASM_SYNC.md). `tools/build_wasm.sh` uses emsdk 4.0.22 and the pinned engine's vendored Abseil sources; `tools/sync-wasm.mjs` imports one successful, verified CI runtime and records its digest lock. No local compile or asset LFS pull is needed.
- `tools/extract_components.py` and `tools/extract_room.py` read the local Physics-Lab Unity checkout under `unity/`. They require Python, PyYAML, and materialized Unity LFS assets.
- After asset extraction, review `build/assets/catalog.json`, `build/assets/chips.json`, and generated geometry before committing.

The `repo/` and `unity/` directories are local ignored clones. Never put credentials in their URLs or commit those clones.

## Known integration boundaries

- The editor's `SUPPORTED` set in `web/src/catalog.js` is the authoritative frontend list of models sent to the engine. Catalogued parts outside this set can still appear in the palette without being simulated.
- Meter models are expanded into resistor sub-networks by `web/src/meters.js`; this is frontend adapter behavior, not a native meter model in the C++ engine.
- Simulation results are computed by Phy-Engine. Unity input semantics, pin ordering, and `.plsave` compatibility are summarized in [ENGINE_API.md](ENGINE_API.md). Update that document whenever `catalog.js`, `meters.js`, or the engine adapter changes.
- The editor reports force/electrical statistics and draws the circuit, but does not implement the Unity celestial or electromagnet modes.
