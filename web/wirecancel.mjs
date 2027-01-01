// 回归：抽屉拖拽上桌 + 接线取消、线身不可选与端子红叉断线（wirebug 系列探针）
import assert from "node:assert/strict";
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
await new Promise((r) => srv.listen(8936, r));
const browser = await chromium.launch({ headless: false, env: { ...process.env, DISPLAY: ":99" } });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
await page.goto("http://localhost:8936/", { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__app && window.__app.firstFrameMs != null, null, { timeout: 30000 });
await page.locator("#loading").waitFor({ state: "hidden" });

// ---- 1. wire disconnect/cancel display state ----
const r1 = await page.evaluate(async () => {
  const app = window.__app;
  app.reset();
  const mk = async (m, x, z, props) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: props }); await app.instantiate(e); return e; };
  const bat = await mk("Battery Source", 0, 0, { 电压: 3 });
  const res = await mk("Resistor", 0.25, 0, { 电阻: 100 });
  app.experiment.addWire(bat.id, 1, res.id, 0, "红色导线");
  app.syncWires();
  const out = {};
  out.wireMeshesBefore = app.wireSystem.group.children.length;
  // 已连通的两端再次配对只显示红叉，明确激活红叉后才断线。
  const battery = app.elementObjects.get(bat.id);
  const batPin1 = battery.userData.pinMarkers[1];
  const idle = batPin1.children[0].material;
  app.handlePin(battery, 1);
  out.pendingAfterStart = !!app.rails.pendingWire;
  out.pinLit = batPin1.userData.hot && batPin1.children[0].material !== idle;
  app.handlePin(app.elementObjects.get(res.id), 0);
  const crosses = [...app.ui.removePins.children].filter((b) => b.getClientRects().length);
  if (app.experiment.wires.length !== 1 || app.wireSystem.views.size !== 1 || crosses.length !== 2) {
    throw new Error("点对端不得直接断线，应显示两个红叉");
  }
  crosses.find((b) => b.dataset.pin === `${bat.id}:1`).click();
  out.expWiresAfterDisconnect = app.experiment.wires.length;
  out.wireMeshesAfterDisconnect = app.wireSystem.group.children.length;
  out.batPin1HotAfterDisconnect = batPin1.userData.hot;
  out.pinMaterialRestored = batPin1.children[0].material === idle;
  out.crossesHiddenAfter = app.ui.removePins.classList.contains("hidden");
  out.wireBarHiddenAfter = app.ui.wirebar.classList.contains("hidden");
  out.inspectorHiddenAfter = app.ui.inspector.classList.contains("hidden");
  // Esc 取消待定接线：指针移动生成预览，再检查 pin 复位和预览移除。
  app.handlePin(battery, 1);
  const rect = app.canvas.getBoundingClientRect();
  app.onPointerMove({ clientX: rect.left + rect.width * 0.6, clientY: rect.top + rect.height * 0.4 });
  out.previewShownWhilePending = !!app._wirePreview?.visible;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  out.pendingAfterEsc = !!app.rails.pendingWire;
  out.batPin1HotAfterEsc = batPin1.userData.hot;
  out.previewRemovedAfterEsc = !app._wirePreview;
  return out;
});
assert.deepEqual(r1, {
  wireMeshesBefore: 1, pendingAfterStart: true, pinLit: true,
  expWiresAfterDisconnect: 0, wireMeshesAfterDisconnect: 0, batPin1HotAfterDisconnect: false,
  pinMaterialRestored: true, crossesHiddenAfter: true, wireBarHiddenAfter: true, inspectorHiddenAfter: true,
  previewShownWhilePending: true, pendingAfterEsc: false, batPin1HotAfterEsc: false, previewRemovedAfterEsc: true,
});

// ---- 2. palette drag to table (real pointer events) ----
await page.evaluate(() => {
  const app = window.__app;
  app.reset();
  // 抽屉初始即展开，勿点 btn-add（会收起）
});
await page.waitForTimeout(200);
const cardCount = await page.locator("#palette-cards .pcard").count();
const card = page.locator("#palette-cards .pcard").first();
const cb = await card.boundingBox();
// 从卡片中心按下，拖到画布中央松手
await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
await page.mouse.down();
await page.mouse.move(640, 380, { steps: 12 });
const placingDuringDrag = await page.evaluate(() => !!window.__app.rails.placing);
await page.mouse.up();
await page.waitForTimeout(400);
const r2 = await page.evaluate(() => {
  const app = window.__app;
  return {
    elementsAfterDrag: app.experiment.elements.length,
    ghostCleanedUp: !app.rails.placing,
    elementLabel: app.experiment.elements[0]?.label,
  };
});

// ---- 3. two-step click still works (no drag started) ----
await page.mouse.click(cb.x + cb.width / 2, cb.y + cb.height / 2); // 点卡片 → 进入放置
const placingAfterClick = await page.evaluate(() => {
  const placing = !!window.__app.rails.placing;
  if (placing) window.__app.cancelPlacing(true); // 清场，给触摸测试干净起点
  return placing;
});

