#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { loadElectromagnetismEngine } from "../web/src/electromagnetism/engine.js";
import { buildRequest, createObject, createViewport } from "../web/src/electromagnetism/scene.js";
import { canvasKeyAction } from "../web/src/electromagnetism/canvas-keyboard.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const packageDirectory = path.join(root, "web/public/wasm/electromagnetism");
const wasmPath = path.join(packageDirectory, "electromagnetism_engine_bg.wasm");
const moduleUrl = pathToFileURL(path.join(packageDirectory, "electromagnetism_engine.js"));
const wasmInput = await readFile(wasmPath);
const engine = await loadElectromagnetismEngine({ moduleUrl, wasmInput });
assert.match(engine.version, /^\d+\.\d+\.\d+/);

const response = engine.calculate({
  charges: [
    { id: 1, modelId: "Positive Charge", position: [0, 0, 0] },
    { id: 2, modelId: "Positive Test Charge", position: [0, 0, 1], velocity: [0, 0, 0] },
  ],
  uniformElectricField: {},
  uniformMagneticField: {},
  fieldQueries: [{ position: [0, 0, 1] }],
  fieldLines: [{
    field: "electric", start: [0.1, 0, 0.1], direction: 1,
    config: {
      integrator: "midpoint", segmentLengthM: 0.02, maxSegments: 8,
      bounds: { min: [-1, -0.1, -1], max: [1, 0.1, 1] },
    },
  }],
});
assert.equal(response.engineVersion, engine.version);
assert.equal(response.fieldQueries.length, 1);
const [field] = response.fieldQueries;
assert.ok(field.electricFieldVPerM[2] > 1000, "uniform E and positive source point +Z");
assert.ok(field.magneticFieldTesla[1] < -999, "uniform B default points along -Y");
assert.ok(response.fieldLines[0]?.points.length > 1, "engine returns an integrated E field line");
const testCharge = response.forces.find((force) => force.kind === "charge" && force.id === 2);
assert.ok(testCharge?.valid, "test charge receives a valid force sample");
assert.ok(testCharge.forceN[2] > 0, "positive test charge receives force along +Z");

// The default test charge must not contribute to a separate field query.
const sourceOnly = engine.calculate({ charges: [{ id: 1, modelId: "Positive Charge", position: [0, 0, 0] }],
  uniformElectricField: {}, uniformMagneticField: {}, fieldQueries: [{ position: [0, 0, 1] }] });
assert.deepEqual(sourceOnly.fieldQueries, response.fieldQueries);

// Exercise the same bounded request builder used by the canvas with all three integrators.
for (const integrator of ["euler", "midpoint", "rk4"]) {
  const charge = createObject(7, "positive-test", [0, 0, 0]);
  charge.velocity = [0, 0, 2];
  const built = buildRequest([charge], {
    quality: "low", integrator, electricEnabled: true, electricStrength: 100,
    electricAngle: 90, magneticEnabled: true, magneticStrength: 0.1,
    magneticDirection: 1, showLines: true, showElectric: true, showMagnetic: true,
  }, [0, 0, 0], charge.id);
  const result = engine.calculate(built.request);
  const sample = result.fieldQueries[built.probeIndex];
  assert.ok(Math.abs(sample.electricFieldVPerM[0] - 100) < 1e-9, "90° uniform E points +X");
  assert.equal(sample.magneticFieldTesla[1], -0.1, "uniform B is normal to XZ");
  const force = result.forces.find((entry) => entry.id === 7);
  assert.ok(Math.abs(force.forceN[0] - 1.002e-10) < 1e-20, "Lorentz force uses m/s, T and C");
  assert.ok(result.fieldLines.some((line) => line.field === "electric" && line.points.length > 2));
  assert.ok(result.fieldLines.some((line) => line.field === "magnetic" && line.points.at(-1)[1] < 0));
}
const magnet = createObject(21, "magnet", [0, 0, 0]);
const compass = createObject(22, "compass", [0, 0, 0.5]);
const magneticBuilt = buildRequest([magnet, compass], {
  quality: "low", integrator: "midpoint", showLines: true,
  showElectric: false, showMagnetic: true, magneticEnabled: false, electricEnabled: false,
}, [0, 0, 0.5], compass.id);
assert.equal(magneticBuilt.request.charges.length, 0);
assert.equal(magneticBuilt.request.barMagnets.length, 1);
assert.equal(magneticBuilt.request.compasses.length, 1);
const magneticResult = engine.calculate(magneticBuilt.request);
const magneticQuery = magneticResult.fieldQueries[magneticBuilt.probeIndex];
assert.ok(Math.hypot(...magneticQuery.magneticFieldTesla) > 0, "bar magnet contributes B without uniform B");
const compassSample = magneticResult.forces.find((sample) => sample.kind === "compass" && sample.bodyId === compass.id);
assert.ok(compassSample?.valid && Math.abs(compassSample.torqueNm[1]) > 0, "compass receives m × B torque from real magnet");
const magnetSamples = magneticResult.forces.filter((sample) => sample.kind === "magneticDipole" && sample.bodyId === magnet.id);
assert.equal(magnetSamples.length, 4, "magnet returns one sample per bounded segment");
assert.ok(magnetSamples.every((sample) => sample.valid));
assert.ok(magneticResult.fieldLines.some((line) => line.field === "magnetic" && line.points.length > 1));

