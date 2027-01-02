// Usage: node tools/verify_component_assets.mjs [Vite outDir]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelAssetURL, thumbnailName } from "../web/src/model-assets.js";

const src = fileURLToPath(new URL("../build/assets/", import.meta.url));
const dist = path.resolve(process.argv[2] || fileURLToPath(new URL("../web/dist/", import.meta.url)), "assets");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
// JSON.stringify serializes the extractor's -0.0 matrix entries as 0.
const parse = text => JSON.parse(text, (_, value) => Object.is(value, -0) ? 0 : value);
const shared = new Map();
let imageCount = 0, originalBytes = 0, modelBytes = 0, thumbnailBytes = 0;

// Resolve each view to its actual bytes, independent of ordering or location.
// Comparing the resulting documents checks geometry, images and all scene metadata.
function unpack(bytes, source) {
  assert.equal(bytes.toString("ascii", 0, 4), "glTF");
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  assert.equal(bytes.toString("ascii", 16, 20), "JSON");
  const end = 20 + bytes.readUInt32LE(12);
  assert.equal(end % 4, 0);
  const doc = parse(bytes.toString("utf8", 20, end));
  assert.equal(bytes.toString("ascii", end + 4, end + 8), "BIN\0");
  const bin = bytes.subarray(end + 8);
  assert.equal(bin.length, bytes.readUInt32LE(end));
  assert.equal(bin.length % 4, 0);
  assert.equal(doc.buffers[0].byteLength, bin.length);
  const views = doc.bufferViews.map(({ byteOffset = 0, byteLength, ...view }) => {
    assert.equal(byteOffset % 4, 0);
    assert.ok(byteOffset + byteLength <= bin.length);
    return { ...view, byteLength, hash: hash(bin.subarray(byteOffset, byteOffset + byteLength)) };
  });
  for (const accessor of doc.accessors) {
    assert.ok(views[accessor.bufferView]);
    accessor.bufferView = views[accessor.bufferView];
  }
  for (const image of doc.images) {
    if (source) imageCount++;
    if (image.uri == null) {
      image.hash = views[image.bufferView].hash;
      delete image.bufferView;
    } else {
      assert.ok(!source && image.bufferView == null);
      assert.match(image.uri, /^textures\/[0-9a-f]{64}\.(png|jpg)$/);
      const external = fs.readFileSync(path.join(dist, "components", image.uri));
      image.hash = hash(external);
      assert.equal(image.uri, `textures/${image.hash}.${image.mimeType === "image/png" ? "png" : "jpg"}`);
      shared.set(image.uri, external.length);
      delete image.uri;
    }
  }
  delete doc.bufferViews;
  delete doc.buffers[0].byteLength;
  return doc;
}

assert.equal(modelAssetURL("room.glb", "", "./"), "./assets/room.glb");
assert.equal(modelAssetURL("room.glb", "https://cdn.example/models/v1/"), "https://cdn.example/models/v1/room.glb");
assert.equal(thumbnailName("../bad.glb"), null);
assert.equal(thumbnailName(null), null);
const catalog = parse(fs.readFileSync(path.join(src, "catalog.json"), "utf8"));
for (const entry of catalog) {
  const name = thumbnailName(entry.glb);
  assert.ok(name, `Missing thumbnail name for ${entry.glb}`);
  const preview = fs.readFileSync(path.join(dist, "thumbnails", name));
  assert.equal(preview.toString("ascii", 0, 4), "RIFF");
  assert.equal(preview.toString("ascii", 8, 12), "WEBP");
  assert.equal(preview.readUInt32LE(4) + 8, preview.length);
  assert.ok(preview.equals(fs.readFileSync(path.join(src, "thumbnails", name))), name);
  thumbnailBytes += preview.length;
  const input = fs.readFileSync(path.join(src, "components", entry.glb));
  const output = fs.readFileSync(path.join(dist, "components", entry.glb));
  assert.deepEqual(unpack(output, false), unpack(input, true), entry.glb);
  originalBytes += input.length;
  modelBytes += output.length;
  entry.glbBytes = output.length;
}
assert.deepEqual(parse(fs.readFileSync(path.join(dist, "catalog.json"), "utf8")), catalog);
for (const name of ["chips.json", "room.glb"]) {
  assert.ok(fs.readFileSync(path.join(src, name)).equals(fs.readFileSync(path.join(dist, name))), name);
}
const textureBytes = [...shared.values()].reduce((a, b) => a + b, 0);
console.log(`Verified ${catalog.length} GLBs and thumbnails, ${imageCount} images, ${shared.size} shared textures`,
  { originalBytes, modelBytes, textureBytes, thumbnailBytes, savedBytes: originalBytes - modelBytes - textureBytes });
