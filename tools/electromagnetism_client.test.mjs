import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildClientRequest,
  bodyVectorIndicators,
  compassScreenDirection,
  createClientObject,
  displayDegrees,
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

test("displayed angles stay in [0, 360) after one-decimal rounding", () => {
  assert.equal(displayDegrees(0), "0.0");
  assert.equal(displayDegrees(359.94), "359.9");
  assert.equal(displayDegrees(359.96), "0.0");
  assert.equal(displayDegrees(-0.04), "0.0");
  assert.equal(displayDegrees(720.04), "0.0");
});

test("compass canvas needle and Rust dipole share the +Z-based angle convention", () => {
  const expected = new Map([
    [0, { world: [0, 0, 1], screen: [0, -1] }],
    [90, { world: [1, 0, 0], screen: [1, 0] }],
    [-90, { world: [-1, 0, 0], screen: [-1, 0] }],
    [180, { world: [0, 0, -1], screen: [0, 1] }],
  ]);
  const compass = createClientObject(8, "compass", [0, 0, 0]);
  for (const [angle, directions] of expected) {
    compass.angleDegrees = angle;
    const request = buildClientRequest([compass], quietSettings, [0, 0, 0], compass.id, { fields: false }).request;
    const [worldDirection] = request.compasses.map(({ direction }) => direction);
    const screenDirection = compassScreenDirection(angle);
    worldDirection.forEach((component, index) => assert.ok(Math.abs(component - directions.world[index]) < 1e-12));
    screenDirection.forEach((component, index) => assert.ok(Math.abs(component - directions.screen[index]) < 1e-12));
    assert.ok(Math.abs(screenDirection[0] - worldDirection[0]) < 1e-12);
    assert.ok(Math.abs(screenDirection[1] + worldDirection[2]) < 1e-12);
  }

  const magnet = createClientObject(9, "magnet", [0, 0, 0]);
  magnet.angleDegrees = 90;
  const magnetRequest = buildClientRequest([magnet], quietSettings, [0, 0, 0], magnet.id, { fields: false }).request;
  assert.ok(Math.abs(magnetRequest.barMagnets[0].axis[0] - 1) < 1e-12);
  assert.ok(Math.abs(magnetRequest.barMagnets[0].axis[2]) < 1e-12);
});

test("force indicators remain distinct from velocity, including zero speed", () => {
  const stationary = createClientObject(10, "negative-test", [0, 0, 0]);
  const electricForce = { valid: true, forceN: [3, 0, 4], torqueNm: [0, 0, 0] };
  const stillIndicators = bodyVectorIndicators(stationary, electricForce);
  assert.equal(stillIndicators.velocity, null, "zero speed does not hide the real force direction");
  assert.deepEqual(stillIndicators.force, [.6, -.8]);

  const moving = createClientObject(11, "negative-test", [0, 0, 0]);
  moving.velocity = [2, 0, 0];
  const crossedForce = { valid: true, forceN: [0, 0, 5], torqueNm: [0, 0, 0] };
  const movingIndicators = bodyVectorIndicators(moving, crossedForce);
  assert.deepEqual(movingIndicators.velocity, [1, 0]);
  assert.deepEqual(movingIndicators.force, [0, -1]);
  assert.equal(movingIndicators.velocity[0] * movingIndicators.force[0]
    + movingIndicators.velocity[1] * movingIndicators.force[1], 0,
  "force and velocity arrows can point along different physical vectors");
});

test("magnet and compass torque indicators retain torque sign", () => {
  for (const [index, type, sign] of [[0, "magnet", 1], [1, "compass", -1]]) {
    const body = createClientObject(12 + index, type, [0, 0, 0]);
    const result = { forces: [{ bodyId: body.id, position: [...body.position],
      forceN: [0, 0, 0], torqueNm: [0, sign * 1e-8, 0], valid: true }] };
    const total = forceOnBody(result, body.id, body.position);
    assert.equal(bodyVectorIndicators(body, total).torque, sign);
  }
});
test("locked bodies keep their physical position while the simulation advances", () => {
  const body = createClientObject(7, "negative-test", [.3, 0, -.2]);
  body.velocity = [.0134, 0, -.004];
  body.locked = true;
  objectsUnderTest = [body];
  const engine = fakeEngine({ electricFieldVPerM: [1000, 0, 0], magneticFieldTesla: [0, 0, 0] });
  stepClient(objectsUnderTest, quietSettings, engine, .02, .02);
  assert.deepEqual(body.position, [.3, 0, -.2]);
  assert.deepEqual(body.velocity, [.0134, 0, -.004]);
  assert.equal(body.history.length, 0);
  assert.equal(body.trail.length, 0);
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
