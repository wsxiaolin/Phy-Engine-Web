import { MODELS, WORLD, buildRequest, createObject, directionVector } from "./scene.js";

export const CLIENT_LABELS = { ...Object.fromEntries(Object.entries(MODELS).map(([key, value]) => [key, value.label.replace("试探", "试验")])), "uniform-electric": "匀强电场", "uniform-magnetic": "匀强磁场" };
export const DEFAULT_SETTINGS = Object.freeze({ quality: "medium", integrator: "midpoint", electricEnabled: false, electricStrength: 1000, electricAngle: 0, magneticEnabled: false, magneticStrength: 1000, magneticDirection: 1, showElectric: true, showMagnetic: true, showLines: true, showForces: true });

/** Values read from Compass.prefab and Compass.cs in the Unity source project. */
export const UNITY_COMPASS = Object.freeze({
  bodyMassKg: 1,
  rootLocked: true,
  needleMassKg: 0.001,
  needleAngularDrag: 1,
  torqueImpulseScale: 10000,
  // The prefab's needle is a short rigid mesh. This is the browser's planar
  // inertia approximation; the Unity mass/drag/impulse values above remain exact.
  needleLengthM: 0.05,
});

/** Normalize a world angle to the display interval [0, 360). */
export const normalizeDegrees = (value) => ((value % 360) + 360) % 360;
export const displayDegrees = (value) => normalizeDegrees(Number(normalizeDegrees(value).toFixed(1))).toFixed(1);

/** Project Unity's +Z-based world direction into the canvas's x-right/y-down frame. */
export function compassScreenDirection(angleDegrees) {
  const [x, , z] = directionVector(angleDegrees);
  return [x, -z];
}

/** Return normalized planar indicators, keeping velocity, force, and torque separate. */
export function bodyVectorIndicators(object, force) {
  const planar = (x, z) => {
    const magnitude = Math.hypot(x, z);
    const directionX = x / magnitude, directionY = -z / magnitude;
    return magnitude > 0 && Number.isFinite(magnitude) ? [directionX || 0, directionY || 0] : null;
  };
  const torqueY = force?.valid ? force.torqueNm[1] : 0;
  return {
    velocity: planar(object.velocity?.[0] ?? 0, object.velocity?.[2] ?? 0),
    force: force?.valid ? planar(force.forceN[0], force.forceN[2]) : null,
    torque: Number.isFinite(torqueY) && torqueY !== 0 ? Math.sign(torqueY) : 0,
  };
}

/** Unity metadata passes the raw Rigidbody mass number through a Gram field. */
export function sourceMassDisplay(massKg) {
  // The value is not converted before entering the solver. This adapter only
  // chooses the same readable prefix used by Unity's OperationData formatter.
  const [multiplier, unit] = massKg >= .1 ? [1, "g"]
    : massKg >= 1e-4 ? [1e3, "mg"]
      : massKg >= 1e-7 ? [1e6, "µg"]
        : [1e9, "ng"];
  return { value: Number((massKg * multiplier).toPrecision(8)), unit, multiplier,
    min: 1e-6 * multiplier, max: 1 * multiplier };
}

export function createClientObject(id, type, position) {
  const object = createObject(id, type, position);
  object.velocity = [0, 0, 0];
  object.massKg = MODELS[type].test ? 5e-6 : type === "magnet" ? 10 : type === "compass" ? UNITY_COMPASS.bodyMassKg : .1;
  object.locked = type === "compass" ? UNITY_COMPASS.rootLocked : !MODELS[type].test;
  object.angularVelocity = 0;
  object.history = [];
  object.trail = [];
  if (MODELS[type].kind === "charge") object.chargeC = MODELS[type].chargeC;
  if (type === "magnet") { object.angleDegrees = 180; object.lengthM = .5; }
  if (type === "compass") {
    // Compass.cs passes Arrow.transform.forward as a unit dipole direction.
    object.strengthAm2 = 1;
    object.needleMassKg = UNITY_COMPASS.needleMassKg;
    object.needleAngularDrag = UNITY_COMPASS.needleAngularDrag;
    object.needleTorqueImpulseScale = UNITY_COMPASS.torqueImpulseScale;
    object.needleLengthM = UNITY_COMPASS.needleLengthM;
  }
  return object;
}

