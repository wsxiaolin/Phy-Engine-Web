import "./electromagnet.css";
import { initElectromagnetismEngine } from "./electromagnetism/engine.js";
import { MAX_EXPERIMENT_BYTES, readExperiment, saveExperiment } from "./electromagnetism/experiment-file.js";
import { canvasKeyAction } from "./electromagnetism/canvas-keyboard.js";
import { MAX_MAGNETS, MAX_OBJECTS, MODELS, WORLD, clampPosition, directionVector } from "./electromagnetism/scene.js";
import { CLIENT_LABELS, DEFAULT_SETTINGS, bodyVectorIndicators, buildClientRequest, compassScreenDirection, createClientObject, displayDegrees, forceOnBody, kineticEnergy, sourceMassDisplay, stepClient } from "./electromagnetism/client-scene.js";

const $ = (selector) => document.querySelector(selector);
const canvas = $("#field-canvas");
const ctx = canvas.getContext("2d");
const scene = $("#scene");
const laboratory = $("#laboratory");
const status = $("#status");
const settings = { ...DEFAULT_SETTINGS };
const state = { objects: [], nextId: 1, selectedId: null, activeTool: "select", probe: [0, 0, 0], paused: false, rate: 1, time: 0, accumulator: 0, draggedId: null, plot: "speed", plotBodyId: null, showProbe: false };
let engine = null;
let enginePromise = null;
let lastResult = null;
let fieldDirty = true;
let nextFieldFrame = 0;
let statusTimer;
let width = 1920;
let height = 1200;
let scale = 600;
let uiScale = 1;
let pixelRatio = 1;
let previousFrame;
const texture = new Image();
texture.src = new URL("./electromagnetism/surface.svg", import.meta.url).href;
texture.addEventListener("load", render);
const camera = { x: 0, z: 0, zoom: 1 };
const originY = () => height * (laboratory.classList.contains("has-inspector") && innerWidth / innerHeight > 2 ? .745 : .5);
const point = ([x, , z]) => [width / 2 + (x - camera.x) * scale, originY() - (z - camera.z) * scale];
const world = (x, y) => [camera.x + (x - width / 2) / scale, 0, camera.z + (originY() - y) / scale];
const updateScale = () => { scale = Math.min(width / 3, height / 2) * camera.zoom; };
function panTo(x, z) {
  camera.x = Math.max(WORLD.minX, Math.min(WORLD.maxX, x));
  camera.z = Math.max(WORLD.minZ, Math.min(WORLD.maxZ, z));
}
function resetCamera() { panTo(0, 0); camera.zoom = 1; updateScale(); }
const selected = () => state.objects.find((object) => object.id === state.selectedId);
const selectedUniform = () => typeof state.selectedId === "string" ? state.selectedId : null;
const icon = (name, className = "") => `<svg class="${className}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

function say(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
  status.classList.add("visible");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => status.classList.remove("visible"), error ? 8000 : 3500);
}
function format(value, unit, prefixes = [[1, ""]]) {
  if (!Number.isFinite(value)) return { value: "未定义", unit };
  if (value === 0) return { value: "0", unit };
  const [factor, prefix] = prefixes.find(([factor]) => Math.abs(value) >= factor) ?? prefixes.at(-1);
  return { value: Number((value / factor).toPrecision(3)).toString(), unit: `${prefix}${unit}` };
}
const speedFormat = (value) => format(value, "m/s", [[1, ""], [.01, "c"], [.001, "m"]]);
const energyFormat = (value) => format(value, "J", [[1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"]]);
const normalizeDegrees = (value) => ((value % 360) + 360) % 360;
const display = (formatted) => `<span>${formatted.value}</span><span class="unit">${formatted.unit}</span>`;
function closeMenus() { for (const id of ["speed", "experiment"]) $(`#${id}-menu`).hidden = true; $("#speed-button").setAttribute("aria-expanded", "false"); $("#menu-button").setAttribute("aria-expanded", "false"); }
function setTray(open) { $("#tool-tray").hidden = !open; $("#add-button").setAttribute("aria-expanded", String(open)); }
function setPlot(open, kind = state.plot) {
  state.plot = kind;
  if (open && selected()) state.plotBodyId = selected().id;
  $("#plot-panel").hidden = !open;
  laboratory.classList.toggle("has-plot", open);
  const name = kind === "speed" ? "速度-时间" : "动能-时间";
  $("#plot-kind").textContent = name; $("#plot-series").textContent = name;
  $("#motion-plot").setAttribute("aria-label", `${name}实测曲线`);
  renderPlot();
}
function setTab(category, focus = false) {
  for (const id of ["electrostatic", "magnetostatic"]) {
    const active = id === category;
    $(`#${id}-tab`).setAttribute("aria-selected", String(active));
    $(`#${id}-tab`).tabIndex = active ? 0 : -1;
    $(`#${id}-tools`).hidden = !active;
  }
  if (focus) $(`#${category}-tab`).focus();
}
function setInspector(open) {
  const show = open && state.selectedId != null;
  $("#property-panel").hidden = !show;
  $("#selection-summary").setAttribute("aria-expanded", String(show));
  $("#selection-summary").setAttribute("aria-label", show ? "收起所选元件属性" : "展开所选元件属性");
  laboratory.classList.toggle("has-inspector", show);
  if (show) setTray(false);
  resize();
}
function selectObject(id) {
  const keepOpen = !$("#property-panel").hidden;
  state.selectedId = id;
  state.activeTool = "select";
  state.showProbe = false;
  syncTools();
  $("#selection-summary").hidden = id == null;
  laboratory.classList.toggle("has-selection", id != null);
  if (id != null) setTray(false);
  updateInspector();
  setInspector(keepOpen);
  fieldDirty = true;
}
function syncTools() { for (const button of document.querySelectorAll("[data-tool]")) button.setAttribute("aria-pressed", String(button.dataset.tool === state.activeTool)); }
async function ensureEngine() {
  if (engine) return engine;
  if (!enginePromise) enginePromise = initElectromagnetismEngine().then((loaded) => { engine = loaded; laboratory.dataset.engine = "ready"; laboratory.dataset.engineVersion = loaded.version; fieldDirty = true; return loaded; }).catch((error) => { enginePromise = null; setPaused(true); laboratory.dataset.engine = "error"; say(`${error.message} 请通过更多菜单重新打开示例以重试。`, true); throw error; });
  return enginePromise;
}
function addObjectAt(type, position, { select = true } = {}) {
  if (type === "uniform-electric" || type === "uniform-magnetic") {
    const key = type === "uniform-electric" ? "electricEnabled" : "magneticEnabled";
    if (settings[key]) say("一次实验中只能存在一个该种元件。");
    settings[key] = true;
    if (select) selectObject(type);
    fieldDirty = true;
    ensureEngine().catch(() => {});
    return type;
  }
  if (state.objects.length >= MAX_OBJECTS) { say(`最多放置 ${MAX_OBJECTS} 个元件。`, true); return false; }
  if (type === "magnet" && state.objects.filter((object) => object.type === "magnet").length >= MAX_MAGNETS) { say(`最多放置 ${MAX_MAGNETS} 个条形磁铁。`, true); return false; }
  const object = createClientObject(state.nextId++, type, position);
  state.objects.push(object);
  if (select) selectObject(object.id);
  fieldDirty = true;
  ensureEngine().catch(() => {});
  return object;
}
function setPaused(paused) {
  state.paused = paused; state.accumulator = 0;
  $("#pause-button").innerHTML = icon(paused ? "play" : "pause");
  $("#pause-button").setAttribute("aria-label", paused ? "继续模拟" : "暂停模拟");
  $("#pause-button").setAttribute("aria-pressed", String(paused));
}
function deleteSelected() {
  const uniform = selectedUniform();
  if (uniform) settings[uniform === "uniform-electric" ? "electricEnabled" : "magneticEnabled"] = false;
  else state.objects = state.objects.filter((object) => object.id !== state.selectedId);
  if (state.plotBodyId === state.selectedId) setPlot(false);
  selectObject(null); fieldDirty = true;
}
function group(title, rows, kind = "charge") { return `<section class="property-group"><h2 class="group-heading">${icon(kind)}${title}</h2><div class="property-rows">${rows}</div></section>`; }
function row(label, value, extra = "") { return `<div class="property-row ${extra}"><span>${label}</span><span class="value">${value}</span></div>`; }
function editRow(label, property, value, unit, min, max, step = "any") { return row(label, `<input aria-label="${label}" data-property="${property}" type="number" value="${value}" min="${min}" max="${max}" step="${step}" required/><span class="edit-unit">${unit}</span>`, "field-row"); }
function updateInspector() {
  const object = selected();
  const uniform = selectedUniform();
  const current = object?.type ?? uniform;
  if (!current) { $("#lock-button").hidden = true; return; }
  $("#selected-name").textContent = CLIENT_LABELS[current];
  let html = "";
  if (object) {
    html += group("运动状态", row(`速度<button class="plot-link" data-plot="speed" type="button" aria-label="打开速度-时间图">${icon("graph")}</button>`, '<span id="speed-readout"></span>') + row(`动能<button class="plot-link" data-plot="energy" type="button" aria-label="打开动能-时间图">${icon("graph")}</button>`, '<span id="energy-readout"></span>'), "motion");
    // Unity's rigidbody value is numerically kilograms while its metadata labels the same value as grams.
    // Preserve that source display contract independently from the solver's SI mass.
    const mass = sourceMassDisplay(object.massKg);
    let properties = editRow("质量", "massKg", mass.value, mass.unit, mass.min, mass.max);
    if (MODELS[object.type].kind === "charge" && !MODELS[object.type].test) properties += editRow("电荷强度", "chargeC", Number((object.chargeC * 1e9).toPrecision(8)), "nC", -1000, 1000, 10);
    // Unity metadata exposes only mass for a bar magnet and no editable compass pointer.
    // Keep the solver angle in the model for drag/rotation, but do not surface it as a
    // default inspector field; this matches the mobile editor's metadata contract.
    if (object.type === "magnet") properties += `<details class="property-advanced"><summary>高级：磁铁方向</summary>${editRow("轴角", "angleDegrees", object.angleDegrees, "°", -360, 360, "any")}<p class="property-hint">N 端沿角度方向；修改角度后会重新计算磁场。</p></details>`;
    html += group(MODELS[object.type].kind === "charge" ? "电荷性质" : "磁体性质", properties);
    html += `<details class="property-advanced"><summary>位置与初速度</summary><label>X / m<input data-property="x" aria-label="X 位置" type="number" step="any" value="${object.position[0].toFixed(4)}" required/></label><label>Z / m<input data-property="z" aria-label="Z 位置" type="number" step="any" value="${object.position[2].toFixed(4)}" required/></label><label>vₓ / (m/s)<input data-property="vx" aria-label="X 初速度" type="number" min="-1000" max="1000" step="any" value="${object.velocity[0]}" required/></label><label>v_z / (m/s)<input data-property="vz" aria-label="Z 初速度" type="number" min="-1000" max="1000" step="any" value="${object.velocity[2]}" required/></label></details>`;
    $("#property-content").dataset.massMultiplier = String(mass.multiplier);
  } else if (uniform === "uniform-electric") {
    html += group("电荷性质", editRow("强度", "electricStrength", settings.electricStrength, "V/m", 1e-9, 1000) + editRow("角度", "electricAngle", settings.electricAngle, "°", 0, 359));
  } else {
    html += group("磁体性质", editRow("强度", "magneticStrength", settings.magneticStrength, "T", 1e-9, 1000) + row("方向", `<button class="inline-action" data-flip-field type="button" aria-label="翻转磁场方向">${settings.magneticDirection === 1 ? "⊙ 出屏" : "⊗ 入屏"}</button>`, "field-row"));
  }
  $("#property-content").innerHTML = html;
  updateMeasurements(); updateLock();
}
function updateMeasurements() {
  const object = selected();
  const current = object?.type ?? selectedUniform();
  if (!current) return;
  const speed = object ? speedFormat(object.locked ? 0 : Math.hypot(...object.velocity)) : null;
  const label = speed ? `${CLIENT_LABELS[current]} ${speed.value}${speed.unit}` : CLIENT_LABELS[current];
  if ($("#selection-label").textContent !== label) $("#selection-label").textContent = label;
  if (!object) return;
  if ($("#speed-readout")) $("#speed-readout").innerHTML = display(speed);
  if ($("#energy-readout")) $("#energy-readout").innerHTML = display(energyFormat(object.locked ? 0 : kineticEnergy(object)));
  const angleInput = $("#property-content input[data-property=\"angleDegrees\"]");
  if (angleInput && document.activeElement !== angleInput) angleInput.value = displayDegrees(object.angleDegrees);
  for (const [axis, property] of [[0, "x"], [2, "z"]]) {
    const input = $(`#property-content input[data-property="${property}"]`);
    if (input && document.activeElement !== input) input.value = object.position[axis].toFixed(4);
  }
}
function updateLock() {
  const object = selected();
  const button = $("#lock-button");
  button.hidden = !object;
  if (!object) return;
  const [x, y] = point(object.position);
  const direction = object.type === "magnet" ? directionVector(object.angleDegrees) : null;
  const objectBottom = direction
    ? Math.abs(direction[2]) * object.lengthM * scale / 2 + Math.abs(direction[0]) * 15 * uiScale
    : (object.type === "compass" ? 38 : MODELS[object.type].test ? 15 : 45) * uiScale;
  const top = Math.min(height - 96 * uiScale, y + objectBottom + 10 * uiScale);
  button.style.left = `${Math.max(60 * uiScale, Math.min(width - 60 * uiScale, x))}px`;
  button.style.top = `${Math.max(0, top)}px`;
  button.innerHTML = icon(object.locked ? "lock" : "unlock");
  button.setAttribute("aria-label", object.locked ? "解锁所选对象" : "锁定所选对象");
  button.setAttribute("aria-pressed", String(object.locked));
}
function resize() {
  uiScale = Math.max(.42, Math.min(innerWidth / 1920, innerHeight / 859));
  document.documentElement.style.setProperty("--s", String(uiScale));
  const bounds = scene.getBoundingClientRect();
  width = bounds.width; height = bounds.height;
  pixelRatio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * pixelRatio); canvas.height = Math.round(height * pixelRatio);
  updateScale();
  render();
}
function arrowAt(x, y, dx, dy, color, size = 7) {
  const length = Math.hypot(dx, dy); if (!(length > 0)) return;
  const ux = dx / length, uy = dy / length;
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - ux * size + uy * size * .4, y - uy * size - ux * size * .4); ctx.lineTo(x - ux * size * .65, y - uy * size * .65); ctx.lineTo(x - ux * size - uy * size * .4, y - uy * size + ux * size * .4); ctx.closePath(); ctx.fill();
}
function drawLines() {
  if (!settings.showLines || !lastResult) return;
  for (const line of lastResult.fieldLines) {
    if (line.points.length < 2) continue;
    const points = line.points.map(point);
    const color = line.field === "electric" ? "#fffca2b4" : "#a2ffffb4";
    const start = points[0], finish = points.at(-1);
    if (line.field === "magnetic" && Math.hypot(finish[0] - start[0], finish[1] - start[1]) < 2 && Math.abs(line.points.at(-1)[1] - line.points[0][1]) > .02) {
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2 * uiScale;
      ctx.beginPath(); ctx.arc(start[0], start[1], 8 * uiScale, 0, Math.PI * 2); ctx.stroke();
      if (settings.magneticDirection === 1) { ctx.beginPath(); ctx.arc(start[0], start[1], 2 * uiScale, 0, Math.PI * 2); ctx.fill(); }
      else { ctx.beginPath(); ctx.moveTo(start[0] - 4 * uiScale, start[1] - 4 * uiScale); ctx.lineTo(start[0] + 4 * uiScale, start[1] + 4 * uiScale); ctx.moveTo(start[0] + 4 * uiScale, start[1] - 4 * uiScale); ctx.lineTo(start[0] - 4 * uiScale, start[1] + 4 * uiScale); ctx.stroke(); }
      continue;
    }
    ctx.strokeStyle = color; ctx.lineWidth = 2.2 * uiScale; ctx.beginPath();
    points.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.stroke();
    let length = 0;
    for (let index = 1; index < points.length; index++) {
      const [x, y] = points[index], [px, py] = points[index - 1];
      length += Math.hypot(x - px, y - py);
      if (length >= 115 * uiScale) { arrowAt(x, y, (x - px) * line.direction, (y - py) * line.direction, color, 11 * uiScale); length = 0; }
    }
  }
}
function drawDirectionalIndicator(x, y, direction, color, label, offset = 0) {
  if (!direction) return;
  const [dx, dy] = direction;
  const ox = -dy * offset * uiScale, oy = dx * offset * uiScale;
  const sx = x + ox - dx * 20 * uiScale, sy = y + oy - dy * 20 * uiScale;
  const ex = x + ox + dx * 74 * uiScale, ey = y + oy + dy * 74 * uiScale;
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 3 * uiScale;
  ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke();
  arrowAt(ex, ey, dx, dy, color, 11 * uiScale);
  ctx.font = `600 ${16 * uiScale}px Arial`; ctx.textAlign = "left"; ctx.textBaseline = "middle";
  ctx.fillText(label, ex + 7 * uiScale, ey);
}
function drawTorqueIndicator(x, y, direction) {
  if (!direction) return;
  const radius = 52 * uiScale, start = -Math.PI / 2, sweep = direction * Math.PI * 1.45;
  const end = start + sweep, ex = x + Math.cos(end) * radius, ey = y + Math.sin(end) * radius;
  ctx.strokeStyle = "#65f0e5"; ctx.fillStyle = "#65f0e5"; ctx.lineWidth = 3 * uiScale;
  ctx.beginPath(); ctx.arc(x, y, radius, start, end, sweep < 0); ctx.stroke();
  const tangent = [-Math.sin(end) * direction, Math.cos(end) * direction];
  arrowAt(ex, ey, tangent[0], tangent[1], "#65f0e5", 10 * uiScale);
  ctx.font = `600 ${16 * uiScale}px Arial`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("τ", x + Math.cos(start) * (radius + 10 * uiScale), y + Math.sin(start) * (radius + 10 * uiScale));
}
function drawBody(object) {
  const [x, y] = point(object.position);
  const model = MODELS[object.type];
  if (model.kind === "charge") {
    const radius = (model.test ? 15 : 42) * uiScale;
    const positive = object.chargeC > 0;
    ctx.save();
    const gradient = ctx.createRadialGradient(x - radius * .12, y - radius * .15, 0, x, y, radius);
    if (positive) {
      gradient.addColorStop(0, "#fb6b5e"); gradient.addColorStop(.56, "#f34e44"); gradient.addColorStop(.86, "#fa6c60"); gradient.addColorStop(1, "#ffd1b5");
    } else {
      gradient.addColorStop(0, "#2580ed"); gradient.addColorStop(.56, "#278be5"); gradient.addColorStop(.86, "#40c9ee"); gradient.addColorStop(1, "#9af7fa");
    }
    ctx.fillStyle = gradient; ctx.shadowBlur = (model.test ? 3 : 23) * uiScale; ctx.shadowColor = positive ? "#ff385d" : "#484bff";
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
    ctx.save(); ctx.clip(); if (texture.complete && texture.naturalWidth) { ctx.globalCompositeOperation = "soft-light"; ctx.globalAlpha = .42; ctx.drawImage(texture, x - radius, y - radius, radius * 2, radius * 2); } ctx.restore();
    ctx.strokeStyle = "white"; ctx.lineWidth = (model.test ? 2 : 5) * uiScale; ctx.beginPath(); ctx.moveTo(x - radius * .48, y); ctx.lineTo(x + radius * .48, y); if (positive) { ctx.moveTo(x, y - radius * .48); ctx.lineTo(x, y + radius * .48); } ctx.stroke(); ctx.restore();
  } else if (object.type === "magnet") {
    const direction = directionVector(object.angleDegrees);
    const length = object.lengthM * scale;
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.atan2(-direction[2], direction[0]));
    const half = length / 2, h = 30 * uiScale, bevel = 7 * uiScale;
    const drawHalf = (left, color, edge) => {
      const gradient = ctx.createLinearGradient(0, -h, 0, h);
      gradient.addColorStop(0, edge); gradient.addColorStop(.22, color); gradient.addColorStop(.72, color); gradient.addColorStop(1, edge);
      ctx.fillStyle = gradient; ctx.beginPath();
      ctx.roundRect(left, -h, half, h * 2, bevel); ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.5)"; ctx.lineWidth = 1.5 * uiScale; ctx.stroke();
    };
    drawHalf(-half, "#286f9f", "#9dd7ef"); drawHalf(0, "#c83436", "#ff9d88");
    ctx.fillStyle = "rgba(255,255,255,.22)"; ctx.fillRect(-half + 8 * uiScale, -h + 5 * uiScale, length - 16 * uiScale, 3 * uiScale);
    ctx.restore();
    ctx.fillStyle = "white"; ctx.font = `700 ${24 * uiScale}px Arial`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (const [pole, label] of [[-1, "S"], [1, "N"]]) { const [px, py] = point([object.position[0] + direction[0] * object.lengthM * .42 * pole, 0, object.position[2] + direction[2] * object.lengthM * .42 * pole]); ctx.fillText(label, px, py); }
  } else {
    ctx.save(); ctx.translate(x, y);
    const radius = 36 * uiScale;
    const shell = ctx.createRadialGradient(-radius * .3, -radius * .35, radius * .1, 0, 0, radius);
    shell.addColorStop(0, "#fffdf4"); shell.addColorStop(.72, "#e7dfd2"); shell.addColorStop(1, "#a99792");
    ctx.fillStyle = shell; ctx.strokeStyle = "#7a6d70"; ctx.lineWidth = 4 * uiScale; ctx.beginPath(); ctx.arc(0, 0, radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = "rgba(74,58,65,.45)"; ctx.lineWidth = 2 * uiScale; ctx.beginPath(); ctx.arc(0, 0, radius * .72, 0, Math.PI * 2); ctx.stroke();
    const [dx, dy] = compassScreenDirection(object.angleDegrees);
    const drawNeedleHalf = (sign, color) => {
      const tipX = dx * sign * 30 * uiScale, tipY = dy * sign * 30 * uiScale;
      const sideX = -dy * 7 * uiScale, sideY = dx * 7 * uiScale;
      ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(tipX, tipY); ctx.lineTo(sideX, sideY); ctx.lineTo(-sideX, -sideY); ctx.closePath(); ctx.fill();
    };
    drawNeedleHalf(1, "#d4383c"); drawNeedleHalf(-1, "#428fc7"); ctx.fillStyle = "#6b5960"; ctx.beginPath(); ctx.arc(0, 0, 4 * uiScale, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  }
  if (settings.showForces && object.id === state.selectedId) {
    const force = forceOnBody(lastResult, object.id, object.position);
    const indicators = bodyVectorIndicators(object, force);
    if (!object.locked) drawDirectionalIndicator(x, y, indicators.velocity, "#9a7ce8", "v", -10);
    drawDirectionalIndicator(x, y, indicators.force, "#ffd166", "F", 10);
    if (object.type === "magnet" || object.type === "compass") drawTorqueIndicator(x, y, indicators.torque);
  }
}
function render() {
  if (!ctx) return;
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0); ctx.clearRect(0, 0, width, height);
  for (const object of state.objects) {
    if (object.trail.length < 2) continue;
    ctx.strokeStyle = object.type.includes("negative") ? "#6c55ce6b" : "#ee8b916b"; ctx.lineWidth = 2 * uiScale; ctx.beginPath(); object.trail.forEach((sample, index) => { const [x, y] = point(sample.position); if (index) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
  }
  drawLines(); state.objects.forEach(drawBody);
  if (state.showProbe || state.activeTool !== "select") { const [x, y] = point(state.probe); ctx.strokeStyle = "#fff8bb"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, y - 8); ctx.lineTo(x + 8, y); ctx.lineTo(x, y + 8); ctx.lineTo(x - 8, y); ctx.closePath(); ctx.stroke(); }
  updateLock(); updateMeasurements(); renderPlot();
}
function renderPlot() {
  if ($("#plot-panel").hidden) return;
  const object = state.objects.find((body) => body.id === state.plotBodyId);
  const history = object?.history.filter((sample) => sample.time >= Math.max(0, state.time - 5)) ?? [];
  const kind = state.plot;
  const convert = kind === "speed" ? speedFormat : energyFormat;
  const latest = history.at(-1)?.[kind] ?? 0;
  const max = Math.max(...history.map((sample) => sample[kind]), 1e-12);
  const min = Math.min(...history.map((sample) => sample[kind]), max * .8);
  const spread = Math.max(max - min, max * .1, 1e-12);
  const lower = Math.max(0, min - spread * .08), upper = max + spread * .04;
  const startTime = Math.max(0, state.time - 5), endTime = Math.max(5, state.time);
  const coords = history.map((sample) => [110 + (sample.time - startTime) / (endTime - startTime) * 960, 369 - (sample[kind] - lower) / (upper - lower) * 252]);
  const label = kind === "speed" ? "速度" : "动能";
  const svg = $("#motion-plot");
  let contents = `<path class="gridline" d="M110 110H1070M110 240H1070M350 110V369M590 110V369M830 110V369"/><path class="axis" d="M110 110V369H1070"/><text x="70" y="255" font-size="27" transform="rotate(-90 70 255)">${label}</text><text x="563" y="405" font-size="27">时间</text><text x="110" y="405" text-anchor="middle" font-size="24">${startTime.toFixed(1)}s</text><text x="1070" y="405" text-anchor="middle" font-size="24">${endTime.toFixed(1)}s</text>`;
  if (history.length >= 2) {
    const top = convert(upper), bottom = convert(lower);
    contents += `<text x="20" y="119" font-size="20">${top.value}${top.unit}</text><text x="20" y="379" font-size="20">${bottom.value}${bottom.unit}</text><path class="curve" d="${coords.map(([x,y], index) => `${index ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ")}"/><circle cx="${coords.at(-1)[0]}" cy="${coords.at(-1)[1]}" r="7" fill="#547eaa"/><rect class="callout" x="1092" y="196" rx="17" width="240" height="87"/><text class="callout-text" text-anchor="middle" x="1212" y="233">${CLIENT_LABELS[object.type]}</text><text class="callout-text" text-anchor="middle" x="1212" y="267">${convert(latest).value}${convert(latest).unit}</text>`;
  } else contents += '<text x="600" y="240" text-anchor="middle" font-size="24" fill="#597081">运行后显示真实运动数据</text>';
  svg.innerHTML = contents;
}
function solveFields() {
  if (!engine) return;
  const built = buildClientRequest(state.objects, settings, state.probe, state.selectedId);
  lastResult = { ...engine.calculate(built.request), probeIndex: built.probeIndex, selectedIndex: built.selectedIndex };
  laboratory.dataset.fieldLines = String(lastResult.fieldLines.length);
  laboratory.dataset.fieldQueries = String(lastResult.fieldQueries.length);
  laboratory.dataset.selectedBody = selected()?.type ?? "probe";
  fieldDirty = false;
}
function advance(dt) {
  stepClient(state.objects, settings, engine, dt, state.time + dt, state.draggedId);
  state.time += dt; laboratory.dataset.simulationTime = state.time.toFixed(2); fieldDirty = true;
}
function frame(timestamp) {
  const elapsed = previousFrame == null ? 0 : Math.min(.2, (timestamp - previousFrame) / 1000);
  previousFrame = timestamp;
  try {
    if (!state.paused && engine && state.objects.length) {
      state.accumulator += elapsed * state.rate;
      let steps = 0;
      while (state.accumulator >= .02 && steps < 8) { advance(.02); state.accumulator -= .02; steps++; }
      if (steps === 8) state.accumulator = 0;
    }
    if (fieldDirty && engine && timestamp >= nextFieldFrame) { solveFields(); nextFieldFrame = timestamp + 120; }
  } catch (error) { setPaused(true); say(error.message, true); }
  render(); requestAnimationFrame(frame);
}
function hitObject(x, y) {
  return [...state.objects].reverse().find((object) => {
    const [cx, cy] = point(object.position);
    if (object.type !== "magnet") return Math.hypot(x - cx, y - cy) <= (MODELS[object.type].test ? 25 : 48) * uiScale;
    const direction = directionVector(object.angleDegrees), dx = direction[0], dy = -direction[2];
    return Math.abs((x - cx) * dx + (y - cy) * dy) < object.lengthM * scale / 2 + 12 * uiScale && Math.abs((x - cx) * dy - (y - cy) * dx) < 23 * uiScale;
  });
}
let gesture = null;
let pinch = null;
const touchPoints = new Map();
function canvasPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}
function pickScene(x, y) {
  if (state.activeTool !== "select") {
    addObjectAt(state.activeTool, world(x, y));
    return;
  }
  const hit = hitObject(x, y);
  state.probe = clampPosition(world(x, y));
  const uniform = settings.electricEnabled ? "uniform-electric" : settings.magneticEnabled ? "uniform-magnetic" : null;
  selectObject(hit?.id ?? uniform);
}
function touchGeometry() {
  const [[ax, ay], [bx, by]] = touchPoints.values();
  return { x: (ax + bx) / 2, y: (ay + by) / 2, distance: Math.hypot(bx - ax, by - ay) };
}
function zoomAt(zoom, x, y, anchor) {
  camera.zoom = Math.max(.45, Math.min(4, zoom));
  updateScale();
  panTo(anchor[0] - (x - width / 2) / scale, anchor[2] - (originY() - y) / scale);
}
canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  closeMenus();
  const [x, y] = canvasPosition(event);
  if (event.pointerType === "touch") {
    if (touchPoints.size >= 2 || state.draggedId != null) return;
    touchPoints.set(event.pointerId, [x, y]);
    if (touchPoints.size === 2) {
      const center = touchGeometry();
      pinch = { distance: Math.max(1, center.distance), zoom: camera.zoom, anchor: world(center.x, center.y) };
      gesture = null;
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
  }
  if (gesture || pinch) return;
  const hit = state.activeTool === "select" ? hitObject(x, y) : null;
  gesture = { id: event.pointerId, x, y, hit, moved: false, cameraX: camera.x, cameraZ: camera.z };
  if (hit) {
    const [cx, cy] = point(hit.position);
    gesture.offset = [cx - x, cy - y];
  }
  canvas.setPointerCapture(event.pointerId);
  canvas.focus({ preventScroll: true });
  event.preventDefault();
});
canvas.addEventListener("pointermove", (event) => {
  const [x, y] = canvasPosition(event);
  if (touchPoints.has(event.pointerId)) {
    touchPoints.set(event.pointerId, [x, y]);
    if (pinch) {
      if (touchPoints.size === 2) {
        const center = touchGeometry();
        zoomAt(pinch.zoom * center.distance / pinch.distance, center.x, center.y, pinch.anchor);
      }
      return;
    }
  }
  if (gesture?.id !== event.pointerId) return;
  const dx = x - gesture.x, dy = y - gesture.y;
  if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
  gesture.moved = true;
  const object = gesture.hit;
  if (!object) {
    panTo(gesture.cameraX - dx / scale, gesture.cameraZ + dy / scale);
    return;
  }
  if (!state.draggedId) {
    if (state.selectedId !== object.id) selectObject(object.id);
    state.draggedId = object.id;
    object.history = []; object.trail = [];
  }
  object.position = clampPosition(world(x + gesture.offset[0], y + gesture.offset[1]));
  fieldDirty = true;
});
function endGesture(event, cancelled = false) {
  if (touchPoints.delete(event.pointerId) && pinch) {
    if (touchPoints.size === 0) pinch = null;
    return;
  }
  if (gesture?.id !== event.pointerId) return;
  const moved = gesture.moved;
  const dragged = state.draggedId != null;
  gesture = null; state.draggedId = null;
  if (!moved && !cancelled) pickScene(...canvasPosition(event));
  else if (dragged) updateInspector();
}
canvas.addEventListener("pointerup", endGesture);
canvas.addEventListener("pointercancel", (event) => endGesture(event, true));
canvas.addEventListener("lostpointercapture", (event) => endGesture(event, true));
canvas.addEventListener("wheel", (event) => {
  if (gesture || pinch) return;
  event.preventDefault();
  const [x, y] = canvasPosition(event);
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
  zoomAt(camera.zoom * Math.exp(-delta * .0016), x, y, world(x, y));
}, { passive: false });
canvas.addEventListener("keydown", (event) => {
  if (event.target !== canvas || event.ctrlKey || event.metaKey || event.altKey) return;
  const action = canvasKeyAction({ key: event.key, shiftKey: event.shiftKey, activeTool: state.activeTool, hasSelection: Boolean(selected()) });
  if (!action) return; event.preventDefault();
  if (action.type === "cancel-placement") { state.activeTool = "select"; syncTools(); if (state.selectedId != null) selectObject(null); }
  else if (action.type === "delete-object") deleteSelected();
  else if (action.type === "place-object") { if (!event.repeat) addObjectAt(action.objectType, state.probe); }
  else if (action.type === "move-probe") { state.probe = clampPosition([state.probe[0] + action.delta[0], 0, state.probe[2] + action.delta[1]]); state.showProbe = true; fieldDirty = true; }
  else if (action.type === "move-object") { const object = selected(); object.position = clampPosition([object.position[0] + action.delta[0], 0, object.position[2] + action.delta[1]]); object.history = []; fieldDirty = true; updateInspector(); }
});
const tray = $("#tool-tray");
let trayDrag = null;
let ignoreTrayClick = false;
tray.addEventListener("pointerdown", (event) => {
  const card = event.target.closest("[data-tool]");
  if (!card || trayDrag || event.button !== 0) return;
  ignoreTrayClick = false;
  trayDrag = { id: event.pointerId, type: card.dataset.tool, x: event.clientX, y: event.clientY, placed: null, attempted: false };
  card.setPointerCapture(event.pointerId);
});
tray.addEventListener("pointermove", (event) => {
  if (trayDrag?.id !== event.pointerId) return;
  const { x, y, type, attempted, placed } = trayDrag;
  if (Math.hypot(event.clientX - x, event.clientY - y) < 7 && !attempted) return;
  ignoreTrayClick = true;
  if (document.elementFromPoint(event.clientX, event.clientY) !== canvas) return;
  const position = world(...canvasPosition(event));
  if (!attempted) {
    trayDrag.attempted = true;
    trayDrag.placed = addObjectAt(type, position, { select: false });
    if (trayDrag.placed?.id != null) state.draggedId = trayDrag.placed.id;
  } else if (placed?.id != null) {
    placed.position = clampPosition(position);
    fieldDirty = true;
  }
});
function endTrayDrag(event) {
  if (trayDrag?.id !== event.pointerId) return;
  const { placed } = trayDrag;
  trayDrag = null;
  state.draggedId = null;
  if (placed) selectObject(placed.id ?? placed);
}
tray.addEventListener("pointerup", endTrayDrag);
tray.addEventListener("pointercancel", endTrayDrag);
tray.addEventListener("lostpointercapture", endTrayDrag);
tray.addEventListener("click", (event) => {
  const card = event.target.closest("[data-tool]");
  if (!card || (event.detail > 0 && ignoreTrayClick)) return;
  const type = card.dataset.tool;
  if (type.startsWith("uniform-")) addObjectAt(type, [0, 0, 0]);
  else {
    if (state.selectedId != null) selectObject(null);
    state.activeTool = type;
    syncTools();
    state.showProbe = true;
    say(`点场景放置${CLIENT_LABELS[type]}，也可以直接把元件拖进场景。`);
  }
});
for (const id of ["electrostatic", "magnetostatic"]) {
  $(`#${id}-tab`).addEventListener("click", () => setTab(id));
  $(`#${id}-tab`).addEventListener("keydown", (event) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); setTab(event.key === "Home" ? "electrostatic" : event.key === "End" ? "magnetostatic" : id === "electrostatic" ? "magnetostatic" : "electrostatic", true); } });
}
$("#pause-button").addEventListener("click", () => setPaused(!state.paused));
$("#add-button").addEventListener("click", () => { const open = $("#tool-tray").hidden; if (open) selectObject(null); setTray(open); closeMenus(); });
for (const [buttonId, menuId] of [["speed-button", "speed-menu"], ["menu-button", "experiment-menu"]]) $("#" + buttonId).addEventListener("click", () => { const open = $("#" + menuId).hidden; closeMenus(); $("#" + menuId).hidden = !open; $("#" + buttonId).setAttribute("aria-expanded", String(open)); });
function setRate(rate) {
  state.rate = rate;
  $("#simulation-rate").value = String(rate);
  const formatted = String(Number(rate.toFixed(2)));
  $("#speed-label").textContent = `${formatted}s/s`;
  $("#speed-button").setAttribute("aria-label", `模拟速度，当前 ${formatted} 秒每秒`);
  $("#simulation-rate-label").value = `${formatted}s/s`;
  $("#simulation-rate-label").textContent = `${formatted}s/s`;
}
$("#simulation-rate").addEventListener("input", (event) => setRate(Number(event.currentTarget.value)));
$("#lock-button").addEventListener("click", () => { const object = selected(); if (object) { object.locked = !object.locked; object.velocity = [0,0,0]; object.angularVelocity = 0; object.history = []; updateInspector(); } });
$("#delete-object").addEventListener("click", deleteSelected);
$("#close-inspector").addEventListener("click", () => setInspector(false));
$("#selection-summary").addEventListener("click", () => setInspector($("#property-panel").hidden));
$("#property-content").addEventListener("click", (event) => { const plot = event.target.closest("[data-plot]"); if (plot) setPlot(true, plot.dataset.plot); if (event.target.closest("[data-flip-field]")) { settings.magneticDirection *= -1; fieldDirty = true; updateInspector(); } });
$("#property-content").addEventListener("change", (event) => {
  const input = event.target.closest("[data-property]"); if (!input) return;
  const value = Number(input.value); if (!input.reportValidity() || !Number.isFinite(value)) return;
  const object = selected(), property = input.dataset.property;
  if (object) {
    if (property === "massKg") object.massKg = value / Number($("#property-content").dataset.massMultiplier);
    else if (property === "chargeC") object.chargeC = value * 1e-9;
    else if (["x", "z"].includes(property)) object.position[property === "x" ? 0 : 2] = value;
    else if (["vx", "vz"].includes(property)) object.velocity[property === "vx" ? 0 : 2] = value;
    else object[property] = value;
    object.history = []; object.trail = [];
  } else settings[property] = value;
  fieldDirty = true;
});
$("#plot-close").addEventListener("click", () => setPlot(false));
function dialog(title, content) { closeMenus(); $("#dialog-title").textContent = title; $("#dialog-content").innerHTML = content; $("#info-dialog").showModal(); }
$("#plot-edit").addEventListener("click", () => { dialog("编辑图表", '<label>纵轴<select id="plot-measure"><option value="speed">速度</option><option value="energy">动能</option></select></label><p>横轴为最近 5 秒模拟时间。只绘制所选对象实际运行时记录的数据，暂停和拖动不会补造采样。</p>'); $("#plot-measure").value = state.plot; $("#plot-measure").addEventListener("change", (event) => setPlot(true, event.target.value)); });
$("#plot-kind").addEventListener("click", () => $("#plot-edit").click());
$("#plot-series").addEventListener("click", () => { if (state.plotBodyId) selectObject(state.plotBodyId); });
$("#ar-button").addEventListener("click", () => dialog("增强现实", "<p>此浏览器页面尚未接入 Unity 的原生 AR 功能。当前实验使用二维 XZ 平面，屏幕右方为 +X，上方为 +Z。AR 按钮仅显示这项能力说明。</p>"));
$("#about-button").addEventListener("click", () => dialog("电磁实验说明", '<p>电荷场、磁场、洛伦兹力、磁体力和力矩、场线积分均来自独立 Rust WASM 引擎。浏览器以 0.02 秒步长推进平面运动，保留磁场作用时的速度模长。速度、动能和图表来自真实对象状态。</p><p>场线使用 Unity 源码中的淡黄与青色。底图、球体纹理和图标是新绘制的 SVG/CSS。Unity 仓库尚未给出项目美术再分发许可，因此没有复制其纹理、模型或预制体。星云细节与 Unity 原版仍有差别。</p><p>当前没有 Unity 的碰撞/接触、原生 AR、三维刚体或实验保存兼容。质量字段保留 Unity 原始 Rigidbody 数值和 Gram 标签；试验电荷预制体的 5e-6 kg 在界面中显示为 5 µg，求解器仍使用 5e-6 kg。速度与受力箭头只表示 XZ 平面方向，长度已归一化，不代表大小；数值读数仍使用 SI 单位。场线疏密仅作示意，不表示精确通量。</p><p>键盘：Tab 选择工具，更多菜单可聚焦画布。Enter/空格放置，方向键移动元件，Shift + 方向键移动取样点，Delete 删除，Escape 取消。</p>'));
$("#focus-canvas").addEventListener("click", () => { closeMenus(); state.showProbe = true; canvas.focus(); say("画布已聚焦。Enter / 空格放置，方向键移动元件，Shift + 方向键移动取样点。"); });
$("#measure-button").addEventListener("click", () => {
  try { solveFields(); } catch (error) { say(error.message, true); return; }
  const object = selected(), force = object ? forceOnBody(lastResult, object.id, object.position) : null;
  const query = lastResult?.fieldQueries[object ? lastResult.selectedIndex : lastResult.probeIndex];
  const vector = (values) => values?.map((value) => value.toExponential(3)).join(", ") ?? "引擎尚未载入";
  dialog("场与受力读数", `<p class="readout">E (V/m): (${vector(query?.electricFieldVPerM)})</p><p class="readout">B (T): (${vector(query?.magneticFieldTesla)})</p><p class="readout">F (N): (${vector(force?.forceN)})</p><p class="readout">τ (N·m): (${vector(force?.torqueNm)})</p><p>分量顺序为 X、Y、Z。选中对象处的采样已排除其自身场。</p>`);
});
$("#save-experiment").addEventListener("click", () => {
  const href = URL.createObjectURL(new Blob([saveExperiment(state.objects, settings, state.rate)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = href;
  link.download = "electromagnetism.emlab";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 5000);
  closeMenus();
});
const experimentFile = $("#experiment-file");
$("#open-experiment").addEventListener("click", () => { closeMenus(); experimentFile.click(); });
experimentFile.addEventListener("change", async () => {
  const file = experimentFile.files[0];
  experimentFile.value = "";
  if (!file) return;
  let restored;
  try {
    if (file.size > MAX_EXPERIMENT_BYTES) throw new Error("实验文件超过大小限制。");
    restored = readExperiment(await file.text());
  } catch (error) {
    say(error instanceof SyntaxError ? "实验文件无法解析。" : error.message, true);
    return;
  }
  setPaused(true);
  state.objects = restored.objects;
  state.nextId = restored.objects.length + 1;
  state.time = 0;
  laboratory.dataset.simulationTime = "0.00";
  Object.assign(settings, restored.settings);
  for (const [id, key] of [["show-lines", "showLines"], ["show-forces", "showForces"]]) $(`#${id}`).checked = settings[key];
  setRate(restored.rate);
  lastResult = null;
  fieldDirty = true;
  resetCamera(); setPlot(false); selectObject(null); setTray(true);
  if (state.objects.length || settings.electricEnabled || settings.magneticEnabled) ensureEngine().catch(() => {});
  say("已读取 Web 电磁实验。继续模拟前可检查元件与设置。");
});
$("#clear-scene").addEventListener("click", () => { state.objects = []; state.time = 0; settings.electricEnabled = false; settings.magneticEnabled = false; resetCamera(); setPlot(false); selectObject(null); closeMenus(); setTray(true); fieldDirty = true; });
async function example() {
  resetCamera();
  state.objects = [
    createClientObject(1, "negative", [-.81, 0, .21]),
    createClientObject(2, "positive", [.16, 0, .03]),
    createClientObject(3, "magnet", [.03, 0, .56]),
    createClientObject(4, "negative-test", [.012, 0, .055]),
  ];
  state.objects[2].angleDegrees = 180;
  state.objects[2].lengthM = .56;
  state.objects[3].velocity = [-.015, 0, .003];
  state.nextId = 5; state.time = 0;
  setPaused(true);
  setPlot(false); selectObject(null); setTab("electrostatic"); setTray(true);
  closeMenus(); await ensureEngine(); solveFields();
}
$("#example-button").addEventListener("click", () => example().catch(() => {}));
for (const key of ["show-lines", "show-forces"]) $("#" + key).addEventListener("change", (event) => { settings[key === "show-lines" ? "showLines" : "showForces"] = event.target.checked; fieldDirty = true; });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("#info-dialog").open && event.target !== canvas) { closeMenus(); state.activeTool = "select"; syncTools(); selectObject(null); } });
new ResizeObserver(resize).observe(scene);
resize(); requestAnimationFrame(frame);
