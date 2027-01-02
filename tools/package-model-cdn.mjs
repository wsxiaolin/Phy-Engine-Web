#!/usr/bin/env node
// Package an isolated Vite build, never the repository's tracked web/dist snapshot.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const headers = `/assets/*
  Access-Control-Allow-Origin: *
  Cross-Origin-Resource-Policy: cross-origin

/assets/*.glb
  Content-Type: model/gltf-binary
  Cache-Control: public, max-age=0, must-revalidate

/assets/*.json
  Cache-Control: public, max-age=0, must-revalidate

/assets/thumbnails/*
  Cache-Control: public, max-age=0, must-revalidate

/assets/components/textures/*
  Cache-Control: public, max-age=31536000, immutable
`;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function parseJSON(bytes, file) {
  try { return JSON.parse(bytes.toString("utf8")); }
  catch (error) { throw new Error(`${file}: invalid JSON: ${error.message}`); }
}

// The extractor emits one embedded BIN chunk. Only the component optimizer may
// introduce external files, always relative to the component GLB, not the site.
function modelDependencies(bytes, file, textures) {
  const invalid = `${file}: invalid GLB`;
  check(bytes.length >= 28 && bytes.toString("latin1", 0, 4) === "glTF" &&
    bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length &&
    bytes.toString("latin1", 16, 20) === "JSON", invalid);
  const end = 20 + bytes.readUInt32LE(12);
  check(end % 4 === 0 && end + 8 <= bytes.length &&
    bytes.toString("latin1", end + 4, end + 8) === "BIN\0" &&
    end + 8 + bytes.readUInt32LE(end) === bytes.length, invalid);
  const doc = parseJSON(bytes.subarray(20, end), file);
  check(doc?.asset?.version === "2.0" && doc.buffers?.length === 1 &&
    doc.buffers[0].uri == null && doc.buffers[0].byteLength === bytes.readUInt32LE(end),
    `${file}: expected one embedded GLB buffer`);
  for (const image of doc.images ?? []) {
    if (image.uri == null) {
      const view = doc.bufferViews?.[image.bufferView];
      check(view?.buffer === 0 && view.byteLength > 0 && (view.byteOffset ?? 0) >= 0 &&
        (view.byteOffset ?? 0) + view.byteLength <= doc.buffers[0].byteLength,
        `${file}: missing or invalid embedded picture`);
      continue;
    }
    const uri = image.uri;
    check(file.startsWith("components/") && typeof uri === "string" && image.bufferView == null &&
      /^textures\/[a-f0-9]{64}\.(png|jpg)$/.test(uri), `${file}: unexpected texture URI: ${uri}`);
    textures.add(`components/${uri}`);
  }
}

export function packageModelCDN(dist, output) {
  check(dist && output, "Usage: node tools/package-model-cdn.mjs <vite-dist> <new-output>");
  const input = fs.realpathSync(dist);
  const requested = path.resolve(output);
  const target = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
  const tracked = path.resolve(import.meta.dirname, "../web/dist");
  const inside = (file, dir) => file === dir || file.startsWith(dir + path.sep);
  check(!inside(input, tracked) && !inside(target, tracked), "Do not use the tracked web/dist; build into a fresh directory");
  check(!inside(target, input), "Output must be separate from the Vite build");
  check(!fs.lstatSync(target, { throwIfNoEntry: false }), `Output already exists: ${target}`);
  check(fs.lstatSync(path.join(input, "index.html"), { throwIfNoEntry: false })?.isFile(),
    "Expected a Vite output root with index.html, not build/ or an assets/ subdirectory");

  // Walk the dependency graph, not the directory: Vite also emits executable JS,
  // CSS, maps and unrelated metadata under assets/. Only keep the paths we use.
  const files = new Map();
  const textures = new Set();
  function read(name) {
    const file = path.join(input, "assets", name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    check(stat?.isFile() && fs.realpathSync(file) === file, `${name}: missing file or symlink`);
    check(stat.size > 0 && stat.size <= 25 * 1024 * 1024, `${name}: empty or exceeds 25 MiB`);
    const bytes = fs.readFileSync(file);
    check(!bytes.toString("utf8", 0, 64).startsWith("version https://git-lfs.github.com/spec/v1"),
      `${name}: Git LFS pointer, materialize the assets before building`);
    files.set(name, file);
    check(files.size <= 20_000, "Too many assets for Pages Direct Upload");
    return bytes;
  }

  const catalog = parseJSON(read("catalog.json"), "catalog.json");
  const chips = parseJSON(read("chips.json"), "chips.json");
  check(Array.isArray(catalog) && catalog.length, "catalog.json: expected a nonempty array");
  check(chips && typeof chips === "object" && !Array.isArray(chips), "chips.json: expected an object");
  modelDependencies(read("room.glb"), "room.glb", textures);
  for (const entry of catalog) {
    const glb = entry?.glb;
    check(typeof glb === "string" && /^[\w-]+\.glb$/.test(glb), `catalog.json: unexpected GLB name: ${glb}`);
    const file = `components/${glb}`;
    const bytes = read(file);
    modelDependencies(bytes, file, textures);
    check(entry.glbBytes == null || entry.glbBytes === bytes.length, `${file}: catalog glbBytes mismatch`);
    const thumbnail = `thumbnails/${glb.slice(0, -4)}.webp`;
    const image = read(thumbnail);
    check(image.length >= 20 && image.toString("latin1", 0, 4) === "RIFF" &&
      image.readUInt32LE(4) + 8 === image.length && image.toString("latin1", 8, 15) === "WEBPVP8",
      `${thumbnail}: invalid WebP`);
  }
  for (const file of textures) {
    const bytes = read(file);
    const hash = createHash("sha256").update(bytes).digest("hex");
    check(path.parse(file).name === hash, `${file}: texture SHA-256 mismatch`);
    check(file.endsWith(".png") ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      : bytes.subarray(0, 3).toString("hex") === "ffd8ff", `${file}: invalid texture format`);
  }

  // No output for validation failures. Never clean or merge an existing directory.
  fs.mkdirSync(target);
  for (const [name, file] of files) {
    const dest = path.join(target, "assets", name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(path.join(target, "_headers"), headers, { flag: "wx" });
  return { assets: files.size, textures: textures.size, output: target };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    check(args.length === 2, "Usage: node tools/package-model-cdn.mjs <vite-dist> <new-output>");
    console.log(JSON.stringify(packageModelCDN(...args)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
