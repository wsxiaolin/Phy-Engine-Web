# Electromagnetism Web MVP

The independent page is `web/electromagnet.html`. Run `npm run dev --prefix web`
and open `/electromagnet.html` on the Vite server. Both `predev` and `prebuild`
automatically sync the pinned runtime using Node built-ins (`fetch` and
`crypto`). No Bash, curl, Rust toolchain, or extra npm dependency is required.
An optional shell launcher, `bash tools/sync-electromagnetism-engine.sh`, invokes
the same implementation. Node 20+ is required; CI uses Node 24.

## Runtime boundary

The page uses `web/src/electromagnetism/engine.js`, which lazily imports the
wasm-bindgen browser ESM package from `web/public/wasm/electromagnetism/` only
when the user starts the experiment. It does not import the circuit engine
wrapper or initialize Emscripten. The existing circuit editor continues to use
`build/wasm/` and its C++ runtime. Vite's relative base supports deployment in a
subdirectory; both WASM directories are copied to `dist/wasm/`.

The JSON engine request is its own simulation API. It is **not** the circuit
editor's `.plsave` save envelope. This MVP has no cross-mode save or embed
contract; those can be added separately.

## Scene and units

The canvas is a two-dimensional slice in the engine's XZ plane at `Y = 0`.
Screen right is `+X`, screen up is `+Z`, and all displayed positions and requests
use metres. Positive `Y` points into the screen; negative `Y` points out of the
screen. The engine's default uniform magnetic field along `-Y` is drawn using
`⊙`; `+Y` is `⊗`. Electric/magnetic field and force components in `X/Z` are
drawn as arrows. Out-of-plane components remain visible in numeric readouts.
A purely normal field line projects to a point/symbol; curved 3D lines are
projected into XZ, not represented as trajectories confined to the slice.

The example contains positive and negative source charges, a test charge, one
bar magnet and one compass. The engine treats default `±1e-12 C` test charges
and compasses as response probes, not sources. All field samples, force/torque
samples, and field-line integrations come from Rust. JavaScript maps scene
coordinates, batches bounded requests and renders returned vectors and points.
Optional uniform E/B fields, Euler/Midpoint/RK4 integration, sampling resolution,
and visibility are adjustable. Sampling defaults to low, with 120 ms debounced
requests after edits rather than a continuous animation loop. A 0.01 m minimum
source distance softens near-source fields.

All six object tools support placement, selection, dragging and numeric XZ
position editing. Charges accept velocity in m/s for Lorentz-force queries.
Bar magnets accept axis angle, length and total moment (A·m²), use four engine
point-dipole segments, and show N/S poles. Compasses accept needle angle and
moment and show engine torque (N·m) numerically and as a signed arc for its Y
component. Angle 0° is +Z; 90° is +X. Bar-magnet force and intrinsic torque
readouts sum engine segment samples by `bodyId`; the torque sum does not include
lever-arm torque about a rigid body's centre. No rigid-body motion or compass
alignment is integrated automatically. There are at most 16 objects and four
bar magnets. Persistence and embed support are deferred.

## Keyboard access

Use Tab to reach the native placement-tool buttons and activate a tool with
Enter or Space. Activate **键盘操作画布** to move focus directly to the canvas,
or Tab to the canvas. With canvas focus, Enter or Space places the selected
object type at the yellow probe point. Shift + arrow keys move the probe by
0.025 m even when an object is selected. Arrow keys move the selected object;
when no object is selected they move the probe. Escape cancels a placement tool,
and Delete / Backspace removes the selected object. Tab leaves the canvas
normally. The accessible object selector and numeric editors remain available
for choosing an object and editing its position/parameters without pointing.

## Pinned wasm-bindgen artefacts

`tools/sync-electromagnetism-engine.mjs` downloads the five tracked `pkg/` files
from upstream commit
[`f6572a1f944a2a89349a7b65effe92db0df74e3d`](https://github.com/wsxiaolin/electromagnetism-engine-rust/commit/f6572a1f944a2a89349a7b65effe92db0df74e3d)
and verifies each SHA256 before installing changed files. Valid files are reused
without network access. Generated package files are ignored in this repository
and recreated before every dev/build, including the Editor CI and Pages build.
The upstream WASM SHA256 is
`e182b5466938cc616e8851f8f7e720853cad57e1647c79c83aafe0347f85a05b`.

The single Editor CI job runs `npm ci`, the Vite build (with sync), JavaScript
syntax checks and the Node API smoke test alongside existing circuit checks.
There is no browser job. Smoke covers the production wrapper, all three
integrators, SI coordinate mapping, uniform E/B, Lorentz force, test-charge
source exclusion, magnet field/segment forces, compass torque, and both WASM
paths in build output. Concurrency cancels superseded runs.