// ---- 3b. TOUCH drag to table（触摸隐式捕获：target 全程锁在卡片）----
// CDP 派发原始触摸序列才会带上隐式指针捕获语义，mouse API 仿不了
await page.evaluate(() => window.__app.reset());
await page.waitForTimeout(200);
const cbT = await page.locator("#palette-cards .pcard").first().boundingBox();
const cdp = await page.context().newCDPSession(page);
const tx = cbT.x + cbT.width / 2;
const ty = cbT.y + cbT.height / 2;
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: tx, y: ty }] });
const touchSteps = 8;
for (let i = 1; i <= touchSteps; i++) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: tx + ((640 - tx) * i) / touchSteps, y: ty + ((380 - ty) * i) / touchSteps }],
  });
  await page.waitForTimeout(16);
}
const touchDuringDrag = await page.evaluate(() => !!window.__app.rails.placing);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await page.waitForTimeout(400);
const r3b = await page.evaluate(() => {
  const app = window.__app;
  return { touchElements: app.experiment.elements.length, touchGhostClean: !app.rails.placing, touchLabel: app.experiment.elements[0]?.label };
});
await cdp.detach();

// ---- 4. touch the wire body, then explicitly disconnect at a terminal ----
const r4 = await page.evaluate(async () => {
  const app = window.__app;
  app.reset();
  app.ui.setPaletteOpen(false);
  const mk = async (m, x, z, props) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: props }); await app.instantiate(e); return e; };
  const bat = await mk("Battery Source", 0, 0, { 电压: 3 });
  const res = await mk("Resistor", 0.25, 0, { 电阻: 100 });
  const red = app.experiment.addWire(bat.id, 1, res.id, 0, "红色导线");
  app.experiment.addWire(res.id, 1, bat.id, 0, "黑色导线");
  app.syncWires();
  const r = app.canvas.getBoundingClientRect();
  const project = (p) => {
    p.project(app.world.camera);
    return [Math.round(r.left + (1 + p.x) * r.width / 2), Math.round(r.top + (1 - p.y) * r.height / 2)];
  };
  const group = app.elementObjects.get(bat.id);
  const pin = project(group.localToWorld(group.userData.pinLocal[1].clone()));
  const view = app.wireSystem.views.get(red);
  for (const t of [0.5, 0.4, 0.6, 0.3, 0.7]) {
    const [x, y] = project(view.curve.getPointAt(t));
    if (document.elementFromPoint(x, y) !== app.canvas || app.pickPin(x, y)) continue;
    app.setPointer({ clientX: x, clientY: y });
    if (!app.pick() && app.raycaster.intersectObjects([view.mesh], false).length) {
      return { body: [x, y], pin, key: `${bat.id}:1`, wires: app.experiment.wires };
    }
  }
  throw new Error("未找到可轻触的导线本体");
});
await page.touchscreen.tap(...r4.body);
const bodyState = await page.evaluate(() => {
  const app = window.__app;
  return {
    selection: app.rails.selection, wireSelected: !!app.rails.selWire, pending: app.rails.pendingWire,
    panels: [app.ui.inspector, app.ui.componentSummary, app.ui.componentActions, app.ui.wirebar, app.ui.removePins]
      .filter((p) => !p.classList.contains("hidden")).map((p) => p.id),
    glow: [...app.wireSystem.views.values()].map((v) => v.mesh.material.emissive.getHex()),
  };
});
assert.deepEqual(bodyState, { selection: null, wireSelected: false, pending: null, panels: [], glow: [0, 0] });
await page.keyboard.press("Delete");
await page.keyboard.press("Backspace");
const connections = () => page.evaluate(() => ({
  wires: window.__app.experiment.wires, meshes: window.__app.wireSystem.group.children.length,
}));
assert.deepEqual(await connections(), { wires: r4.wires, meshes: 2 });
await page.touchscreen.tap(...r4.pin);
const targetCross = page.locator(`.wire-remove-pin[data-pin="${r4.key}"]`);
await targetCross.waitFor({ state: "visible" });
assert.equal(await page.locator(".wire-remove-pin:visible").count(), 2);
assert.deepEqual(await connections(), { wires: r4.wires, meshes: 2 }, "轻触端子不得直接断线");
await targetCross.tap();
await targetCross.waitFor({ state: "hidden" });
const afterDel = await connections();
assert.deepEqual(afterDel, { wires: [r4.wires[1]], meshes: 1 }, "红叉只断开所点端子的红线");
assert.equal(await page.locator(".wire-remove-pin:visible").count(), 0);
console.log("wire-body+terminal-disconnect:", JSON.stringify(bodyState), JSON.stringify(afterDel));
console.log("disconnect/cancel:", JSON.stringify(r1, null, 1));
console.log("palette drag (mouse):", JSON.stringify({ cardCount, placingDuringDrag, placingAfterClick, ...r2 }));
console.log("palette drag (touch):", JSON.stringify({ touchDuringDrag, ...r3b }));
console.log("pageerrors:", errors.length ? errors : "none");
await browser.close(); srv.close();
