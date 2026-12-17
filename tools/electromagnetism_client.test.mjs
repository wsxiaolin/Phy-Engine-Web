import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildClientRequest,
  createClientObject,
  forceOnBody,
  kineticEnergy,
  sourceMassDisplay,
  stepClient,
  UNITY_COMPASS,
} from "../web/src/electromagnetism/client-scene.js";
import { DEFAULT_SETTINGS } from "../web/src/electromagnetism/client-scene.js";

const quietSettings = { ...DEFAULT_SETTINGS, showLines: false };

test("normal and legacy fixture URLs start empty; plots only read runtime history", async () => {
  const source = await readFile(new URL("../web/src/electromagnet.js", import.meta.url), "utf8");
  assert.match(source, /objects: \[\]/, "the initial scene must contain no injected objects");
  assert.doesNotMatch(source, /URLSearchParams|fixture/,
    "query parameters, including the retired fixture parameter, must not seed or advance a scene");
  assert.doesNotMatch(source, /for\s*\([^)]*step[^)]*;[^)]*;[^)]*\)\s*advance\(/,
    "startup must not fast-forward a synthetic simulation");
  assert.match(source, /object\?\.history\.filter/,
    "the motion plot is sourced from measured runtime samples");
});

const stationaryForce = (object) => ({ kind: "charge", id: object.id, bodyId: object.id, position: object.position,
  forceN: [0, 0, 0], torqueNm: [0, 0, 0], valid: true });
function fakeEngine(field) {
  return { calculate(request) {
    return { fieldQueries: request.fieldQueries.map(() => ({
      position: [0, 0, 0], electricFieldVPerM: [...field.electricFieldVPerM], magneticFieldTesla: [...field.magneticFieldTesla],
    })), forces: request.charges.map((charge) => {
      const object = objectsUnderTest.find((candidate) => candidate.id === charge.bodyId);
      return stationaryForce(object);
    }) };
  } };
}
let objectsUnderTest = [];

test("Unity metadata mass prefixes remain separate from SI solver mass", () => {
  const electron = createClientObject(1, "negative-test", [0, 0, 0]);
  assert.equal(electron.massKg, 5e-6);
  assert.deepEqual(sourceMassDisplay(electron.massKg), { value: 5, unit: "µg", multiplier: 1e6, min: 1, max: 1e6 });
  assert.deepEqual(sourceMassDisplay(.1), { value: .1, unit: "g", multiplier: 1, min: 1e-6, max: 1 });
  assert.ok(Math.abs(kineticEnergy({ ...electron, velocity: [.0134, 0, 0] }) - 4.489e-10) < 1e-24);
});

test("test-charge force request uses the attached StaticCharge strength", () => {
  const negative = createClientObject(2, "negative-test", [0, 0, 0]);
  const positive = createClientObject(3, "positive-test", [0, 0, .1]);
  const built = buildClientRequest([negative, positive], quietSettings, [0, 0, 0], null, { fields: false });
  assert.deepEqual(built.request.charges.map((charge) => charge.chargeC), [-1e-12, 1e-12]);
  assert.ok(built.request.charges.every((charge) => charge.modelId.endsWith("Test Charge")));
});

test("Rust electric field advances a free test charge and records real energy samples", () => {
  const electron = createClientObject(4, "negative-test", [0, 0, 0]);
  objectsUnderTest = [electron];
  const engine = fakeEngine({ electricFieldVPerM: [1000, 0, 0], magneticFieldTesla: [0, 0, 0] });
  stepClient(objectsUnderTest, quietSettings, engine, .02, .02);
  assert.ok(Math.abs(electron.velocity[0] - (-4e-6)) < 1e-18);
  assert.ok(Math.abs(electron.position[0] - (-8e-8)) < 1e-18);
  assert.equal(electron.history.length, 1);
  assert.equal(electron.history[0].time, .02);
  assert.ok(Math.abs(electron.history[0].energy - kineticEnergy(electron)) < 1e-30);
});

test("magnetic force rotates velocity without changing its magnitude", () => {
  const body = createClientObject(5, "positive-test", [0, 0, 0]);
  body.chargeC = 1;
  body.massKg = .001;
  body.velocity = [3, 0, 0];
  objectsUnderTest = [body];
  const engine = fakeEngine({ electricFieldVPerM: [0, 0, 0], magneticFieldTesla: [0, -0.1, 0] });
  stepClient(objectsUnderTest, quietSettings, engine, .02, .02);
  assert.ok(Math.abs(Math.hypot(body.velocity[0], body.velocity[2]) - 3) < 1e-12);
  assert.ok(body.velocity[2] < 0);
});

test("Compass keeps the locked mass-1 root and drives the dynamic mass-.001 needle", () => {
  const compass = createClientObject(6, "compass", [0, 0, 0]);
  assert.equal(compass.massKg, UNITY_COMPASS.bodyMassKg);
  assert.equal(compass.locked, UNITY_COMPASS.rootLocked);
  assert.equal(compass.needleMassKg, UNITY_COMPASS.needleMassKg);
  assert.equal(compass.needleAngularDrag, UNITY_COMPASS.needleAngularDrag);
  assert.equal(compass.needleTorqueImpulseScale, UNITY_COMPASS.torqueImpulseScale);
  objectsUnderTest = [compass];
  const torque = 2e-7;
  const engine = { calculate(request) {
    return { fieldQueries: request.fieldQueries.map(() => ({ position: [0, 0, 0], electricFieldVPerM: [0, 0, 0], magneticFieldTesla: [0, 0, 0] })), forces: [
      { kind: "compass", id: compass.id, bodyId: compass.id, position: [...compass.position], forceN: [0, 0, 0], torqueNm: [0, torque, 0], valid: true },
    ] };
  } };
  const dt = .02;
  stepClient(objectsUnderTest, quietSettings, engine, dt, dt);
  const inertia = UNITY_COMPASS.needleMassKg * UNITY_COMPASS.needleLengthM ** 2 / 12;
  const expected = torque * UNITY_COMPASS.torqueImpulseScale * dt / inertia * Math.exp(-UNITY_COMPASS.needleAngularDrag * dt);
  assert.ok(Math.abs(compass.angularVelocity - expected) / expected < 1e-12);
  assert.ok(Math.abs(compass.angleDegrees - expected * dt * 180 / Math.PI) < 1e-12);
});

test("force samples for segmented magnets aggregate at the body centre", () => {
  const result = { forces: [
    { bodyId: 8, position: [0, 0, .5], forceN: [2, 0, 0], torqueNm: [0, 1, 0], valid: true },
    { bodyId: 8, position: [0, 0, -.5], forceN: [3, 0, 0], torqueNm: [0, -1, 0], valid: true },
  ] };
  assert.deepEqual(forceOnBody(result, 8), { valid: true, forceN: [5, 0, 0], torqueNm: [0, -.5, 0] });
  assert.equal(forceOnBody(result, 9), null);
});
