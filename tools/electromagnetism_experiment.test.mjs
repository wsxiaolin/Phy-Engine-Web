import test from "node:test";
import assert from "node:assert/strict";
import { createClientObject, DEFAULT_SETTINGS } from "../web/src/electromagnetism/client-scene.js";
import { MAX_EXPERIMENT_BYTES, readExperiment, saveExperiment } from "../web/src/electromagnetism/experiment-file.js";

const write = (bodies, settings = DEFAULT_SETTINGS) => saveExperiment(bodies, settings, .25);

test("round-trips planar bodies, simulation rate and both uniform fields", () => {
  const charge = createClientObject(5, "positive", [.4, 0, -.2]);
  Object.assign(charge, { locked: false, velocity: [.2, 0, -.3], trail: [{ time: 1 }], history: [{ time: 1 }], chargeC: 2e-7 });
  const magnet = createClientObject(42, "magnet", [-.1, 0, .6]);
  Object.assign(magnet, { angleDegrees: 450, angularVelocity: .4, lengthM: .56 });
  const compass = createClientObject(64, "compass", [0, 0, 0]);
  const settings = { ...DEFAULT_SETTINGS, electricEnabled: true, magneticEnabled: true, magneticDirection: -1, showLines: false };
  const restored = readExperiment(write([charge, magnet, compass], settings));
  assert.deepEqual(restored.settings, settings);
  assert.equal(restored.rate, .25);
  assert.deepEqual(restored.objects.map(({ id }) => id), [1, 2, 3]);
  assert.deepEqual(restored.objects[0].position, charge.position);
  assert.deepEqual(restored.objects[0].velocity, charge.velocity);
  assert.equal(restored.objects[0].chargeC, charge.chargeC);
  assert.equal(restored.objects[0].locked, false);
  assert.deepEqual(restored.objects[0].trail, []);
  assert.deepEqual(restored.objects[0].history, []);
  assert.equal(restored.objects[1].angleDegrees, 90);
  assert.equal(restored.objects[1].lengthM, .56);
  assert.equal(restored.objects[2].needleMassKg, compass.needleMassKg);
});

test("rejects unrelated, oversized, or malformed files and invalid simulation inputs", () => {
  assert.throws(() => readExperiment('{"Type":4,"Elements":[]}'), /不是/);
  assert.throws(() => readExperiment(" ".repeat(MAX_EXPERIMENT_BYTES + 1)), /大小/);
  const body = createClientObject(1, "magnet", [0, 0, 0]);
  const saved = write([body]);
  for (const mutate of [
    (file) => { file.settings.magneticDirection = 0; },
    (file) => { file.rate = 2; },
    (file) => { file.objects[0].type = "__proto__"; },
    (file) => { file.objects[0].massKg = null; },
    (file) => { file.objects[0].position = [0, 4, 0]; },
    (file) => { file.objects = Array(5).fill(file.objects[0]); },
  ]) {
    const file = JSON.parse(saved);
    mutate(file);
    assert.throws(() => readExperiment(JSON.stringify(file)));
  }
});
