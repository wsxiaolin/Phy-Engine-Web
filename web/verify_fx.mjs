// 回归：灯泡点亮/元件视觉、拖动连线、列表惯性滚动、长按摇杆复位、房间软装
// 注意：headless 软渲染 ~4fps 且 setTimeout 漂移 10 倍，等待时间相应放宽
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
const ROOT = join(process.cwd(), "dist");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".glb": "model/gltf-binary", ".wasm": "application/wasm" };
const srv = createServer((req, res) => {
  let p = req.url.split("?")[0]; if (p === "/") p = "/index.html";
  const f = join(ROOT, p);
  if (!existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": MIME[extname(f)] || "application/octet-stream" });
  res.end(readFileSync(f));
});
await new Promise((r) => srv.listen(8946, r));
const browser = await chromium.launch({ headless: false, env: { ...process.env, DISPLAY: ":99" } });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
await page.goto("http://localhost:8946/", { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__app && window.__app.firstFrameMs != null, null, { timeout: 30000 });

// ---- 1. 灯泡点亮 + 风扇旋转 + LED（三个独立子电路，各自带电池接地）----
const mkCircuit = `async () => {
  const app = window.__app;
  app.reset();
  const mk = async (m, x, z, props) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: props }); await app.instantiate(e); return e; };
  return { app, mk };
}`;
const fxParts = {};
for (const [key, model, props, statKey, statVal] of [
  ["lamp", "Incandescent Lamp", { 电阻: 100 }, "功率", null],
  ["fan", "Electric Fan", { 电感: 0.001 }, "电流", null],
  ["led", "Light-Emitting Diode", {}, "电压", null],
]) {
  const setup = await page.evaluate(async ({ model, props }) => {
    const app = window.__app;
    app.reset();
    const mk = async (m, x, z, pp) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: pp }); await app.instantiate(e); return e; };
    const bat = await mk("Battery Source", -0.3, -0.3, { 电压: 3 });
    const comp = await mk(model, 0.2, -0.3, props);
    if (model === "Electric Fan") {
      // 纯电感跨源 = 直流短路，MNA 奇异；串 10Ω 限流（真实电机绕组等效）
      const lim = await mk("Resistor", -0.05, -0.3, { 电阻: 10 });
      app.experiment.addWire(bat.id, 1, lim.id, 0, "红色导线");
      app.experiment.addWire(lim.id, 1, comp.id, 0, "红色导线");
      app.experiment.addWire(comp.id, 1, bat.id, 0, "黑色导线");
    } else if (model === "Light-Emitting Diode") {
      // 真实接法：电池 + 限流电阻 + LED（正向压降 ~0.72V）
      const lim = await mk("Resistor", -0.05, -0.3, { 电阻: 100 });
      app.experiment.addWire(bat.id, 0, lim.id, 0, "红色导线");
      app.experiment.addWire(lim.id, 1, comp.id, 0, "红色导线");
      app.experiment.addWire(comp.id, 1, bat.id, 1, "黑色导线");
    } else {
      app.experiment.addWire(bat.id, 1, comp.id, 0, "红色导线");
      app.experiment.addWire(comp.id, 1, bat.id, 0, "黑色导线");
    }
    app.syncWires();
    app.simulate(false);
    return { bat, comp };
  }, { model, props });
  await page.waitForTimeout(1200);
  const r = await page.evaluate(async ({ key, statKey, setup }) => {
    const app = window.__app;
    const comp = app.experiment.elements.find((e) => e.id === setup.comp.id);
    const g = app.elementObjects.get(comp.id);
    const out = { stats: JSON.stringify(comp.statistics || {}) };
    if (key === "lamp") {
      let filament = null;
      g.traverse((o) => { if (!filament && o.isMesh && /^对象034/.test(o.name || "")) filament = o; });
      out.filamentEmissive = filament?.material.emissiveIntensity;
      out.lampLight = +(g.userData.lampLights?.reduce((a, l) => a + l.intensity, 0) ?? 0).toFixed(3);
    }
    if (key === "fan") {
      const blade = g.getObjectByName("Fan_Blade");
      const a0 = blade.rotation.y;
      await new Promise((r) => setTimeout(r, 500));
      out.fanDelta = +(blade.rotation.y - a0).toFixed(2);
    }
    if (key === "led") {
      let em = null;
      g.traverse((o) => { if (o.isMesh && /^绿光/.test(o.name || "")) em = [].concat(o.material)[0].emissive?.emissiveIntensity; });
      out.ledEmissive = em;
    }
    return out;
  }, { key, statKey, setup });
  fxParts[key] = r;
  if (key === "lamp") {
    // 灯泡发光截图（趁元件在场拉近视角）
    await page.evaluate(({ compId }) => {
      const app = window.__app;
      const g = app.elementObjects.get(compId);
      app.world.controls.target.copy(g.position);
      app.world.camera.position.set(g.position.x + 0.25, g.position.y + 0.3, g.position.z + 0.45);
      app.world.controls.update();
    }, { compId: setup.comp.id });
    await page.waitForTimeout(800);
    await page.screenshot({ path: "/workspace/projects/phy-engine-web/build/verify_bulb_lit.png" });
  }
}
console.log("effects:", JSON.stringify(fxParts));

