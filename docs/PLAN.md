# Project plan and scope

> This file used to be a live milestone tracker. Its completion percentages and dated verification records became stale as the project continued. The current setup and checks are in [README.md](../README.md); implementation details are in [HANDOVER-WEB.md](HANDOVER-WEB.md). This document now records the maintained scope and known boundaries, not a claim that every Unity feature is complete.

## Product scope

Phy-Engine Web is a browser based editor for Physics Lab circuit experiments. It combines:

- Three.js rendering and Unity-derived component/room assets.
- A frontend editor and circuit interaction model.
- The C++ Phy-Engine WASM runtime for supported analog/digital simulation.
- `.plsave` import and export.
- A standalone entry with local experiment storage and community browsing.
- An embed entry and `postMessage` bridge for the Physics Lab portal.

It does not implement the Unity celestial or electromagnetism modes. See [EMBED.md](EMBED.md) for the portal contract and [ENGINE_API.md](ENGINE_API.md) for engine compatibility details.

## Current feature status

| Area | Current state | Source of truth |
|---|---|---|
| Asset catalogue and Three.js scene | Implemented; assets load on demand from the checked-in `build/assets` catalogue and GLB files | `web/src/catalog.js`, `web/src/components.js`, `web/src/scene.js` |
| Circuit editing | Placement, movement, rotation, properties, deletion, and camera controls are implemented | `web/src/app.js`, `web/src/ui.js` |
| Wiring | Interactive wires, five colours, routing and rendering are implemented | `web/src/wires.js` |
| Simulation | Uses the checked-in Phy-Engine WASM. Only entries in `catalog.js` `SUPPORTED` are considered simulatable; meter networks are expanded by the frontend | `web/src/engine.js`, `web/src/catalog.js`, `web/src/meters.js` |
| Saves | Imports and exports Unity-compatible `.plsave` documents | `web/src/state.js`, `tools/verify_plsave.mjs` |
| Standalone community | Uses the Physics Lab community API through the Vite `/community-api` proxy during development | `web/src/community.js`, `web/vite.config.js` |
| Portal embed | Separate `embed.html` entry with same-origin `postMessage` bridge | `web/embed.html`, `web/src/embed-bridge.js`, `docs/EMBED.md` |
| CI and preview deployment | CI builds and runs the engine/save/embed checks; a GitHub Pages workflow builds and deploys `main` | `.github/workflows/ci.yml`, `.github/workflows/pages.yml` |

The supported model set and engine binary can change independently. Check the current catalogue and engine contract before stating a fixed model count or compatibility level.

## Maintenance priorities

1. Keep `catalog.js`, meter expansion, engine adapters, and `ENGINE_API.md` aligned when changing supported ModelIDs or pin mappings.
2. Keep standalone and embedded save/load behavior compatible with Unity `.plsave` documents.
3. Preserve the asset pipeline's Unity transform, unit, material, and pin-position semantics when changing extraction code.
4. Keep the build, embed bridge tests, engine smoke check, and `.plsave` verification passing in CI.
5. Add further Unity circuit features only against a current specification or verified Unity source. Do not infer unsupported behavior from old logs in this repository.

## Historical milestones

Earlier milestones M1 through M8 and their session logs are retained only as project history in Git. Their dated completion percentages, test timings, model counts, deployment blockers, and TODO lists should not be used as current status. Use the current files and CI workflow as the source of truth.
