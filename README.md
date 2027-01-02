# Phy-Engine Web

A browser based circuit editor for Physics Lab. It uses Three.js for the scene and the C++ Phy-Engine WebAssembly build for circuit analysis. The editor can also run as a standalone page or as an embedded editor hosted by the Physics Lab portal.

This repository contains the web application, model assets, the checked-in WASM build, and the scripts used to extract Unity assets and verify engine behavior. It does not contain the C++ engine source or the Unity project. See [the engine contract](docs/ENGINE_API.md) for the current adapter assumptions.

## Quick start

Requirements: Node.js 24, npm, Git LFS, and a modern browser with WebAssembly and WebGL support.

```sh
git lfs install
git lfs pull
cd web
npm ci
npm run dev
```

Vite prints the local URL, usually `http://localhost:5173`. The dev server reads `build/assets` and `build/wasm` directly. The catalogue and required binaries must be present, so run `git lfs pull` after cloning.

Build and preview the production site:

```sh
cd web
npm run build
npm run preview
```

The build writes the standalone editor and the embed entry to `web/dist/`, and copies `build/assets` and `build/wasm` into that directory. Use `web/dist/` as the static hosting root. GitHub Pages deployment is configured in [pages.yml](.github/workflows/pages.yml) for pushes to `main`.

## What is included

- 3D circuit editing with component placement, rotation, properties, wires, charts, and simulation controls.
- Unity compatible `.plsave` import and export.
- Engine backed simulation for the models listed as supported in `web/src/catalog.js`. Other catalog models may be available for placement while remaining non-simulatable.
- Local experiment storage when standalone. Community browsing uses the Vite `/community-api` proxy in development/preview; a static production host must provide an equivalent same-origin reverse proxy. In a portal iframe, community requests are delegated to the parent.
- A portal embed entry at `web/embed.html`. The bridge is enabled when the page is loaded with `?portal=1` inside a same-origin iframe.

The project includes the circuit editor and an independent [electromagnetism MVP](docs/ELECTROMAGNETISM-WEB.md) at `electromagnet.html`. The latter lazily loads a pinned Rust WASM engine and uses a separate JSON API; the original C++ circuit runtime is unchanged. The celestial mode is not implemented.

## Checks

The repository CI builds the app, runs the embed bridge tests, and checks the WASM and `.plsave` round trip:

```sh
npm ci --prefix web
npm run build --prefix web
node --test tools/embed_bridge.test.mjs
node tools/smoke_test.mjs
node tools/verify_plsave.mjs
```

Browser interaction checks are in `tools/verify_*.mjs`. They require a Chromium executable and the `playwright` package to be available in the environment; set `CHROMIUM_PATH` and `UI_URL` as needed. They are not part of the current CI workflow.

## WASM and Unity asset maintenance

Normal frontend work uses the checked-in WASM and assets. Rebuild them only when changing the C++ Phy-Engine or the Unity source assets.

[Upstream synchronization](docs/UPSTREAM_SYNC.md) can propose verified engine updates on a schedule or on demand. It does not change the deployment inputs until a PR merges. For a manual circuit update, change the full upstream SHA in [`tools/wasm-source.json`](tools/wasm-source.json), let the **Circuit WASM build** PR workflow build and electrically test it with emsdk 4.0.22, then synchronize that successful run:

```sh
node tools/sync-wasm.mjs --run RUN_ID
node tools/sync-wasm.mjs --check
```

Commit both files in `build/wasm/` and `wasm-lock.json`; the WASM stays in Git LFS. Production uses these committed files, not the temporary Actions artifact. See [WASM_SYNC.md](docs/WASM_SYNC.md) for the source/digest checks, `gh api` fallback, and reproducible remote rebuild procedure.

Asset extraction reads a local Physics-Lab 2.0 checkout in `unity/`. From the repository root, clone it and materialize its LFS files, then install Python and PyYAML and run the relevant extractor:

```sh
git clone --filter=blob:none --single-branch --branch 2.0 \
  https://github.com/NetLogo-Mobile/Physics-Lab.git unity
cd unity && git lfs pull && cd ..
python3 -m pip install pyyaml
python3 tools/extract_components.py
python3 tools/extract_room.py
```

Review the generated catalogue and GLB files before committing asset changes. See [HANDOVER.md](docs/HANDOVER.md) for the extraction and coordinate-system notes.

### Component previews and shared textures

By default, the palette reads `assets/thumbnails/<GLB stem>.webp` relative to Vite's frontend base. An optional `MODEL_BASE_URL` selects a separate [model asset root](docs/MODEL_CDN.md) for previews, catalog, chips, room and components without changing the frontend, API or WASM base. The GitHub Pages build reads the same repository variable; leave it unset for same-origin hosting. Run `node tools/verify_component_assets.mjs [outDir]` after building to compare geometry and texture bytes with the sources.

These 240×160 previews are checked in under `build/assets/thumbnails/`; a missing preview leaves the name and button usable and never loads a model. Refresh the matching offline renders in `build/refshot/` when models change, then run `python3 tools/generate_component_thumbnails.py` with Pillow and WebP support. The generator uses the reference panel of the existing comparison for the missing Yes Gate render and preserves the square-wave icon. The renders are offline references, not live snapshots of dynamically added chip markings or sockets. Normal Vite builds require neither Python nor a browser.

Development serves the original LFS models. Production builds externalize identical PNG/JPEG payloads of at least 8 KiB shared across models, without re-encoding them. Only the extractor's supported single-buffer layout is repacked; other GLBs stay intact. Keep `assets/components/textures/` next to the built GLBs: image URIs resolve against the GLB URL, not the page. For a self-contained GLB build set `PHY_KEEP_EMBEDDED_TEXTURES=1` before `npm run build --prefix web`. This switch does not alter the source models or affect the thumbnails. Byte deduplication does not repair pre-existing texture encoding issues, notably the embedded PSD labelled PNG in `Resistance_Box.glb`.

## Portal embedding

The editor uses a small `postMessage` protocol defined in `web/src/embed-bridge.js`. A same-origin host loads `embed.html?portal=1` relative to the editor deployment path, waits for `editor:ready`, then sends serialized circuit documents using `editor:load`. It can request a current document with `editor:snapshot`. Requests and responses carry the channel `plweb2:phy-engine-web:v1` and an id. The bridge checks both the parent window and origin before handling messages. Community API calls are forwarded to the parent while embedded.

The portal shell is maintained in the separate `plweb2` repository. This repository provides the iframe editor entry and bridge; it does not include or publish the portal shell.

## Documentation map

- [ELECTROMAGNETISM-WEB.md](docs/ELECTROMAGNETISM-WEB.md): independent Rust WASM field and force MVP.
- [ENGINE_API.md](docs/ENGINE_API.md): `.plsave`, C API and ModelID adapter reference.
- [HANDOVER-WEB.md](docs/HANDOVER-WEB.md): current development, build, and integration notes.
- [EMBED.md](docs/EMBED.md): iframe setup and `postMessage` protocol.
- [HANDOVER.md](docs/HANDOVER.md): Unity 资产提取、坐标和模型解析注意事项。
- [PLAN.md](docs/PLAN.md): 产品范围、当前功能状态和维护优先级。