export function buildClientRequest(objects, settings, probe, selectedId, { fields = true } = {}) {
  const built = buildRequest(objects, { ...settings, showLines: false }, probe, selectedId);
  built.request.charges.forEach((charge) => { charge.chargeC = objects.find((object) => object.id === charge.bodyId).chargeC; });
  built.request.barMagnets.forEach((magnet) => { magnet.segmentCount = 10; });
  if (!fields) {
    built.request.fieldQueries = objects.map((object) => ({ position: object.position, excludeBodyId: object.id }));
    return built;
  }
  if (!settings.showLines) return built;
  const config = { integrator: settings.integrator, segmentLengthM: .015, maxSegments: 260,
    bounds: { min: [WORLD.minX - .05, -.35, WORLD.minZ - .05], max: [WORLD.maxX + .05, .35, WORLD.maxZ + .05] } };
  const lines = built.request.fieldLines;
  for (const object of objects) {
    if (MODELS[object.type].kind === "charge" && Math.abs(object.chargeC) > 1e-10 && settings.showElectric) {
      const count = Math.max(11, Math.min(21, Math.round(11 + Math.abs(object.chargeC) * 1e7)));
      for (let index = 0; index < count; index++) {
        const angle = index * 2 * Math.PI / count;
        lines.push({ field: "electric", direction: Math.sign(object.chargeC), start: [object.position[0] + .094 * Math.cos(angle), 0, object.position[2] + .094 * Math.sin(angle)], config });
      }
    }
    if (object.type === "magnet" && settings.showMagnetic) {
      const angle = object.angleDegrees * Math.PI / 180;
      const axis = [Math.sin(angle), Math.cos(angle)];
      for (const [pole, count, startAngle] of [[1, 15, -70], [-1, 7, -30]]) {
        for (let index = 0; index < count; index++) {
          const spread = (startAngle + index * 10) * Math.PI / 180;
          const ax = pole * (object.lengthM / 2 + .012);
          const side = Math.sin(spread) * .028;
          lines.push({ field: "magnetic", direction: pole, start: [object.position[0] + axis[0] * ax + axis[1] * side, 0, object.position[2] + axis[1] * ax - axis[0] * side], config });
        }
      }
    }
  }
  if (settings.electricEnabled && settings.showElectric) {
    for (const z of [-.8, -.4, 0, .4, .8]) for (const direction of [-1, 1]) lines.push({ field: "electric", start: [0, 0, z], direction, config });
  }
  if (settings.magneticEnabled && settings.showMagnetic) {
    for (const x of [-1.2, -.8, -.4, 0, .4, .8, 1.2]) for (const z of [-.8, -.4, 0, .4, .8]) lines.push({ field: "magnetic", start: [x, 0, z], direction: 1, config: { ...config, maxSegments: 32 } });
  }
  return built;
}

export function forceOnBody(result, id, position = [0, 0, 0]) {
  const samples = result?.forces.filter((sample) => sample.bodyId === id) ?? [];
  if (!samples.length) return null;
  const force = { valid: true, forceN: [0, 0, 0], torqueNm: [0, 0, 0] };
  for (const sample of samples) {
    force.valid &&= sample.valid;
    for (let axis = 0; axis < 3; axis++) { force.forceN[axis] += sample.forceN[axis]; force.torqueNm[axis] += sample.torqueNm[axis]; }
    // A segmented magnet also has torque from the force applied off centre.
    const offsetX = sample.position[0] - position[0];
    const offsetZ = sample.position[2] - position[2];
    force.torqueNm[1] += offsetZ * sample.forceN[0] - offsetX * sample.forceN[2];
  }
  return force;
}

