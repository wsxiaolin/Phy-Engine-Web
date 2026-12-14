import "./electromagnet.css";
import { initElectromagnetismEngine } from "./electromagnetism/engine.js";
import { canvasKeyAction } from "./electromagnetism/canvas-keyboard.js";
import { MAX_MAGNETS, MAX_OBJECTS, MODELS, buildRequest, clampPosition, createObject, createViewport, directionVector } from "./electromagnetism/scene.js";

const canvas = document.querySelector("#field-canvas");
const ctx = canvas.getContext("2d", { alpha: false });
const status = document.querySelector("#status");
const startButton = document.querySelector("#start-engine");
const objectList = document.querySelector("#object-list");
const objectFields = document.querySelector("#charge-fields");
const chargeDescription = document.querySelector("#charge-description");
const chargeForm = document.querySelector("#charge-form");
const probeReadout = document.querySelector("#probe-readout");
const selectedReadout = document.querySelector("#selected-readout");
const positionLabel = document.querySelector("#probe-position");

let objects = [
  createObject(1, "positive", [-0.78, 0, 0]),
  createObject(2, "negative", [0.78, 0, 0]),
  createObject(3, "positive-test", [0, 0, 0.64]),
  createObject(4, "magnet", [0.18, 0, -0.38]),
  createObject(5, "compass", [-0.92, 0, -0.62]),
];
objects[4].angleDegrees = 0;
let nextObjectId = 6;
let selectedId = 5;
let activeTool = "select";
let probePosition = [0, 0, 0];
let viewport = createViewport(720, 480);
let engine = null;
let lastResult = null;
let solveTimer = 0;
let solveRevision = 0;
let draggingId = null;
let cssWidth = 720;
let cssHeight = 480;
let pixelRatio = 1;

function currentSettings() {
  return {
    quality: document.querySelector("#quality").value,
    integrator: document.querySelector("#integrator").value,
    electricEnabled: document.querySelector("#uniform-e").checked,
    electricStrength: Number(document.querySelector("#electric-strength").value),
    electricAngle: Number(document.querySelector("#electric-angle").value),
    magneticEnabled: document.querySelector("#uniform-b").checked,
    magneticStrength: Number(document.querySelector("#magnetic-strength").value),
    magneticDirection: Number(document.querySelector("#magnetic-direction").value),
    showElectric: document.querySelector("#show-electric").checked,
    showMagnetic: document.querySelector("#show-magnetic").checked,
    showLines: document.querySelector("#show-lines").checked,
    showForces: document.querySelector("#show-forces").checked,
  };
}

function say(message, isError = false) {
  status.textContent = message;
  status.dataset.error = isError ? "true" : "false";
}

function formatNumber(value) {
  return Number.isFinite(value) ? value.toExponential(3) : "—";
}

function formatVector(vector, unit) {
  return `(${vector.map(formatNumber).join(", ")}) ${unit}`;
}

function setReadout(element, rows) {
  element.replaceChildren(...rows.flatMap(([label, value]) => {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    return [term, detail];
  }));
}

function selectedObject() {
  return objects.find((charge) => charge.id === selectedId) ?? null;
}

function updateObjectControls() {
  const current = selectedObject();
  objectList.replaceChildren(new Option("未选择", ""));
  for (const object of objects) {
    const option = new Option(`${MODELS[object.type].label} #${object.id}`, String(object.id));
    option.selected = object.id === selectedId;
    objectList.add(option);
  }
  objectList.value = current ? String(current.id) : "";
  objectFields.disabled = !current;
  for (const [id, kind] of [["charge-editor", "charge"], ["magnet-editor", "barMagnet"], ["compass-editor", "compass"]]) {
    const editor = document.querySelector(`#${id}`);
    const enabled = Boolean(current && MODELS[current.type].kind === kind);
    editor.hidden = !enabled;
    for (const input of editor.querySelectorAll("input")) input.disabled = !enabled;
  }
  if (!current) {
    chargeDescription.textContent = "选择对象查看 SI 数值和引擎计算结果。";
    return;
  }
  const model = MODELS[current.type];
  chargeDescription.textContent = model.kind === "charge"
    ? `${model.label} · q = ${formatNumber(model.chargeC)} C · ID ${current.id}`
    : `${model.label} · θ = ${current.angleDegrees.toFixed(1)}° · m = ${formatNumber(current.strengthAm2)} A·m²`;
  document.querySelector("#charge-x").value = current.position[0];
  document.querySelector("#charge-z").value = current.position[2];
  if (model.kind === "charge") {
    document.querySelector("#velocity-x").value = current.velocity[0];
    document.querySelector("#velocity-z").value = current.velocity[2];
  } else if (model.kind === "barMagnet") {
    document.querySelector("#magnet-angle").value = current.angleDegrees;
    document.querySelector("#magnet-length").value = current.lengthM;
    document.querySelector("#magnet-strength").value = current.strengthAm2;
  } else {
    document.querySelector("#compass-angle").value = current.angleDegrees;
    document.querySelector("#compass-strength").value = current.strengthAm2;
  }
}

