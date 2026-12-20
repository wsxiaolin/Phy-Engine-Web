import "./electromagnet.css";
import { initElectromagnetismEngine } from "./electromagnetism/engine.js";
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
const point = ([x, , z]) => [width / 2 + x * scale, height / 2 - z * scale];
const world = (x, y) => [(x - width / 2) / scale, 0, (height / 2 - y) / scale];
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
  const [factor, prefix] = prefixes.find(([factor]) => Math.abs(value) >= factor) ?? prefixes.at(-1);
  return { value: value === 0 ? "0" : Number((value / factor).toPrecision(3)).toString(), unit: `${prefix}${unit}` };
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
function selectObject(id) {
  state.selectedId = id;
  state.activeTool = "select";
  syncTools();
  const show = id != null;
  $("#property-panel").hidden = !show;
  laboratory.classList.toggle("has-inspector", show);
  if (show) setTray(false);
  updateInspector();
  resize();
  fieldDirty = true;
}
function syncTools() { for (const button of document.querySelectorAll("[data-tool]")) button.setAttribute("aria-pressed", String(button.dataset.tool === state.activeTool)); }
async function ensureEngine() {
  if (engine) return engine;
  if (!enginePromise) enginePromise = initElectromagnetismEngine().then((loaded) => { engine = loaded; laboratory.dataset.engine = "ready"; laboratory.dataset.engineVersion = loaded.version; fieldDirty = true; return loaded; }).catch((error) => { enginePromise = null; setPaused(true); laboratory.dataset.engine = "error"; say(`${error.message} 请通过更多菜单重新打开示例以重试。`, true); throw error; });
  return enginePromise;
}
function addObjectAt(type, position) {
  if (type === "uniform-electric" || type === "uniform-magnetic") {
    const key = type === "uniform-electric" ? "electricEnabled" : "magneticEnabled";
    if (settings[key]) say("一次实验中只能存在一个该种元件。");
    settings[key] = true;
    selectObject(type); ensureEngine().catch(() => {}); return true;
  }
  if (state.objects.length >= MAX_OBJECTS) { say(`最多放置 ${MAX_OBJECTS} 个元件。`, true); return false; }
  if (type === "magnet" && state.objects.filter((object) => object.type === "magnet").length >= MAX_MAGNETS) { say(`最多放置 ${MAX_MAGNETS} 个条形磁铁。`, true); return false; }
  const object = createClientObject(state.nextId++, type, position);
  state.objects.push(object);
  selectObject(object.id);
  ensureEngine().catch(() => {});
  return true;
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
    if (MODELS[object.type].kind === "charge" && !MODELS[object.type].test) properties += editRow("电荷强度", "chargeC", Number((object.chargeC * 1e6).toPrecision(8)), "µC", -1, 1);
    if (object.type === "magnet") properties += `${editRow("轴角", "angleDegrees", object.angleDegrees, "°", -360, 360, "any")}<p class="property-hint">N 端沿角度方向；修改角度后会重新计算磁场。</p>`;
    if (object.type === "compass") properties += editRow("指针方向", "angleDegrees", object.angleDegrees, "°", -360, 360, "any");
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
  if (!object) return;
  if ($("#speed-readout")) $("#speed-readout").innerHTML = display(speedFormat(object.locked ? 0 : Math.hypot(...object.velocity)));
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
  button.style.left = `${x}px`; button.style.top = `${y + 28 * uiScale}px`;
  button.innerHTML = icon(object.locked ? "lock" : "unlock");
  button.setAttribute("aria-label", object.locked ? "解锁所选对象" : "锁定所选对象");
  button.setAttribute("aria-pressed", String(object.locked));
}
function resize() {
  uiScale = Math.max(.42, Math.min(innerWidth / 1920, innerHeight / 1200));
  document.documentElement.style.setProperty("--s", String(uiScale));
  const bounds = scene.getBoundingClientRect();
  width = bounds.width; height = bounds.height;
  pixelRatio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * pixelRatio); canvas.height = Math.round(height * pixelRatio);
  scale = Math.min(width / 3, height / 2);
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
    const gradient = ctx.createRadialGradient(x - radius * .28, y - radius * .34, 0, x, y, radius);
    if (positive) {
      gradient.addColorStop(0, "#fff0dc"); gradient.addColorStop(.24, "#ff9a80"); gradient.addColorStop(.68, "#e9564b"); gradient.addColorStop(1, "#bd3b47");
    } else {
      gradient.addColorStop(0, "#e9ffff"); gradient.addColorStop(.24, "#75e8f1"); gradient.addColorStop(.68, "#27b9d8"); gradient.addColorStop(1, "#147e9f");
    }
    ctx.fillStyle = gradient; ctx.shadowBlur = (model.test ? 3 : 13) * uiScale; ctx.shadowColor = positive ? "#ff746a" : "#38dfff";
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
    ctx.save(); ctx.clip(); if (texture.complete && texture.naturalWidth) { ctx.globalCompositeOperation = "soft-light"; ctx.globalAlpha = .42; ctx.drawImage(texture, x - radius, y - radius, radius * 2, radius * 2); } ctx.restore();
    ctx.strokeStyle = "white"; ctx.lineWidth = (model.test ? 2 : 5) * uiScale; ctx.beginPath(); ctx.moveTo(x - radius * .48, y); ctx.lineTo(x + radius * .48, y); if (positive) { ctx.moveTo(x, y - radius * .48); ctx.lineTo(x, y + radius * .48); } ctx.stroke(); ctx.restore();
  } else if (object.type === "magnet") {
    const direction = directionVector(object.angleDegrees);
    const length = object.lengthM * scale;
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.atan2(-direction[2], direction[0]));
    ctx.fillStyle = "#2a6b9b"; ctx.fillRect(-length / 2, -15 * uiScale, length / 2, 30 * uiScale);
    ctx.fillStyle = "#bc2f30"; ctx.fillRect(0, -15 * uiScale, length / 2, 30 * uiScale);
    ctx.restore();
    ctx.fillStyle = "white"; ctx.font = `${24 * uiScale}px Arial`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (const [pole, label] of [[-1, "S"], [1, "N"]]) { const [px, py] = point([object.position[0] + direction[0] * object.lengthM * .42 * pole, 0, object.position[2] + direction[2] * object.lengthM * .42 * pole]); ctx.fillText(label, px, py); }
  } else {
    ctx.save(); ctx.translate(x, y); ctx.fillStyle = "#f4f0e7"; ctx.strokeStyle = "#b4a6a6"; ctx.lineWidth = 4 * uiScale; ctx.beginPath(); ctx.arc(0, 0, 36 * uiScale, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    const [dx, dy] = compassScreenDirection(object.angleDegrees);
    const drawNeedleHalf = (sign, color) => {
      const tipX = dx * sign * 30 * uiScale, tipY = dy * sign * 30 * uiScale;
      const sideX = -dy * 7 * uiScale, sideY = dx * 7 * uiScale;
      ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(tipX, tipY); ctx.lineTo(sideX, sideY); ctx.lineTo(-sideX, -sideY); ctx.closePath(); ctx.fill();
    };
    drawNeedleHalf(1, "#d4383c"); drawNeedleHalf(-1, "#428fc7"); ctx.restore();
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
let dragOrigin = null;
canvas.addEventListener("pointerdown", (event) => {
  closeMenus(); const rect = canvas.getBoundingClientRect(); const x = event.clientX - rect.left, y = event.clientY - rect.top;
  const hit = hitObject(x, y);
  if (hit) { state.draggedId = hit.id; dragOrigin = { x, y, offset: [0,0] }; selectObject(hit.id); const [px, py] = point(hit.position); dragOrigin.offset = [px - x, py - y]; hit.trail = []; canvas.setPointerCapture(event.pointerId); }
  else if (state.activeTool !== "select") addObjectAt(state.activeTool, world(x, y));
  else { state.probe = clampPosition(world(x, y)); if (state.selectedId != null) selectObject(null); else state.showProbe = false; }
  canvas.focus({ preventScroll: true }); event.preventDefault();
});
canvas.addEventListener("pointermove", (event) => {
  const object = state.objects.find((body) => body.id === state.draggedId); if (!object || !dragOrigin) return;
  const rect = canvas.getBoundingClientRect(); object.position = clampPosition(world(event.clientX - rect.left + dragOrigin.offset[0], event.clientY - rect.top + dragOrigin.offset[1])); object.history = []; object.trail = []; fieldDirty = true;
});
function endDrag() { state.draggedId = null; dragOrigin = null; updateInspector(); }
canvas.addEventListener("pointerup", endDrag); canvas.addEventListener("pointercancel", endDrag);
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
for (const button of document.querySelectorAll("[data-tool]")) button.addEventListener("click", () => { const type = button.dataset.tool; if (type.startsWith("uniform-")) addObjectAt(type, [0,0,0]); else { state.activeTool = type; syncTools(); state.showProbe = true; say(`已选择${CLIENT_LABELS[type]}，点场景放置，或按 Tab 聚焦画布后用 Enter 放置。`); } });
for (const id of ["electrostatic", "magnetostatic"]) {
  $(`#${id}-tab`).addEventListener("click", () => setTab(id));
  $(`#${id}-tab`).addEventListener("keydown", (event) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); setTab(event.key === "Home" ? "electrostatic" : event.key === "End" ? "magnetostatic" : id === "electrostatic" ? "magnetostatic" : "electrostatic", true); } });
}
$("#pause-button").addEventListener("click", () => setPaused(!state.paused));
$("#add-button").addEventListener("click", () => { const open = $("#tool-tray").hidden; if (open) selectObject(null); setTray(open); closeMenus(); });
for (const [buttonId, menuId] of [["speed-button", "speed-menu"], ["menu-button", "experiment-menu"]]) $("#" + buttonId).addEventListener("click", () => { const open = $("#" + menuId).hidden; closeMenus(); $("#" + menuId).hidden = !open; $("#" + buttonId).setAttribute("aria-expanded", String(open)); });
$("#simulation-rate").addEventListener("input", () => {
  state.rate = Number($("#simulation-rate").value);
  const formatted = state.rate.toFixed(2).replace(/0+$/, "").replace(/\\.$/, "");
  $("#speed-label").textContent = `${formatted}s/s`;
  $("#speed-button").setAttribute("aria-label", `模拟速度，当前 ${formatted} 秒每秒`);
  $("#simulation-rate-label").value = `${formatted}s/s`;
  $("#simulation-rate-label").textContent = `${formatted}s/s`;
});
$("#lock-button").addEventListener("click", () => { const object = selected(); if (object) { object.locked = !object.locked; object.velocity = [0,0,0]; object.angularVelocity = 0; object.history = []; updateInspector(); } });
$("#delete-object").addEventListener("click", deleteSelected); $("#close-inspector").addEventListener("click", () => selectObject(null));
$("#property-content").addEventListener("click", (event) => { const plot = event.target.closest("[data-plot]"); if (plot) setPlot(true, plot.dataset.plot); if (event.target.closest("[data-flip-field]")) { settings.magneticDirection *= -1; fieldDirty = true; updateInspector(); } });
$("#property-content").addEventListener("change", (event) => {
  const input = event.target.closest("[data-property]"); if (!input) return;
  const value = Number(input.value); if (!input.reportValidity() || !Number.isFinite(value)) return;
  const object = selected(), property = input.dataset.property;
  if (object) {
    if (property === "massKg") object.massKg = value / Number($("#property-content").dataset.massMultiplier);
    else if (property === "chargeC") object.chargeC = value * 1e-6;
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
$("#clear-scene").addEventListener("click", () => { state.objects = []; state.time = 0; settings.electricEnabled = false; settings.magneticEnabled = false; setPlot(false); selectObject(null); closeMenus(); setTray(true); fieldDirty = true; });
async function example() {
  state.objects = [createClientObject(1, "negative", [-.345,0,0]), createClientObject(2, "magnet", [-.11,0,-.06]), createClientObject(3, "negative-test", [.728,0,.11])];
  state.objects[2].velocity = [.0134, 0, 0]; state.nextId = 4; state.time = 0;
  selectObject(3); setPlot(true, "speed"); closeMenus(); await ensureEngine(); solveFields();
}
$("#example-button").addEventListener("click", () => example().catch(() => {}));
for (const key of ["show-lines", "show-forces"]) $("#" + key).addEventListener("change", (event) => { settings[key === "show-lines" ? "showLines" : "showForces"] = event.target.checked; fieldDirty = true; });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("#info-dialog").open && event.target !== canvas) { closeMenus(); state.activeTool = "select"; syncTools(); selectObject(null); } });
new ResizeObserver(resize).observe(scene);
resize(); requestAnimationFrame(frame);
