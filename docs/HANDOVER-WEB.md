# Web editor maintenance notes

This document describes the current web editor layout and the commands used to maintain it. The root [README](../README.md) is the first stop for setup and normal build commands. Old dated handover logs were removed from this file because they described earlier repository states.

## Source layout

| Path | Responsibility |
|---|---|
| `web/src/main.js` | Standalone editor bootstrap |
| `web/src/embed.js` | Embed entry that reuses the standalone bootstrap |
| `web/src/embed-bridge.js` | Same-origin portal message bridge and delegated API requests |
| `web/src/app.js` | Editor lifecycle, pointer input, simulation controls, and UI actions |
| `web/src/interactions.js` | Confirmed model operations, momentary state and pointer tap threshold |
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
node --test tools/embed_bridge.test.mjs tools/component_editor.test.mjs tools/wasm-lock.test.mjs
node tools/smoke_test.mjs
node tools/verify_plsave.mjs
```

`smoke_test.mjs` exercises a small resistor circuit through load, build, analyze, write-back, and dump. `verify_plsave.mjs` checks save compatibility and engine round trips. `embed_bridge.test.mjs` checks message origin/source validation, request ordering, snapshots, and embed autosave behavior.

The browser checks named `tools/verify_*.mjs` are optional and require a Chromium executable plus Playwright. Most accept `CHROMIUM_PATH` and `UI_URL`; inspect the script before invoking it because some write screenshots or start their own local server. Browser checks are not part of the CI workflow.

## Component interaction contract

A body tap on Simple Switch, Air Switch or Logic Input toggles `开关` between 0 and 1. Movement greater than 3 screen pixels starts a component drag and suppresses the tap. Terminal hits keep priority over component bodies. Locked components can be selected but cannot be dragged or operated.

SPDT Switch and DPDT Switch expose separate **左侧开关** and **右侧开关** buttons. Left selects state 1 or returns state 1 to neutral 0; right selects state 2 or returns state 2 to 0. A body tap selects these components without choosing a direction. Their pole angles follow the Unity `Render()` methods: SPDT states 0/1/2 use 45°/0°/-180°, and DPDT uses 45°/-180°/0°. The inner pole mesh rotates; the imported parent transform stays intact. The frontend keeps the PL `开关` values 0/1/2 in the solver payload. The pinned adapter maps each PL pin group `[0,1,2]` to primitive pins `[1,0,2]`, matching Unity's common/contact ordering. DPDT repeats that mapping for pins 3/4/5.

Push Switch is momentary. Pressing its button surface or holding the **按住按钮** toolbar control inverts `默认开关`; releasing restores that default. Dragging the base moves the component. Pointer capture keeps release working outside the canvas; pointer cancellation, lost capture, window blur and page hiding also release it. Space and Enter hold the toolbar button until keyup or blur. The runtime `switchPushed` flag is separate from stored properties. Normal saves, portal snapshots and autosaves contain the resting position; only `toPlsave(undefined, { includeTransient: true })`, used for simulation, includes the held position. A Push Switch imported without `默认开关` uses its saved position as the resting default for compatibility with older Web documents.

These behaviors follow `SimpleSwitch.cs`, `AirSwitch.cs`, `SPDTSwitch.cs`, `DPDTSwitch.cs`, `PushSwitch.cs`, `PushTrigger.cs` and `LogicInput.cs` in the Unity project. Spark Gap has no direct switch action in its Unity component and receives no interactive operation. This frontend batch does not change the simulation support set. The checked-in Push Switch and Logic Input GLBs contain an empty inactive button node, so their button geometry keeps the available pose; control state and Logic Input LEDs still update. Switching visible on/off meshes is enabled only when both poses contain geometry.

`tools/component_editor.test.mjs` runs without browser or npm dependencies. It covers the model transitions, pole targets, real App pointer dispatch, terminal/lock guards, momentary release paths, keyboard holds and durable versus simulation snapshots. Its Logic Input mesh regression parses the materialized GLB when Git LFS is available. The pinned Circuit WASM job intentionally checks out with `lfs: false`, so that test accepts only the exact tracked LFS pointer for `Logic_Input.glb` (OID `bd45dc20e1288df112bdf0dba5dc200426736557dfdb53e221d61d50a3312db1`, size `1948056`) and then applies the checked-in pose contract: `按钮-开` has no mesh and `按钮-关` has the sole mesh. Arbitrary non-GLB bytes fail the test.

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
