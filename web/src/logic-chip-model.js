import * as THREE from 'three';

const metal = new THREE.MeshStandardMaterial({ color: 0xb3aa87, metalness: 0.65, roughness: 0.4 });
const socketMaterials = [0x222323, 0x9a1711].map(color => new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.22 }));
const socketGeometry = new THREE.LatheGeometry([
  [0.007, 0], [0.007, 0.002], [0.0052, 0.003], [0.0052, 0.016],
  [0.006, 0.017], [0.006, 0.020], [0.004, 0.021], [0.003, 0.020], [0.003, 0.009], [0, 0.009],
].map(([x, y]) => new THREE.Vector2(x, y)), 16);
const ringGeometry = new THREE.TorusGeometry(0.0035, 0.0006, 8, 16);

function makeSilkscreen(title, pins, board) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = Math.round(canvas.width * board.d / board.w);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const xp = x => canvas.width * (0.5 - (x - board.cx) / board.w);
  const zp = z => canvas.height * (0.5 - (z - board.cz) / board.d);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#eeeadb';
  for (const { name, position: [x, , z] } of pins) {
    ctx.textAlign = x > 0 ? 'left' : 'right';
    ctx.font = `bold ${name.length > 3 ? 24 : 31}px Georgia, serif`;
    // The package covers the centre of the board between the outer rows.
    const maxWidth = Math.abs(z) < 0.06 ? 58 : 108;
    ctx.fillText(name, xp(x - Math.sign(x) * 0.010), zp(z), maxWidth);
  }
  ctx.textAlign = 'center';
  ctx.font = '600 37px "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
  // The authored Schmitt board is shorter and has no pin labels.
  ctx.fillText(title, xp(0), zp(pins.length ? 0.045 : 0.036), 335);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(board.w, board.d), new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.rotateZ(Math.PI);
  mesh.position.set(board.cx, board.top + 0.0004, board.cz);
  mesh.name = 'Board silkscreen';
  mesh.raycast = () => {};
  return mesh;
}

// Enhance the existing board/package mesh. Template, placed part and thumbnail
// all use the same sockets and silk, so the drawn terminals cannot drift.
export function detailLogicChip(template, title, pins = null) {
  const base = template.getObjectByName('Base_Renderer') ?? template.getObjectByName('Base Renderer');
  if (!base?.isMesh) return;
  const bounds = new THREE.Box3().setFromObject(base, true);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const silk = makeSilkscreen(title, pins ?? [], { w: size.x, d: size.z, cx: center.x, cz: center.z, top: bounds.max.y });
  if (silk) template.add(silk);
  if (!pins) return;
  const placeholder = template.getObjectByName('Pin_Template') ?? template.getObjectByName('Pin Template');
  placeholder?.removeFromParent();
  for (const [index, pin] of pins.entries()) {
    const group = new THREE.Group();
    group.name = `Pin ${index + 1} · ${pin.name}`;
    group.position.set(...pin.position);
    group.userData.pinIndex = index;
    const socket = new THREE.Mesh(socketGeometry, socketMaterials[Number(pin.isPositive)]);
    socket.castShadow = true;
    socket.name = `Pin ${index + 1} socket`;
    group.add(socket);
    const ring = new THREE.Mesh(ringGeometry, metal);
    // createComponent uses the numbered mesh to anchor wires at the socket tip.
    ring.name = `Pin_${index + 1}`;
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.020;
    group.add(ring);
    template.add(group);
  }
}