export function kineticEnergy(object) { return .5 * object.massKg * object.velocity.reduce((sum, value) => sum + value * value, 0); }

/** Advance planar bodies using Rust fields and forces, matching the Unity fixed-step loop. */
export function stepClient(objects, settings, engine, dt, time, draggedId = null) {
  const built = buildClientRequest(objects, settings, [0, 0, 0], null, { fields: false });
  const result = engine.calculate(built.request);
  for (let index = 0; index < objects.length; index++) {
    const object = objects[index];
    if (object.id === draggedId) continue;
    const query = result.fieldQueries[index];
    const force = forceOnBody(result, object.id, object.position);
    if (!force?.valid) throw new Error("引擎返回了无效受力；模拟已暂停。");
    if (!object.locked && MODELS[object.type].kind === "charge") {
      const [vx, , vz] = object.velocity;
      const oldSpeed = Math.hypot(vx, vz);
      // Unity preserves speed when applying q(v × B), then applies qE with the rigidbody step.
      const factor = object.chargeC * dt / object.massKg;
      let bx = vx - factor * vz * query.magneticFieldTesla[1];
      let bz = vz + factor * vx * query.magneticFieldTesla[1];
      const magneticSpeed = Math.hypot(bx, bz);
      if (magneticSpeed > 0) { bx *= oldSpeed / magneticSpeed; bz *= oldSpeed / magneticSpeed; }
      object.velocity = [bx + factor * query.electricFieldVPerM[0], 0, bz + factor * query.electricFieldVPerM[2]];
    } else if (!object.locked && object.type === "magnet") {
      object.velocity = object.velocity.map((value, axis) => axis === 1 ? 0 : value + force.forceN[axis] / object.massKg * dt);
      const inertia = object.massKg * (object.lengthM ** 2 + .065 ** 2) / 12;
      object.angularVelocity += force.torqueNm[1] / inertia * dt;
      object.angularVelocity *= Math.exp(-.05 * dt);
      object.angleDegrees += object.angularVelocity * dt * 180 / Math.PI;
    } else if (object.type === "compass") {
      // Compass.cs applies AddTorque(Torque * 10000 * dt, ForceMode.Impulse)
      // to the separate Arrow Rigidbody, whose prefab mass is 0.001 and
      // angular drag is 1. The root Compass body stays locked at mass 1.
      const needleMass = object.needleMassKg ?? UNITY_COMPASS.needleMassKg;
      const needleDrag = object.needleAngularDrag ?? UNITY_COMPASS.needleAngularDrag;
      const torqueImpulseScale = object.needleTorqueImpulseScale ?? UNITY_COMPASS.torqueImpulseScale;
      const needleLength = object.needleLengthM ?? UNITY_COMPASS.needleLengthM;
      const inertia = needleMass * needleLength ** 2 / 12;
      object.angularVelocity += force.torqueNm[1] * torqueImpulseScale * dt / inertia;
      object.angularVelocity *= Math.exp(-needleDrag * dt);
      object.angleDegrees += object.angularVelocity * dt * 180 / Math.PI;
    }
    if (!object.locked) object.position = object.position.map((value, axis) => value + object.velocity[axis] * dt);
    if (![...object.position, ...object.velocity, object.angleDegrees ?? 0].every(Number.isFinite)) throw new Error("运动参数超出有限数值范围；模拟已暂停。");
    if (!object.locked) {
      object.history.push({ time, speed: Math.hypot(...object.velocity), energy: kineticEnergy(object) });
      object.trail.push({ time, position: [...object.position] });
      while (object.trail.length && object.trail[0].time < time - 15) object.trail.shift();
      if (object.history.length > 1200) object.history.splice(0, object.history.length - 1000);
    }
  }
  return result;
}