function toCanvas(point) {
  return viewport.toCanvas(point);
}

function drawGrid() {
  const { width, height } = { width: cssWidth, height: cssHeight };
  ctx.fillStyle = "#0c1728";
  ctx.fillRect(0, 0, width, height);
  const left = viewport.toWorld(0, 0)[0];
  const right = viewport.toWorld(width, 0)[0];
  const top = viewport.toWorld(0, 0)[2];
  const bottom = viewport.toWorld(0, height)[2];
  const firstX = Math.ceil(left * 2) / 2;
  const lastX = Math.floor(right * 2) / 2;
  const firstZ = Math.ceil(bottom * 2) / 2;
  const lastZ = Math.floor(top * 2) / 2;
  ctx.lineWidth = 1;
  for (let x = firstX; x <= lastX; x += 0.5) {
    const [px] = toCanvas([x, 0, 0]);
    ctx.strokeStyle = Math.abs(x - Math.round(x)) < 1e-6 ? "#20334d" : "#172840";
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, height); ctx.stroke();
    if (Math.abs(x - Math.round(x)) < 1e-6) {
      ctx.fillStyle = "#7890ad"; ctx.font = "11px ui-monospace,monospace";
      ctx.fillText(`${x} m`, px + 4, Math.max(14, height / 2 + 15));
    }
  }
  for (let z = firstZ; z <= lastZ; z += 0.5) {
    const [, py] = toCanvas([0, 0, z]);
    ctx.strokeStyle = Math.abs(z - Math.round(z)) < 1e-6 ? "#20334d" : "#172840";
    ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(width, py); ctx.stroke();
    if (Math.abs(z - Math.round(z)) < 1e-6 && z !== 0) {
      ctx.fillStyle = "#7890ad"; ctx.font = "11px ui-monospace,monospace";
      ctx.fillText(`${z} m`, Math.max(4, width / 2 + 5), py - 4);
    }
  }
  const [originX, originY] = toCanvas([0, 0, 0]);
  ctx.strokeStyle = "#627a99"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(0, originY); ctx.lineTo(width, originY); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(originX, 0); ctx.lineTo(originX, height); ctx.stroke();
  ctx.fillStyle = "#a6b8d0"; ctx.font = "12px system-ui";
  ctx.fillText("+X", width - 28, originY - 8);
  ctx.fillText("+Z", originX + 7, 16);
}

function drawArrow(point, vector, color, maxMagnitude, minimumLength = 5, maximumLength = 18) {
  const magnitude = Math.hypot(vector[0], vector[1]);
  if (!(magnitude > 0) || !Number.isFinite(magnitude)) return;
  const [x, y] = toCanvas(point);
  const length = minimumLength + (maximumLength - minimumLength)
    * Math.sqrt(Math.min(1, magnitude / Math.max(maxMagnitude, 1e-300)));
  const ux = vector[0] / magnitude;
  const uy = -vector[1] / magnitude;
  const tailX = x - ux * length * 0.5;
  const tailY = y - uy * length * 0.5;
  const tipX = x + ux * length * 0.5;
  const tipY = y + uy * length * 0.5;
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.moveTo(tailX, tailY); ctx.lineTo(tipX, tipY); ctx.stroke();
  const head = 4;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - ux * head - uy * head * 0.62, tipY - uy * head + ux * head * 0.62);
  ctx.lineTo(tipX - ux * head + uy * head * 0.62, tipY - uy * head - ux * head * 0.62);
  ctx.closePath(); ctx.fill();
}

