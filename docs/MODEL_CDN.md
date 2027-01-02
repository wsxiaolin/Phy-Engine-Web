# Model-only static hosting

GitHub Pages serves the application. An optional, separate static host (for example, a Cloudflare Pages Direct Upload project) can serve **only** model resources. Neither the build nor the packaging command deploys anything.

## Build and verify

Use a clean checkout with materialized Git LFS objects, Node 24.4+ and an existing absolute scratch directory in `RUNNER_TEMP` (provided by GitHub Actions). Run from the repository root:

```sh
set -eu
release=$(mktemp -d "${RUNNER_TEMP:?}/model-cdn.XXXXXXXX")
npm ci --prefix web
node --test tools/package-model-cdn.test.mjs
npm run build --prefix web -- --outDir "$release/dist"
node tools/verify_component_assets.mjs "$release/dist"
node tools/package-model-cdn.mjs "$release/dist" "$release/site"
```

Use fresh directories on every run. The input must be a Vite output root with `index.html`, not the tracked `web/dist`, `build/` or `dist/assets/`. The output must not exist, and its parent must exist. The package root is **`$release/site`**, not its `assets` subfolder.

The packager follows the catalog and GLB dependencies. It includes `assets/{catalog.json,chips.json,room.glb}`, component GLBs, corresponding `assets/thumbnails/*.webp`, referenced `assets/components/textures/<sha256>.{png,jpg}` and a root `_headers`. It checks for invalid GLB dependencies, texture digests, missing thumbnails, LFS pointers, symlinks and oversized files. No HTML, JS, CSS, WASM, diagnostics or Functions are included.

## Use an approved static host

After approval, upload only the model package to the dedicated asset host. Keep the directory layout intact. Verify `/assets/catalog.json`, a component GLB, its relative texture and its thumbnail with an `Origin` header. Expect `200`, correct MIME types and `Access-Control-Allow-Origin: *` for these public, credential-free assets. Missing files and `/index.html` should return 404, not an SPA fallback. Only content-addressed textures get one-year immutable caching; mutable GLBs, JSON and thumbnails must revalidate. For hosts without Pages `_headers` support, configure equivalent response headers there.

After verifying the host, set the GitHub repository **variable** `MODEL_BASE_URL` to its asset root, e.g. `https://models.example.org/assets/`, and rebuild the frontend. Local builds also accept `MODEL_BASE_URL` via the environment or Vite's `.env` files. This URL is public; do not put credentials in it. The frontend continues to serve its own scripts, WASM and API paths. Do not change Vite's global `base`.

Keep the frontend and model package on compatible revisions. An unset or blank variable uses same-origin assets, not automatic failover during a CDN outage. To revert, clear the variable and rebuild. To generate standalone GLBs without external texture references, set `PHY_KEEP_EMBEDDED_TEXTURES=1` for the build.

References: [Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/), [headers](https://developers.cloudflare.com/pages/configuration/headers/), [serving and caching](https://developers.cloudflare.com/pages/configuration/serving-pages/).