// ---- 2. 拖动连线：先点元件本体选中 → 按 pinA 拖到 pinB 松手 → 导线生成 ----
const dragWire = await page.evaluate(async () => {
  const app = window.__app;
  app.reset();
  const mk = async (m, x, z, props) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: props }); await app.instantiate(e); return e; };
  const bat = await mk("Battery Source", -0.15, -0.3, { 电压: 3 });
  const res = await mk("Resistor", 0.15, -0.3, { 电阻: 100 });
  const centerScreen = (el) => {
    const g = app.elementObjects.get(el.id);
    const v = g.position.clone().setY(g.position.y + 0.06).project(app.world.camera);
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((-v.y + 1) / 2) * r.height };
  };
  const pinScreen = (el, i) => {
    const g = app.elementObjects.get(el.id);
    const v = g.localToWorld(g.userData.pinLocal[i].clone()).project(app.world.camera);
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((-v.y + 1) / 2) * r.height };
  };
  return { body: centerScreen(bat), pinA: pinScreen(bat, 1), pinB: pinScreen(res, 0) };
});
await page.evaluate(() => window.__app.select(window.__app.experiment.elements[0].id)); // 选中电池（等价点选）
await page.waitForTimeout(300);
const selOk = await page.evaluate(() => !!window.__app.rails.selection);
await page.mouse.move(dragWire.pinA.x, dragWire.pinA.y);
await page.mouse.down();
await page.waitForTimeout(120);
const pendingAfterDown = await page.evaluate(() => !!window.__app.rails.pendingWire);
await page.mouse.move((dragWire.pinA.x + dragWire.pinB.x) / 2, (dragWire.pinA.y + dragWire.pinB.y) / 2 - 40, { steps: 6 });
await page.mouse.move(dragWire.pinB.x, dragWire.pinB.y, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(500);
const wireResult = await page.evaluate(() => ({
  wires: window.__app.experiment.wires.length,
  pending: !!window.__app.rails.pendingWire,
}));
console.log("drag-wire:", JSON.stringify({ selOk, pendingAfterDown, ...wireResult }));

// ---- 3. 列表横向拖动滚动（带惯性）——窄视口强制溢出 ----
await page.evaluate(() => window.__app.reset());
await page.setViewportSize({ width: 640, height: 900 });
await page.waitForTimeout(400);
const strip = await page.evaluate(() => {
  const el = window.__app.ui.cardsEl;
  el.scrollLeft = 0;
  return { scrollable: el.scrollWidth > el.clientWidth + 4, w: el.scrollWidth, c: el.clientWidth };
});
const cardBox = await page.locator("#palette-cards .pcard").first().boundingBox();
await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
await page.mouse.down();
await page.waitForTimeout(100);
for (let i = 1; i <= 10; i++) {
  await page.mouse.move(cardBox.x + cardBox.width / 2 - i * 25, cardBox.y + cardBox.height / 2);
  await page.waitForTimeout(30);
}
const palState = await page.evaluate(() => ({ palDrag: !!window.__app._palDrag, scrollMode: window.__app._palDrag?.scrollMode }));
await page.mouse.up();
await page.waitForTimeout(150);
const scrolled = await page.evaluate(() => window.__app.ui.cardsEl.scrollLeft);
await page.waitForTimeout(1500);
const afterInertia = await page.evaluate(() => window.__app.ui.cardsEl.scrollLeft);
console.log("strip scroll:", JSON.stringify({ strip, palState, scrolled, inertiaMoved: afterInertia > scrolled }));
await page.setViewportSize({ width: 1280, height: 900 });

// ---- 4. 长按摇杆恢复默认视角（放宽等待：headless 4fps + 定时器漂移 10 倍）----
await page.evaluate(() => {
  const app = window.__app;
  app.world.camera.position.set(1.5, 1.0, 0.5);
  app.world.controls.target.set(0.3, 0.9, -0.2);
  app.world.controls.update();
});
await page.evaluate(() => window.__app.ui.setPaletteOpen(false)); // 抽屉展开时摇杆让位隐藏
await page.waitForTimeout(300);
const joy = await page.locator("#joystick").boundingBox();
await page.mouse.move(joy.x + joy.width / 2, joy.y + joy.height / 2);
await page.mouse.down();
await page.waitForTimeout(3500);
await page.mouse.up();
const cam = await page.evaluate(() => {
  const app = window.__app;
  return { pos: app.world.camera.position.toArray().map((v) => +v.toFixed(1)), target: app.world.controls.target.toArray().map((v) => +v.toFixed(1)) };
});
console.log("long-press reset:", JSON.stringify(cam));

// ---- 5. 房间软装 + 桌面反光 ----
const room = await page.evaluate(() => {
  const app = window.__app;
  let tableMat = null;
  app.world.roomGroup.traverse((o) => {
    if (o.isMesh && o.material?.name === "table-0") tableMat = { rough: o.material.roughness, metal: o.material.metalness };
  });
  let cylinders = 0, boxes = 0;
  app.world.roomGroup.traverse((o) => {
    if (!o.isMesh) return;
    if (o.geometry?.type === "CylinderGeometry") cylinders++;
    if (o.geometry?.type === "BoxGeometry") boxes++;
  });
  return { tableMat, cylinders, boxes };
});
console.log("room:", JSON.stringify(room));
await page.evaluate(() => window.__app.resetView());
await page.waitForTimeout(800);
await page.screenshot({ path: "/workspace/projects/phy-engine-web/build/verify_room_decor.png" });
console.log("pageerrors:", errors.length ? errors : "none");
await browser.close(); srv.close();
