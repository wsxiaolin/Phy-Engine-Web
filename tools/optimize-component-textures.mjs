// Transform only the production copies of our extractor's plain, single-buffer GLBs.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const align = n => Math.ceil(n / 4) * 4;
const minBytes = 8192; // An extra request isn't worthwhile for tiny textures.

function readModel(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 28 || bytes.toString("ascii", 0, 4) !== "glTF" ||
      bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length ||
      bytes.toString("ascii", 16, 20) !== "JSON") return null;
  const end = 20 + bytes.readUInt32LE(12);
  if (end % 4 || end + 8 > bytes.length || bytes.toString("ascii", end + 4, end + 8) !== "BIN\0" ||
      end + 8 + bytes.readUInt32LE(end) !== bytes.length) return null;
  const doc = JSON.parse(bytes.toString("utf8", 20, end));
  const bin = bytes.subarray(end + 8);
  const { buffers, bufferViews: views, images, accessors } = doc;
  // Extensions and sparse accessors can reference views outside the two lists we remap.
  if (doc.asset?.generator !== "plw-extract" || doc.asset.version !== "2.0" ||
      doc.extensionsUsed?.length || doc.extensionsRequired?.length || !images?.length ||
      buffers?.length !== 1 || buffers[0].uri != null || buffers[0].byteLength !== bin.length ||
      !views?.length || !accessors?.length) return null;
  let offset = 0;
  for (const view of views) {
    if (view.buffer !== 0 || view.byteOffset !== offset || !Number.isInteger(view.byteLength) || view.byteLength <= 0) return null;
    offset += align(view.byteLength);
  }
  if (offset !== bin.length) return null;
  const imageViews = new Set(images.map(image => image.bufferView));
  if (imageViews.size !== images.length || images.some(i => i.uri != null || !views[i.bufferView]) ||
      accessors.some(a => a.sparse || !views[a.bufferView] || imageViews.has(a.bufferView))) return null;
  return { doc, bin };
}

function imageBytes({ doc, bin }, image) {
  const { byteOffset, byteLength } = doc.bufferViews[image.bufferView];
  return bin.subarray(byteOffset, byteOffset + byteLength);
}

function imageURI(model, image) {
  const bytes = imageBytes(model, image);
  const ext = image.mimeType === "image/png" ? "png" : image.mimeType === "image/jpeg" ? "jpg" : null;
  if (!ext || bytes.length < minBytes) return null;
  return `textures/${createHash("sha256").update(bytes).digest("hex")}.${ext}`;
}

function repack({ doc, bin }, removed) {
  // Retain view order and all aligned geometry/image bytes, including existing padding.
  const remap = new Map();
  const chunks = [];
  let length = 0;
  doc.bufferViews = doc.bufferViews.filter((view, index) => {
    if (removed.has(index)) return false;
    remap.set(index, chunks.length);
    const size = align(view.byteLength);
    chunks.push(bin.subarray(view.byteOffset, view.byteOffset + size));
    view.byteOffset = length;
    length += size;
    return true;
  });
  for (const ref of [...doc.accessors, ...doc.images]) {
    if (ref.bufferView != null) ref.bufferView = remap.get(ref.bufferView);
  }
  doc.buffers[0].byteLength = length;
  const json = Buffer.from(JSON.stringify(doc));
  const jsonSize = align(json.length);
  const header = Buffer.alloc(20 + jsonSize + 8, 0x20);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(header.length + length, 8);
  header.writeUInt32LE(jsonSize, 12);
  header.write("JSON", 16);
  json.copy(header, 20);
  header.writeUInt32LE(length, 20 + jsonSize);
  header.write("BIN\0", 24 + jsonSize);
  return Buffer.concat([header, ...chunks]);
}

export function optimizeComponentTextures(assets) {
  const dir = path.join(assets, "components");
  const seen = new Set(), shared = new Set();
  const files = [];
  // Two passes keep only one model's binary in memory at a time.
  for (const name of fs.readdirSync(dir).filter(name => name.endsWith(".glb"))) {
    const model = readModel(path.join(dir, name));
    if (!model) continue; // Unknown layout: leave the original GLB untouched.
    const uris = model.doc.images.map(image => imageURI(model, image));
    for (const uri of new Set(uris.filter(Boolean))) {
      if (seen.has(uri)) shared.add(uri);
      seen.add(uri);
    }
    files.push({ name, uris });
  }
  if (!shared.size) return;
  fs.mkdirSync(path.join(dir, "textures"), { recursive: true });
  const written = new Set(), sizes = new Map();
  for (const { name, uris } of files) {
    if (!uris.some(uri => shared.has(uri))) continue;
    const file = path.join(dir, name);
    const model = readModel(file);
    const removed = new Set();
    for (const [index, image] of model.doc.images.entries()) {
      const uri = uris[index];
      if (!shared.has(uri)) continue;
      if (!written.has(uri)) {
        fs.writeFileSync(path.join(dir, uri), imageBytes(model, image));
        written.add(uri);
      }
      removed.add(image.bufferView);
      delete image.bufferView;
      image.uri = uri;
    }
    const bytes = repack(model, removed);
    fs.writeFileSync(file, bytes);
    sizes.set(name, bytes.length);
  }
  const catalogFile = path.join(assets, "catalog.json");
  const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
  for (const entry of catalog) {
    if (sizes.has(entry.glb)) entry.glbBytes = sizes.get(entry.glb);
  }
  fs.writeFileSync(catalogFile, JSON.stringify(catalog));
  console.log(`Shared ${written.size} textures across ${sizes.size} component GLBs`);
}
