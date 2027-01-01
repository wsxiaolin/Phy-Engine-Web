import * as THREE from "three";
import { displayByteValue, formatDisplayByte } from "./byte-adapter.js";

const modes = [["DEC", "decimal"], ["BIN", "binary"], ["HEX", "hex"], ["ASCII", "ascii"]];
const ledGeometry = new THREE.SphereGeometry(0.0037, 12, 8);
const labelGeometry = new THREE.PlaneGeometry(0.011, 0.013);
const panelGeometry = new THREE.PlaneGeometry(0.088, 0.031);
const inputPanelGeometry = new THREE.PlaneGeometry(0.078, 0.029);

// The eight number labels and two lamp colours are shared by all boards.
// Only the value texture changes. Never recolour a cloned GLB's shared material.
const labels = [];
const lamps = new Map();

function canvasMap(width, height, paint) {
  let canvas;
  if (typeof document !== "undefined") {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
  } else if (typeof OffscreenCanvas !== "undefined") {
    canvas = new OffscreenCanvas(width, height);
  } else return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  paint?.(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function labelMaterial(index) {
  if (!labels[index]) {
    const map = canvasMap(88, 104, (ctx) => {
      ctx.font = "bold 86px sans-serif";
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillStyle = "#fff9e8";
      ctx.fillText(String(index + 1), 44, 56);
    });
    labels[index] = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false });
  }
  return labels[index];
}

function lampMaterials(input) {
  if (!lamps.has(input)) {
    const color = input ? 0x36f79b : 0xffb331;
    const map = canvasMap(64, 64, (ctx) => {
      const fade = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      fade.addColorStop(0, "#ffffffff");
      fade.addColorStop(0.42, "#ffffff99");
      fade.addColorStop(1, "#ffffff00");
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, 64, 64);
    });
    lamps.set(input, {
      off: new THREE.MeshStandardMaterial({ color: input ? 0x183829 : 0x402913, roughness: 0.38 }),
      on: new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.3 }),
      glow: new THREE.SpriteMaterial({ color, map, opacity: 0.7, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false }),
    });
  }
  return lamps.get(input);
}

function visual(object, name, x, y, z) {
  object.name = name;
  object.raycast = () => {};
  object.position.set(x, y, z);
  if (object.geometry?.type === "PlaneGeometry") object.rotation.x = -Math.PI / 2;
  return object;
}

function buildBoard(group, input) {
  const overlay = new THREE.Group();
  overlay.name = "byteBoardOverlay";
  const texture = canvasMap(640, 224);
  const material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
  // GLB top surfaces: base 19.89 mm, display glass 20.70 mm. The input
  // readout sits in the free strip beyond the raised chip (ends at z=25 mm).
  const panel = visual(new THREE.Mesh(input ? inputPanelGeometry : panelGeometry, material),
    "byteBoardReadout", 0, input ? 0.0202 : 0.021, input ? 0.046 : 0);
  const state = { overlay, input, leds: [], labels: [], readout: { mesh: panel, texture } };
  overlay.add(panel);
  const lights = lampMaterials(input);
  for (let i = 0; i < 8; i++) {
    const pin = group.userData.pinLocal?.[i];
    const x = pin?.x ?? (i < 4 ? -0.06 : 0.06);
    const z = pin?.z ?? [-0.07, -0.023, 0.023, 0.07][i % 4];
    // Put a lamp beside each jack, not over its opening. pinLocal.y measures
    // the tip of the post and must not determine the height of the silkscreen.
    const sign = Math.sign(x);
    const lampX = x - sign * 0.012;
    const mesh = visual(new THREE.Mesh(ledGeometry, lights.off), `byteBoardTerminalLed${i}`, lampX, 0.021, z);
    const glow = visual(new THREE.Sprite(lights.glow), `byteBoardTerminalGlow${i}`, lampX, 0.024, z);
    glow.scale.setScalar(0.019);
    const label = visual(new THREE.Mesh(labelGeometry, labelMaterial(i)), `byteBoardBitLabel${i}`,
      x - sign * 0.020, 0.0202, z);
    state.leds.push({ bitIndex: i, mesh, glow });
    state.labels.push({ bitIndex: i, text: String(i + 1), mesh: label });
    overlay.add(mesh, glow, label);
  }
  group.add(overlay);
  group.userData.byteBoard = state;
  state.dispose = () => {
    group.removeEventListener("removed", state.dispose);
    group.remove(overlay);
    texture?.dispose();
    material.dispose();
    group.userData.byteBoard = null;
  };
  group.addEventListener("removed", state.dispose);
  return state;
}

function paintReadout({ texture, text, mode }, input) {
  if (!texture) return;
  const ctx = texture.image.getContext("2d");
  ctx.fillStyle = input ? "#102521" : "#1b1811";
  ctx.fillRect(0, 0, 640, 224);
  ctx.strokeStyle = ctx.fillStyle = input ? "#67e4b4" : "#ffc34d";
  ctx.lineWidth = 7;
  ctx.strokeRect(4, 4, 632, 216);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 44px sans-serif";
  ctx.fillText(mode, 320, 42);
  ctx.fillStyle = input ? "#e4fff1" : "#fff2c9";
  ctx.font = `bold ${text.length > 4 ? 114 : 144}px monospace`;
  ctx.fillText(text, 320, 146, 595);
  texture.needsUpdate = true;
}

export function syncByteBoard(el, group) {
  const input = el?.modelId === "8bit Input";
  if (!group || (!input && el?.modelId !== "8bit Display")) return null;
  const previous = group.userData.byteBoard;
  if (previous && previous.input !== input) previous.dispose();
  const state = group.userData.byteBoard ?? buildBoard(group, input);
  const source = input ? el.properties : el.statistics;
  const value = displayByteValue(source);
  const [mode, field] = modes[input ? 0 : Number(el.properties?.状态)] ?? modes[0];
  if (state.value === value && state.mode === mode) return state;
  state.value = value;
  state.mode = mode;
  const format = formatDisplayByte(source);
  Object.assign(state.readout, { mode, value, format, text: format[field] });
  paintReadout(state.readout, input);
  const materials = lampMaterials(input);
  for (const led of state.leds) {
    led.value = (value >> led.bitIndex) & 1;
    led.on = led.value === 1;
    led.mesh.material = led.on ? materials.on : materials.off;
    led.glow.visible = led.on;
  }
  return state;
}