function drawMagneticNormal(point, value, maxMagnitude) {
  if (Math.abs(value) < 1e-30) return;
  const [x, y] = toCanvas(point);
  const radius = 2.5 + 2 * Math.sqrt(Math.min(1, Math.abs(value) / Math.max(maxMagnitude, 1e-300)));
  ctx.strokeStyle = "#c0a7ff"; ctx.fillStyle = "#c0a7ff"; ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(x, y, radius + 2, 0, Math.PI * 2); ctx.stroke();
  if (value < 0) {
    ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill(); // -Y points out of the screen.
  } else {
    ctx.beginPath(); ctx.moveTo(x - 2, y - 2); ctx.lineTo(x + 2, y + 2);
    ctx.moveTo(x + 2, y - 2); ctx.lineTo(x - 2, y + 2); ctx.stroke();
  }
}

function drawFieldLines(fieldLines, settings) {
  for (const line of fieldLines) {
    if (line.field === "electric" && !settings.showElectric) continue;
    if (line.field === "magnetic" && !settings.showMagnetic) continue;
    if (!Array.isArray(line.points) || line.points.length < 2) continue;
    // Purely normal field lines project to a point; a magnet's XZ trace remains a polyline.
    const first = line.points[0];
    const projectedExtent = Math.max(...line.points.map((point) => Math.hypot(point[0] - first[0], point[2] - first[2])));
    if (line.field === "magnetic" && projectedExtent * viewport.scale < 2) {
      const last = line.points.at(-1);
      const normal = (last[1] - first[1]) * Math.sign(line.direction || 1);
      drawMagneticNormal(first, normal, Math.abs(normal));
      continue;
    }
    const color = line.field === "electric" ? "#58aaff" : "#b59aff";
    ctx.strokeStyle = color; ctx.globalAlpha = 0.58;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    line.points.forEach((point, index) => {
      const [x, y] = toCanvas(point);
      if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    const point = line.points[Math.floor(line.points.length * 0.62)];
    const next = line.points[Math.min(line.points.length - 1, Math.floor(line.points.length * 0.62) + 1)];
    if (point && next) {
      const [x1, y1] = toCanvas(point); const [x2, y2] = toCanvas(next);
      const dx = x2 - x1; const dy = y2 - y1; const length = Math.hypot(dx, dy);
      if (length > 1.5) {
        const direction = Math.sign(line.direction || 1);
        const ux = dx / length * direction; const uy = dy / length * direction;
        ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - ux * 6 + uy * 3, y2 - uy * 6 - ux * 3);
        ctx.lineTo(x2 - ux * 6 - uy * 3, y2 - uy * 6 + ux * 3);
        ctx.closePath(); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
}

function drawFieldVectors(result, settings) {
  if (!result) return;
  const queries = result.fieldQueries.slice(0, result.gridCount);
  let maxE = 0; let maxB = 0;
  for (const query of queries) {
    maxE = Math.max(maxE, Math.hypot(query.electricFieldVPerM[0], query.electricFieldVPerM[2]));
    maxB = Math.max(maxB, Math.hypot(...query.magneticFieldTesla));
  }
  if (settings.showElectric) {
    for (const query of queries) {
      drawArrow(query.position, [query.electricFieldVPerM[0], query.electricFieldVPerM[2]],
        "#80c7ff", maxE);
    }
  }
  if (settings.showMagnetic) {
    for (const query of queries) {
      const field = query.magneticFieldTesla;
      drawArrow(query.position, [field[0], field[2]], "#c0a7ff", maxB, 4, 14);
      drawMagneticNormal(query.position, field[1], maxB);
    }
  }
}

function forceFor(id) {
  const samples = lastResult?.forces.filter((force) => force.bodyId === id) ?? [];
  if (!samples.length) return null;
  // A bar magnet produces one engine sample per segment; group by bodyId, never segment ID.
  return samples.reduce((total, force) => ({
    valid: total.valid && force.valid,
    forceN: total.forceN.map((value, axis) => value + force.forceN[axis]),
    torqueNm: total.torqueNm.map((value, axis) => value + force.torqueNm[axis]),
  }), { valid: true, forceN: [0, 0, 0], torqueNm: [0, 0, 0] });
}

function drawTorque(object, value) {
  if (Math.abs(value) < 1e-30) return;
  const [x, y] = toCanvas(object.position);
  const radius = object.type === "compass" ? 27 : 31;
  const sign = Math.sign(value); // +Y points into the screen, hence clockwise.
  const start = -Math.PI * 0.82;
  const end = start + sign * Math.PI * 1.35;
  ctx.strokeStyle = "#ffc76d"; ctx.fillStyle = "#ffc76d"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(x, y, radius, start, end, sign < 0); ctx.stroke();
  const tipX = x + Math.cos(end) * radius;
  const tipY = y + Math.sin(end) * radius;
  const tx = -Math.sin(end) * sign; const ty = Math.cos(end) * sign;
  ctx.beginPath(); ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - tx * 7 - ty * 3, tipY - ty * 7 + tx * 3);
  ctx.lineTo(tipX - tx * 7 + ty * 3, tipY - ty * 7 - tx * 3);
  ctx.closePath(); ctx.fill();
}

function drawMagneticObject(object) {
  const [x, y] = toCanvas(object.position);
  const direction = directionVector(object.angleDegrees);
  const rotation = Math.atan2(-direction[2], direction[0]);
  ctx.save(); ctx.translate(x, y);
  const selected = object.id === selectedId;
  if (object.type === "magnet") {
    ctx.rotate(rotation);
    const length = Math.max(20, object.lengthM * viewport.scale);
    ctx.fillStyle = "#2b5b97"; ctx.fillRect(-length / 2, -9, length / 2, 18);
    ctx.fillStyle = "#a7454a"; ctx.fillRect(0, -9, length / 2, 18);
    ctx.strokeStyle = selected ? "#fff2a4" : "#ccdaeb"; ctx.lineWidth = selected ? 3 : 1.5;
    ctx.strokeRect(-length / 2, -9, length, 18);
    ctx.fillStyle = "#fff"; ctx.font = "bold 10px system-ui"; ctx.textAlign = "center";
    ctx.fillText("S", -length / 4, 3); ctx.fillText("N", length / 4, 3);
  } else {
    ctx.fillStyle = "#132f40"; ctx.strokeStyle = selected ? "#fff2a4" : "#8acbd0";
    ctx.lineWidth = selected ? 3 : 1.5;
    ctx.beginPath(); ctx.arc(0, 0, 18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.rotate(rotation);
    ctx.fillStyle = "#ee8d8d"; ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(0, -5); ctx.lineTo(0, 5); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#81b6ed"; ctx.beginPath(); ctx.moveTo(-16, 0); ctx.lineTo(0, -5); ctx.lineTo(0, 5); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  ctx.fillStyle = "#c7dae9"; ctx.font = "10px ui-monospace,monospace";
  ctx.fillText(`#${object.id} ${object.angleDegrees.toFixed(0)}°`, x + 20, y - 18);
}

function drawObjects(settings) {
  const maxForce = Math.max(0, ...objects.map((charge) => {
    const force = forceFor(charge.id);
    return force?.valid ? Math.hypot(force.forceN[0], force.forceN[2]) : 0;
  }));
  if (settings.showForces) {
    for (const charge of objects) {
      const model = MODELS[charge.type];
      if (!model.test && charge.id !== selectedId && charge.type !== "compass") continue;
      const force = forceFor(charge.id);
      if (force?.valid) {
        drawTorque(charge, force.torqueNm[1]);
        const magnitude = Math.hypot(force.forceN[0], force.forceN[2]);
        if (magnitude > 0) {
          const offset = (model.test ? 32 : 35) / viewport.scale;
          const anchor = [charge.position[0] + force.forceN[0] / magnitude * offset, 0,
            charge.position[2] + force.forceN[2] / magnitude * offset];
          drawArrow(anchor, [force.forceN[0], force.forceN[2]], "#ffc76d", maxForce, 30, 36);
        }
      }
    }
  }
  for (const charge of objects) {
    const model = MODELS[charge.type];
    if (model.kind !== "charge") { drawMagneticObject(charge); continue; }
    const [x, y] = toCanvas(charge.position);
    const radius = model.test ? 11 : 14;
    ctx.fillStyle = model.test ? "#203345" : (model.chargeC > 0 ? "#7a2e3d" : "#294c7c");
    ctx.strokeStyle = charge.id === selectedId ? "#fff2a4" : (model.chargeC > 0 ? "#ff938e" : "#80bcff");
    ctx.lineWidth = charge.id === selectedId ? 3 : 2;
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (model.test) {
      ctx.strokeStyle = "#93ddf3"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(x, y, radius - 4, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.fillStyle = "#f6f8fc"; ctx.font = "bold 14px system-ui";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(model.symbol, x, y);
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#d5e2f2"; ctx.font = "10px ui-monospace,monospace";
    ctx.fillText(`#${charge.id}`, x + radius + 4, y - radius + 2);
  }
}

function renderReadouts(result) {
  const query = result?.fieldQueries[result.probeIndex];
  positionLabel.textContent = `(${probePosition[0].toFixed(2)}, ${probePosition[2].toFixed(2)}) m`;
  setReadout(probeReadout, [
    ["E / (V/m) [X,Y,Z]", query ? formatVector(query.electricFieldVPerM, "V/m") : (engine ? "计算中" : "启动后显示")],
    ["B / T [X,Y,Z]", query ? formatVector(query.magneticFieldTesla, "T") : (engine ? "计算中" : "启动后显示")],
  ]);
  const object = selectedObject();
  if (!object) {
    setReadout(selectedReadout, [["对象", "选择对象后显示"], ["F / N", "—"], ["τ / (N·m)", "—"]]);
    return;
  }
  const model = MODELS[object.type];
  const external = result?.selectedIndex == null ? null : result.fieldQueries[result.selectedIndex];
  const force = forceFor(object.id);
  const rows = [
    ["对象", `${model.label} #${object.id}`],
    ["E / (V/m) [X,Y,Z]", external ? formatVector(external.electricFieldVPerM, "V/m") : "计算中"],
    ["B / T [X,Y,Z]", external ? formatVector(external.magneticFieldTesla, "T") : "计算中"],
    ["F / N [X,Y,Z]", force?.valid ? formatVector(force.forceN, "N") : (result ? "无效或未定义" : "计算中")],
    ["τ / (N·m) [X,Y,Z]", force?.valid ? formatVector(force.torqueNm, "N·m") : (result ? "无效或未定义" : "计算中")],
  ];
  if (object.type === "compass") rows.push(["针向", `${object.angleDegrees.toFixed(1)}°`]);
  setReadout(selectedReadout, rows);
}

function render() {
  if (!ctx) return;
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  drawGrid();
  const settings = currentSettings();
  if (settings.showLines) drawFieldLines(lastResult?.fieldLines ?? [], settings);
  drawFieldVectors(lastResult, settings);
  drawObjects(settings);
  const [x, y] = toCanvas(probePosition);
  ctx.strokeStyle = "#fff0a8"; ctx.fillStyle = "#fff0a8"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(x, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.lineTo(x - 7, y); ctx.closePath(); ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, 1.4, 0, Math.PI * 2); ctx.fill();
  renderReadouts(lastResult);
}

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  cssWidth = rect.width; cssHeight = rect.height;
  pixelRatio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(cssWidth * pixelRatio);
  canvas.height = Math.round(cssHeight * pixelRatio);
  viewport = createViewport(cssWidth, cssHeight);
  render();
}

function queuePhysics() {
  // Never label an old sample with a newly selected charge or probe position.
  lastResult = null;
  render();
  clearTimeout(solveTimer);
  if (!engine) return;
  for (const input of document.querySelectorAll('#uniform-e-fields input:enabled, #uniform-b-fields input:enabled')) {
    if (!input.reportValidity()) { say("均匀场参数无效，请使用提示范围内的有限数值。", true); return; }
  }
  const revision = ++solveRevision;
  say("场景已更新，正在通过 Rust WASM 计算…");
  solveTimer = window.setTimeout(() => {
    try {
      const built = buildRequest(objects, currentSettings(), probePosition, selectedId);
      const result = engine.calculate(built.request);
      if (revision !== solveRevision) return;
      lastResult = { ...result, gridCount: built.gridCount, probeIndex: built.probeIndex,
        selectedIndex: built.selectedIndex };
      say(`引擎 ${engine.version} · ${built.gridCount} 个场采样 · ${result.fieldLines.length} 条场线`);
      render();
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), true);
    }
  }, 120);
}

async function startEngine() {
  if (engine) return;
  startButton.disabled = true;
  say("正在按需载入独立电磁 WASM…");
  try {
    engine = await initElectromagnetismEngine();
    startButton.textContent = `电磁引擎 ${engine.version} 已启动`;
    queuePhysics();
  } catch (error) {
    startButton.disabled = false;
    say(`${error instanceof Error ? error.message : String(error)} 请检查同步资源是否已安装。`, true);
  }
}

function selectObject(id) {
  selectedId = id == null ? null : Number(id);
  updateObjectControls();
  queuePhysics();
}

function syncToolButtons() {
  for (const button of document.querySelectorAll("[data-tool]")) {
    button.setAttribute("aria-pressed", String(button.dataset.tool === activeTool));
  }
}

function addObjectAt(type, position) {
  if (objects.length >= MAX_OBJECTS) { say(`最多放置 ${MAX_OBJECTS} 个对象。`, true); return false; }
  if (type === "magnet" && objects.filter((object) => object.type === "magnet").length >= MAX_MAGNETS) {
    say(`最多放置 ${MAX_MAGNETS} 个条形磁铁。`, true); return false;
  }
  const created = createObject(nextObjectId++, type, position);
  objects.push(created);
  activeTool = "select";
  syncToolButtons();
  selectObject(created.id);
  return true;
}

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function hitObject(x, y) {
  let nearest = null; let distance = Infinity;
  for (const object of objects) {
    const [cx, cy] = toCanvas(object.position);
    let candidate;
    if (MODELS[object.type].kind === "charge") {
      candidate = Math.hypot(cx - x, cy - y);
      if (candidate > 24) continue;
    } else if (object.type === "compass") {
      candidate = Math.hypot(cx - x, cy - y);
      if (candidate > 23) continue;
    } else {
      const direction = directionVector(object.angleDegrees);
      const [ex, ey] = toCanvas([object.position[0] + direction[0] * object.lengthM / 2, 0,
        object.position[2] + direction[2] * object.lengthM / 2]);
      const [sx, sy] = toCanvas([object.position[0] - direction[0] * object.lengthM / 2, 0,
        object.position[2] - direction[2] * object.lengthM / 2]);
      const dx = ex - sx; const dy = ey - sy;
      const t = Math.max(0, Math.min(1, ((x - sx) * dx + (y - sy) * dy) / (dx * dx + dy * dy)));
      candidate = Math.hypot(x - sx - t * dx, y - sy - t * dy);
      if (candidate > 19) continue;
    }
    if (candidate < distance) { nearest = object; distance = candidate; }
  }
  return nearest;
}

canvas.addEventListener("pointerdown", (event) => {
  const point = pointerPosition(event);
  const hit = hitObject(point.x, point.y);
  if (hit) {
    selectObject(hit.id);
    draggingId = hit.id;
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({ preventScroll: true });
  } else if (activeTool !== "select") {
    addObjectAt(activeTool, viewport.toWorld(point.x, point.y));
    canvas.focus({ preventScroll: true });
  } else {
    probePosition = clampPosition(viewport.toWorld(point.x, point.y));
    queuePhysics();
    canvas.focus({ preventScroll: true });
  }
  event.preventDefault();
});

canvas.addEventListener("pointermove", (event) => {
  if (draggingId == null) return;
  const point = pointerPosition(event);
  const charge = objects.find((entry) => entry.id === draggingId);
  if (!charge) return;
  charge.position = clampPosition(viewport.toWorld(point.x, point.y));
  updateObjectControls();
  queuePhysics();
});

function endDrag() { draggingId = null; }
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

for (const button of document.querySelectorAll("[data-tool]")) {
  button.addEventListener("click", () => {
    activeTool = button.dataset.tool;
    syncToolButtons();
    say(activeTool === "select" ? "方向键移动所选对象，Shift + 方向键移动取样点。" : `已选择${MODELS[activeTool].label}；点画布放置，或点「键盘操作画布」后按 Enter / 空格在取样点放置。`);
  });
}

objectList.addEventListener("change", () => selectObject(objectList.value === "" ? null : objectList.value));
chargeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const object = selectedObject();
  if (!object || !chargeForm.reportValidity()) return;
  object.position = clampPosition([Number(document.querySelector("#charge-x").value), 0,
    Number(document.querySelector("#charge-z").value)]);
  if (MODELS[object.type].kind === "charge") {
    object.velocity = [Number(document.querySelector("#velocity-x").value), 0,
      Number(document.querySelector("#velocity-z").value)];
  } else if (object.type === "magnet") {
    object.angleDegrees = Number(document.querySelector("#magnet-angle").value);
    object.lengthM = Number(document.querySelector("#magnet-length").value);
    object.strengthAm2 = Number(document.querySelector("#magnet-strength").value);
  } else {
    object.angleDegrees = Number(document.querySelector("#compass-angle").value);
    object.strengthAm2 = Number(document.querySelector("#compass-strength").value);
  }
  updateObjectControls();
  queuePhysics();
});

document.querySelector("#delete-object").addEventListener("click", () => {
  if (!selectedObject()) return;
  objects = objects.filter((charge) => charge.id !== selectedId);
  selectedId = null;
  updateObjectControls();
  queuePhysics();
});
document.querySelector("#clear-scene").addEventListener("click", () => {
  objects = []; selectedId = null; updateObjectControls(); queuePhysics();
});
document.querySelector("#reset-scene").addEventListener("click", () => {
  objects = [createObject(nextObjectId++, "positive", [-0.78, 0, 0]),
    createObject(nextObjectId++, "negative", [0.78, 0, 0]),
    createObject(nextObjectId++, "positive-test", [0, 0, 0.64]),
    createObject(nextObjectId++, "magnet", [0.18, 0, -0.38]),
    createObject(nextObjectId++, "compass", [-0.92, 0, -0.62])];
  selectedId = objects[4].id; updateObjectControls(); queuePhysics();
});

document.querySelector("#start-engine").addEventListener("click", startEngine);
for (const id of ["uniform-e", "uniform-b"]) {
  document.querySelector(`#${id}`).addEventListener("change", () => {
    document.querySelector(`#${id}-fields`).disabled = !document.querySelector(`#${id}`).checked;
    queuePhysics();
  });
}
for (const selector of ["#electric-strength", "#electric-angle", "#magnetic-strength", "#magnetic-direction", "#quality", "#integrator"]) {
  document.querySelector(selector).addEventListener("change", queuePhysics);
}
for (const selector of ["#show-electric", "#show-magnetic", "#show-lines", "#show-forces"]) {
  document.querySelector(selector).addEventListener("change", () => {
    if (selector === "#show-forces") render(); else queuePhysics();
  });
}

document.querySelector("#focus-canvas").addEventListener("click", () => {
  canvas.focus();
  say(activeTool === "select"
    ? "画布已聚焦；Shift + 方向键移动取样点，方向键移动所选对象。"
    : `画布已聚焦；Shift + 方向键移动取样点，Enter / 空格放置${MODELS[activeTool].label}。`);
});

canvas.addEventListener("keydown", (event) => {
  if (event.target !== canvas || event.ctrlKey || event.metaKey || event.altKey) return;
  const action = canvasKeyAction({ key: event.key, shiftKey: event.shiftKey,
    activeTool, hasSelection: Boolean(selectedObject()) });
  if (!action) return;
  event.preventDefault();
  if (action.type === "cancel-placement") {
    activeTool = "select";
    syncToolButtons();
    say("已取消放置；Shift + 方向键仍可移动取样点。");
  } else if (action.type === "delete-object") {
    document.querySelector("#delete-object").click();
  } else if (action.type === "place-object") {
    if (!event.repeat) addObjectAt(action.objectType, probePosition);
  } else if (action.type === "move-probe") {
    probePosition = clampPosition([probePosition[0] + action.delta[0], 0,
      probePosition[2] + action.delta[1]]);
    queuePhysics();
  } else if (action.type === "move-object") {
    const object = selectedObject();
    object.position = clampPosition([object.position[0] + action.delta[0], 0,
      object.position[2] + action.delta[1]]);
    updateObjectControls();
    queuePhysics();
  }
});

new ResizeObserver(resizeCanvas).observe(canvas);
updateObjectControls();
resizeCanvas();
setReadout(probeReadout, [["E / (V/m)", "点击启动后显示"], ["B / T", "点击启动后显示"]]);
setReadout(selectedReadout, [["F / N", "选择电荷后显示"]]);
