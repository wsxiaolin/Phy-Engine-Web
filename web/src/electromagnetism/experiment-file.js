import { createClientObject, DEFAULT_SETTINGS, normalizeDegrees } from "./client-scene.js";
import { MAX_MAGNETS, MAX_OBJECTS, MODELS } from "./scene.js";

const FORMAT = "phy-engine-web/electromagnetism";
export const MAX_EXPERIMENT_BYTES = 64 * 1024;
const flags = ["electricEnabled", "magneticEnabled", "showLines", "showForces"];
const fields = { electricStrength: [1e-9, 1000], electricAngle: [0, 359], magneticStrength: [1e-9, 1000], magneticDirection: [-1, 1] };

function number(value, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error("实验文件包含无效数值。");
  return value;
}
function flag(value) {
  if (typeof value !== "boolean") throw new Error("实验文件包含无效开关。");
  return value;
}
function vector(value, limit) {
  if (!Array.isArray(value) || value.length !== 3 || value[1] !== 0) throw new Error("实验文件包含无效平面坐标。");
  return value.map((component) => number(component, -limit, limit));
}
export function saveExperiment(objects, settings, rate) {
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    rate,
    settings: Object.fromEntries([...flags, ...Object.keys(fields)].map((key) => [key, settings[key]])),
    objects: objects.map(({ type, position, velocity, locked, massKg, chargeC, angleDegrees, angularVelocity, lengthM }) => ({
      type, position, velocity, locked, massKg, chargeC,
      angleDegrees: angleDegrees == null ? undefined : normalizeDegrees(angleDegrees), angularVelocity,
      lengthM: type === "magnet" ? lengthM : undefined,
    })),
  }, null, 2);
}

export function readExperiment(text) {
  if (new TextEncoder().encode(text).length > MAX_EXPERIMENT_BYTES) throw new Error("实验文件超过大小限制。");
  const file = JSON.parse(text);
  if (file?.format !== FORMAT || file.version !== 1) throw new Error("这不是支持的 Web 电磁实验文件。");
  if (!Array.isArray(file.objects) || file.objects.length > MAX_OBJECTS || file.objects.filter((body) => body?.type === "magnet").length > MAX_MAGNETS) {
    throw new Error("实验文件的元件数量无效。");
  }
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of flags) settings[key] = flag(file.settings?.[key]);
  for (const [key, [min, max]] of Object.entries(fields)) settings[key] = number(file.settings?.[key], min, max);
  if (Math.abs(settings.magneticDirection) !== 1) throw new Error("实验文件包含无效磁场方向。");
  const objects = file.objects.map((body, index) => {
    if (!Object.hasOwn(MODELS, body?.type)) throw new Error("实验文件包含未知元件。");
    const position = vector(body.position, 1e6);
    const object = createClientObject(index + 1, body.type, position);
    object.position = position;
    object.velocity = vector(body.velocity, 1e6);
    object.locked = flag(body.locked);
    object.massKg = number(body.massKg, 1e-6, 10);
    object.angularVelocity = number(body.angularVelocity, -1e6, 1e6);
    if (MODELS[body.type].kind === "charge") object.chargeC = number(body.chargeC, -1e-6, 1e-6);
    else object.angleDegrees = number(body.angleDegrees, 0, 360);
    if (body.type === "magnet") object.lengthM = number(body.lengthM, .05, 2);
    return object;
  });
  return { objects, settings, rate: number(file.rate, .01, 1) };
}
