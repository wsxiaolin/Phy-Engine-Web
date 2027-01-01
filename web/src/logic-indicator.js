import * as THREE from 'three';

// The display is part of the board, not a viewport label. Share two LCD
// materials across all instances; changing state never uploads another texture.
const displays = new Map();
const face = new THREE.PlaneGeometry(0.045, 0.018);
function lcd(text) {
  if (displays.has(text)) return displays.get(text);
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#aaa397';
  ctx.fillRect(0, 0, 400, 160);
  ctx.strokeStyle = '#171614';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  const paths = {
    H: 'M6 4V54M6 68V118M66 4V54M66 68V118M12 61H60',
    I: 'M36 4V54M36 68V118',
    G: 'M13 4H60M6 12V54M6 68V110M13 118H59M66 110V67M38 61H60',
    L: 'M6 4V54M6 68V110M13 118H60',
    O: 'M13 4H59M6 12V54M6 68V110M13 118H59M66 110V68M66 54V12',
    W: 'M4 4V54M4 68V116L36 74L68 116V68M68 54V4',
  };
  const pitch = text === 'HIGH' ? 96 : 112;
  ctx.translate(200 - (text.length - 1) * pitch / 2 - 36, 19);
  for (const letter of text) {
    ctx.stroke(new Path2D(paths[letter]));
    ctx.translate(pitch, 0);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const material = new THREE.MeshBasicMaterial({ map, toneMapped: false });
  displays.set(text, material);
  return material;
}

// In the exported I/O prefabs the LED axis points into the base. Turn it
// upright around its mounting point, with the LCD behind it from camera -Z.
export function alignIndicator(root, input) {
  const led = root.getObjectByName(input ? '绿光' : '红光');
  const window = root.getObjectByName('LED屏幕');
  if (led) {
    led.rotation.z = -Math.PI / 2;
    led.position.y = 0.0169; // flange starts 3 mm above the local origin
    led.position.z = -Math.abs(led.position.z);
  }
  if (window) window.position.z = Math.abs(window.position.z);
}

const glowMaterials = new Map();
function ledGlow(input) {
  if (!glowMaterials.has(input)) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext('2d');
    const fade = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
    fade.addColorStop(0, '#ffffffcc');
    fade.addColorStop(0.42, '#ffffff66');
    fade.addColorStop(1, '#ffffff00');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, 96, 96);
    glowMaterials.set(input, new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas),
      color: input ? 0x5af517 : 0xff4325, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false, opacity: 0.7 }));
  }
  return new THREE.Sprite(glowMaterials.get(input));
}

export function attachIndicator(group, input) {
  const window = group.getObjectByName('LED屏幕');
  if (!window?.isMesh) return;
  const bounds = new THREE.Box3().setFromObject(window, true);
  const panel = new THREE.Mesh(face, lcd('LOW'));
  panel.name = 'Logic LCD';
  bounds.getCenter(panel.position);
  panel.position.y = bounds.max.y + 0.00012;
  panel.rotation.x = -Math.PI / 2;
  panel.rotateZ(Math.PI);
  group.add(panel);
  const lamp = group.getObjectByName(input ? '绿光' : '红光');
  const halo = ledGlow(input);
  if (lamp) new THREE.Box3().setFromObject(lamp, true).getCenter(halo.position);
  halo.scale.setScalar(0.054);
  halo.raycast = () => {};
  halo.visible = false;
  group.add(halo);
  group.userData.logicScreen = { panel, halo, text: 'LOW', set(on) {
    this.text = on ? 'HIGH' : 'LOW';
    panel.material = lcd(this.text);
    halo.visible = !!lamp && on;
  } };
}
