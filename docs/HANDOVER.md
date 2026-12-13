# Repository handover notes

This file keeps the asset-extraction and Unity compatibility details that are useful when changing the parser. It is not a current progress report. For setup and normal development, use the root [README](../README.md); for the current web architecture, use [HANDOVER-WEB.md](HANDOVER-WEB.md).

## Local source checkouts

- `repo/`: local clone of `NetLogo-Mobile/Phy-Engine`, used by `tools/build_wasm.sh`.
- `unity/`: local clone of `NetLogo-Mobile/Physics-Lab` branch `2.0`, used by extraction tools.

Both directories are ignored local checkouts and must not be committed. Initialize Git LFS before cloning Physics-Lab and pull the LFS objects before extracting models. Never embed credentials in remote URLs or files.

## Asset extraction notes

- Unity prefab YAML associates mesh references with FBX model/file IDs. Prefer prefab GUID/fileID references over matching display names; display names in FBX nodes are not reliable identifiers.
- Unity FBX material references flow through prefab `m_Materials`, material assets, and texture assets. Preserve this chain when changing extraction.
- FBX nodes can contain local transforms and geometry transforms. Verify which transform conventions apply before baking them into GLB nodes; applying a transform twice can shift or scale a model.
- Unity YAML values written in scientific notation may be parsed by PyYAML as strings. Numeric readers should normalize them before arithmetic.
- UV mapping and index modes include `AllSame`, `ByVertice`, and `ByPolygonVertex`. Expanding polygon corners is necessary to preserve UV seams and hard edges.
- Some Unity meshes use serialized vertex streams in `.asset` files instead of a simple `m_Vertices` list. Use the `.asset` decoder in `tools/unity_mesh_asset.py` for these files.

## Coordinate and unit conventions

- The Unity source uses a left-handed coordinate system. The extracted GLB files already apply the project conversion to Three.js coordinates. Do not apply the Unity-to-Three.js conversion a second time in the frontend.
- FBX geometry is converted from centimetres to metres during extraction.
- The experiment model uses the element grid scale documented in [ENGINE_API.md](ENGINE_API.md). Saved `.plsave` coordinates and rendered Three.js world coordinates are different representations; use `web/src/state.js` and `web/src/components.js` as the current conversion points.
- Component pin positions are shared by the GLB model, catalogue, and wire system. Changes to extraction or catalogue pin positions require wiring verification as well as visual review.

## Where to change things

- Component geometry/catalogue: `tools/extract_components.py`, `tools/unity_yaml.py`, and `tools/fbx_binary.py`.
- Room geometry: `tools/extract_room.py`.
- Engine WASM: `tools/build_wasm.sh` and the external `repo/` checkout.
- Frontend asset loading and pin placement: `web/src/catalog.js` and `web/src/components.js`.

After changing extraction code, regenerate only the affected assets where possible, inspect the GLB/catalogue changes, and run the relevant checks listed in the root README. Do not use old session logs in Git history as proof that a current artifact has been verified.
