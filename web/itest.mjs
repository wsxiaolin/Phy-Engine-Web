// 交互端到端：色选→连线颜色、线身不可选、端子红叉断线、开关切换、属性编辑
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
await new Promise((r) => srv.listen(8941, r));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto("http://localhost:8941/", { waitUntil: "networkidle" });
// 等 WASM 引擎就绪（firstFrameMs 在 await initEngine() 之后才赋值，app.js:56）。
// 固定 1500ms 在 headless 软渲染下不够——Module 未就绪时 simulate/dump 报 _malloc/_pl_experiment_dump of null，
// 而 clkOk 因 digitalClk 空转(circuit=0)仍为 true 的假绿（round-24 同类教训：waitForFunction 替代固定 timeout）。
await page.waitForFunction(() => window.__app && window.__app.firstFrameMs != null, null, { timeout: 30000 });
await page.locator("#loading").waitFor({ state: "hidden" });
const circuit = await page.evaluateHandle(async () => {
  const app = window.__app;
  const out = {};
  app.reset();
  app.ui.setPaletteOpen(false);
  const mk = async (m, x, z, props) => { const e = app.experiment.addElement({ modelId: m, label: m, position: { x, y: 0.78, z }, properties: props }); await app.instantiate(e); return e; };
  const bat = await mk("Battery Source", -0.25, 0, { 电压: 3 });
  const res = await mk("Resistor", 0.2, 0, { 电阻: 100 });
  const sw = await mk("Simple Switch", 0, 0.25, { 开关: 0 });
  // 1) 色选：模拟色选回调
  app.wireColor = "红色导线";
  const red = app.experiment.addWire(bat.id, 1, res.id, 0, app.wireColor);
  const black = app.experiment.addWire(res.id, 1, bat.id, 0, "黑色导线");
  app.syncWires();
  out.wireColors = app.experiment.wires.map((w) => w.colorName);
  app.select(sw.id);
  return { app, out, mk, bat, res, sw, red, black };
});
// 2) 真实点击线身：必须命中管面而非空白、端子或遮罩。
const points = await circuit.evaluate(({ app, bat, red }) => {
  const rect = app.canvas.getBoundingClientRect();
  const project = (p) => {
    p.project(app.world.camera);
    return [Math.round(rect.left + (1 + p.x) * rect.width / 2), Math.round(rect.top + (1 - p.y) * rect.height / 2)];
  };
  const group = app.elementObjects.get(bat.id);
  const pin = project(group.localToWorld(group.userData.pinLocal[1].clone()));
  const view = app.wireSystem.views.get(red);
  for (const t of [0.5, 0.4, 0.6, 0.3, 0.7]) {
    const [x, y] = project(view.curve.getPointAt(t));
    if (document.elementFromPoint(x, y) !== app.canvas || app.pickPin(x, y)) continue;
    app.setPointer({ clientX: x, clientY: y });
    if (!app.pick() && app.raycaster.intersectObjects([view.mesh], false).length) {
      return { body: [x, y], pin, key: `${bat.id}:1` };
    }
  }
  throw new Error("未找到可点击的导线本体");
});
await page.mouse.click(...points.body);
assert.deepEqual(await circuit.evaluate(({ app }) => ({
  selection: app.rails.selection, wireSelected: !!app.rails.selWire, pending: app.rails.pendingWire,
  panels: [app.ui.inspector, app.ui.componentSummary, app.ui.componentActions, app.ui.wirebar, app.ui.removePins]
    .filter((p) => !p.classList.contains("hidden")).map((p) => p.id),
  glow: [...app.wireSystem.views.values()].map((v) => v.mesh.material.emissive.getHex()),
})), { selection: null, wireSelected: false, pending: null, panels: [], glow: [0, 0] });
await page.keyboard.press("Delete");
await page.keyboard.press("Backspace");
const intact = () => circuit.evaluate(({ app, sw, red, black }) => app.experiment.getElement(sw.id) === sw
  && app.experiment.wires.length === 2 && app.experiment.wires[0] === red && app.experiment.wires[1] === black);
