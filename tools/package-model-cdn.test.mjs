import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { packageModelCDN } from "./package-model-cdn.mjs";

const script = path.join(import.meta.dirname, "package-model-cdn.mjs");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const uri = `textures/${createHash("sha256").update(png).digest("hex")}.png`;

function glb(fields = {}) {
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4 }], ...fields }));
  const length = Math.ceil(json.length / 4) * 4;
  const bytes = Buffer.alloc(20 + length + 8 + 4, 32);
  bytes.write("glTF");
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(length, 12);
  bytes.write("JSON", 16);
  json.copy(bytes, 20);
  bytes.writeUInt32LE(4, 20 + length);
  bytes.write("BIN\0", 24 + length);
  return bytes;
}

function fixture(t, omit = "") {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "model-cdn-"));
  t.after(() => temp.remove());
  const input = path.join(temp.path, "dist");
  const output = path.join(temp.path, "cdn");
  const asset = name => path.join(input, "assets", name);
  function write(name, bytes) {
    if (name === omit) return;
    fs.mkdirSync(path.dirname(asset(name)), { recursive: true });
    fs.writeFileSync(asset(name), bytes);
  }
  const component = glb({ images: [{ uri }] });
  write("catalog.json", JSON.stringify([{ glb: "A-1.glb", glbBytes: component.length }, { glb: "B.glb" }]));
  write("chips.json", "{}");
  write("room.glb", glb());
  write("components/A-1.glb", component);
  write("components/B.glb", component);
  write(`components/${uri}`, png);
  write("thumbnails/A-1.webp", webp);
  write("thumbnails/B.webp", webp);
  fs.writeFileSync(path.join(input, "index.html"), "not for the CDN");
  return { input, output, asset, write, pack: () => packageModelCDN(input, output) };
}

test("CLI publishes only catalog dependencies, deduplicates textures and splits cache rules", t => {
  const { input, output, asset, write } = fixture(t);
  for (const extra of ["app.js", "engine.wasm", "catalog.meta.json", "scene_lights.json", "_headers",
    "components/unused.glb", "components/textures/private.jpg", "thumbnails/unused.webp", "thumbnails/app.js"]) {
    write(extra, "not for the CDN");
  }
  const result = spawnSync(process.execPath, [script, input, output], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).assets, 8);
  const names = ["catalog.json", "chips.json", "room.glb", "components/A-1.glb", "components/B.glb",
    `components/${uri}`, "thumbnails/A-1.webp", "thumbnails/B.webp"];
  const files = fs.readdirSync(output, { recursive: true }).filter(f => fs.statSync(path.join(output, f)).isFile());
  assert.deepEqual(files.sort(), ["_headers", ...names.map(name => path.join("assets", name))].sort());
  for (const name of names) {
    assert.deepEqual(fs.readFileSync(path.join(output, "assets", name)), fs.readFileSync(asset(name)));
  }
  const headers = fs.readFileSync(path.join(output, "_headers"), "utf8");
  assert.match(headers, /Access-Control-Allow-Origin: \*/);
  assert.match(headers, /Content-Type: model\/gltf-binary/);
  assert.deepEqual(headers.trim().split("\n\n").filter(rule => rule.includes("immutable")),
    ["/assets/components/textures/*\n  Cache-Control: public, max-age=31536000, immutable"]);
  assert.equal(headers.match(/must-revalidate/g).length, 3);
});

test("refuses unmaterialized, malformed, oversized or unsafe dependencies before creating output", t => {
  for (const [name, content, expected] of [
    ["room.glb", "version https://git-lfs.github.com/spec/v1\noid sha256:123", /Git LFS pointer/],
    ["components/B.glb", "glTF", /invalid GLB/],
    ["components/B.glb", glb({ images: [{ uri: "../private.png" }] }), /unexpected texture URI/],
    ["components/B.glb", glb({ buffers: [{ uri: "mesh.bin", byteLength: 4 }] }), /embedded GLB buffer/],
    ["components/B.glb", glb({ images: [{ bufferView: 4 }] }), /embedded picture/],
    ["components/A-1.glb", glb(), /glbBytes mismatch/],
    [`components/${uri}`, "corrupt", /SHA-256 mismatch/],
    ["catalog.json", '[{"glb":"../room.glb"}]', /unexpected GLB name/],
    ["chips.json", "{", /invalid JSON/],
    ["thumbnails/B.webp", "wrong", /invalid WebP/],
  ]) {
    const { pack, write, output } = fixture(t);
    write(name, content);
    assert.throws(pack, expected, name);
    assert.equal(fs.existsSync(output), false);
  }
  const { pack, asset } = fixture(t);
  fs.truncateSync(asset("room.glb"), 25 * 1024 * 1024 + 1);
  assert.throws(pack, /25 MiB/);
});

test("missing files, symlinks and symlinked parents cannot reach the publish tree", t => {
  for (const name of ["room.glb", "components/B.glb", `components/${uri}`, "thumbnails/A-1.webp", "chips.json"]) {
    const { pack, output } = fixture(t, name);
    assert.throws(pack, /missing file or symlink/);
    assert.equal(fs.existsSync(output), false);
  }
  const linked = fixture(t, "thumbnails/B.webp");
  fs.symlinkSync(linked.asset("thumbnails/A-1.webp"), linked.asset("thumbnails/B.webp"));
  assert.throws(linked.pack, /symlink/);
  const nested = fixture(t, `components/${uri}`);
  nested.write(uri, png);
  fs.symlinkSync(nested.asset("textures"), nested.asset("components/textures"), "dir");
  assert.throws(nested.pack, /symlink/);
});

test("requires explicit, separate build and publish roots; never merges into a directory", t => {
  const { input, output, pack } = fixture(t);
  assert.throws(() => packageModelCDN(), /Usage/);
  assert.throws(() => packageModelCDN(path.join(input, "assets"), output), /Vite output root/);
  assert.throws(() => packageModelCDN(input, path.join(input, "cdn")), /separate/);
  const alias = path.join(path.dirname(output), "alias");
  fs.symlinkSync(input, alias, "dir");
  assert.throws(() => packageModelCDN(input, path.join(alias, "cdn")), /separate/);
  fs.mkdirSync(output);
  assert.throws(pack, /already exists/);
  assert.deepEqual(fs.readdirSync(output), []);
});