const viewport = createViewport(640, 480);
const projected = viewport.toWorld(...viewport.toCanvas([0.5, 0, -0.25]));
assert.ok(Math.abs(projected[0] - 0.5) < 1e-12 && Math.abs(projected[2] + 0.25) < 1e-12,
  "canvas XZ mapping round trips in metres");

// Placement remains available with canvas focus, even while another object is selected.
for (const type of ["positive", "negative", "positive-test", "negative-test", "magnet", "compass"]) {
  const action = canvasKeyAction({ key: "Enter", activeTool: type, hasSelection: true });
  assert.deepEqual(action, { type: "place-object", objectType: type });
  const placed = createObject(50, action.objectType, [0.4, 0, -0.2]);
  assert.deepEqual(placed.position, [0.4, 0, -0.2], "keyboard placement uses SI probe position");
  assert.deepEqual(canvasKeyAction({ key: " ", activeTool: type }), action, "space also places objects");
}
assert.deepEqual(canvasKeyAction({ key: "ArrowRight", shiftKey: true, hasSelection: true }),
  { type: "move-probe", delta: [0.025, 0] }, "Shift moves probe without changing selected object");
assert.deepEqual(canvasKeyAction({ key: "ArrowUp", hasSelection: false }),
  { type: "move-probe", delta: [0, 0.025] }, "arrows reach probe when nothing is selected");
assert.deepEqual(canvasKeyAction({ key: "ArrowLeft", hasSelection: true }),
  { type: "move-object", delta: [-0.025, 0] }, "existing object keyboard movement is preserved");
assert.equal(canvasKeyAction({ key: "Enter", activeTool: "select" }), null);
for (const key of [" ", "Spacebar"]) {
  assert.equal(canvasKeyAction({ key, activeTool: "positive" }).type, "place-object");
  // A successful placement resets activeTool to select; held Space must stay handled.
  for (const repeat of [false, true]) {
    assert.deepEqual(canvasKeyAction({ key, repeat, activeTool: "select", hasSelection: true }),
      { type: "prevent-scroll" }, "post-placement Space must not scroll or place again");
    assert.deepEqual(canvasKeyAction({ key, repeat, hasSelection: false }),
      { type: "prevent-scroll" }, "Space without an active placement tool must not scroll");
  }
}
assert.equal(canvasKeyAction({ key: "Escape", activeTool: "magnet" }).type, "cancel-placement");
assert.equal(canvasKeyAction({ key: "Tab", hasSelection: true }), null, "canvas does not trap Tab");

for (const relative of [
  "web/dist/wasm/phy_engine.wasm",
  "web/dist/wasm/electromagnetism/electromagnetism_engine_bg.wasm",
]) {
  const bytes = await readFile(path.join(root, relative));
  assert.deepEqual([...bytes.subarray(0, 4)], [0, 97, 115, 109], `${relative} is a copied WebAssembly module`);
}
for (const relative of [
  "web/dist/wasm/electromagnetism/electromagnetism_engine.js",
  "web/dist/wasm/electromagnetism/electromagnetism_engine.d.ts",
  "web/dist/wasm/electromagnetism/package.json",
]) {
  await readFile(path.join(root, relative));
}
const page = await readFile(path.join(root, "web/dist/electromagnet.html"), "utf8");
const entryPath = page.match(/<script\b[^>]*src="([^"]+)"[^>]*>/)?.[1];
assert.ok(entryPath, "Vite emits the independent electromagnetism entry");
assert.ok(entryPath.startsWith("./"), "built entry uses relative paths for subdirectory hosts");
const entry = await readFile(new URL(entryPath, pathToFileURL(path.join(root, "web/dist/electromagnet.html"))), "utf8");
assert.ok(!entry.includes("phy_engine.js"), "electromagnetism entry does not load the circuit runtime");
const pageSource = await readFile(path.join(root, "web/electromagnet.html"), "utf8");
const appSource = await readFile(path.join(root, "web/src/electromagnet.js"), "utf8");
assert.match(pageSource, /id="focus-canvas"/, "page offers a keyboard-accessible canvas focus control");
assert.match(pageSource, /aria-describedby="canvas-help"/, "canvas announces its keyboard instructions");
assert.match(pageSource, /Shift \+ 方向键移动取样点/, "visible keyboard help documents probe movement");
assert.match(appSource, /import \{ canvasKeyAction \} from "\.\/electromagnetism\/canvas-keyboard\.js";/,
  "the page uses the shared keyboard action translator");
assert.match(appSource, /canvas\.addEventListener\("keydown"/, "focused canvas handles keyboard input");
assert.match(appSource, /function addObjectAt\(type, position(?:,|\))/, "placement goes through the bounded object creator");
assert.match(appSource, /createClientObject\(state\.nextId\+\+, type, position\)/,
  "object creation allocates a client object id through the shared creator");
assert.match(appSource, /const action = canvasKeyAction\([\s\S]*?action\.type === "place-object"[\s\S]*?addObjectAt\(action\.objectType, state\.probe\)/,
  "canvas keyboard placement translates an action then calls addObjectAt at the probe");
assert.match(appSource, /state\.objects\.length >= MAX_OBJECTS/,
  "placement retains the maximum object guard");
assert.match(appSource, /filter\(\(object\) => object\.type === "magnet"\)\.length >= MAX_MAGNETS/,
  "placement retains the maximum magnet guard");
console.log(`Electromagnetism API smoke passed (engine ${engine.version}; circuit and Rust WASM assets copied).`);