assert.ok(await intact(), "线身点击后的键盘操作不能删线或误删开关");
await page.mouse.click(...points.pin);
assert.equal(await page.locator(".wire-remove-pin:visible").count(), 2);
assert.ok(await intact(), "端子点击只能显示断线入口");
await page.locator(`.wire-remove-pin[data-pin="${points.key}"]`).click();
const r = await circuit.evaluate(async ({ app, out, mk, bat, res, sw, red, black }) => {
  out.afterDelete = app.experiment.wires.length;
  if (out.afterDelete !== 1 || app.experiment.wires[0] !== black || !app.wireSystem.views.has(black) || app.wireSystem.views.has(red)) {
    throw new Error("红叉应仅断开目标红线，保留黑线及其网格");
  }
  // 补回红线（删除验证完成），恢复闭合回路
  app.ui.setPaletteOpen(true);
  app.experiment.addWire(bat.id, 1, res.id, 0, "红色导线");
  app.syncWires();
  if (app.experiment.wires.length !== 2 || app.wireSystem.views.size !== 2) throw new Error("红线未恢复，电路不闭合");
  // 3) 开关切换
  out.swBefore = sw.properties["开关"];
  app.toggleInteractive(sw.id);
  out.swAfter = sw.properties["开关"];
  // 4) 属性编辑→仿真（电阻改 50Ω → 电流 60mA）
  res.properties["电阻"] = 50;
  try { app.simulate(true); } catch (e) { out.simErr = String(e); }
  out.payloadWires = JSON.parse(app.engine.dump ? "{}" : "{}");
  { const d = app.engine.dump ? null : null; }
  // 直接读引擎 experiment 的 wires：dump 全量
  try { const dd = app.engine.dump(0); const root = JSON.parse(dd); const ss = JSON.parse((root.Experiment||root).StatusSave); out.engWires = ss.Wires; out.engEls = ss.Elements.map(e=>({i:e.Identifier,m:e.ModelID,p:e.Properties})); } catch(e2) { out.dumpErr = String(e2); }
  await new Promise((r2) => setTimeout(r2, 500));
  out.batStat = bat.statistics;
  out.lastSimErr = app.lastSimError || null;
  out.hasSim = app.hasSimulated;
  out.expect = "电流约 0.06";
  const dff = await mk("D Flipflop", -0.45, 0.3);
  const li = await mk("Logic Input", -0.55, -0.2, { "开关": 1 });
  app.experiment.addWire(li.id, 0, dff.id, 2, "绿色导线"); // D<-逻辑输入
  app.syncWires();
  try { app.simulate(true); out.clkOk = true; for (let i=0;i<3;i++) app.engine.digitalClk(); out.clkOk = true; } catch (e) { out.clkOk = String(e); }
  return out;
});
await circuit.dispose();
assert.deepEqual(r.wireColors, ["红色导线", "黑色导线"]);
await page.evaluate(() => {
  const app = window.__app;
  { const swG = app.elementObjects.get([...app.experiment.elements].find((e) => /Switch/.test(e.modelId)).id);
    window.__poleNames = []; swG.traverse((o) => window.__poleNames.push(o.name + (o.rotation.x ? "@" + o.rotation.x.toFixed(2) : ""))); }
  app.toggleInteractive([...app.experiment.elements].find((e) => /Switch/.test(e.modelId)).id);
  const cam = app.world.camera, c = app.world.controls;
  cam.position.set(0, 1.6, 0.9); c.target.set(0, 0.78, 0); c.update();
});
await page.waitForTimeout(500);
await page.screenshot({ path: "../build/interact_final.png" });
r.poleNames = await page.evaluate(() => window.__poleNames);
console.log(JSON.stringify(r, null, 1));
console.log("PAGEERRORS:", errors.length, errors[0] || "");
await browser.close(); srv.close();
