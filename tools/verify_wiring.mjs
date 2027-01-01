import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
const require = createRequire(new URL("../web/package.json", import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const output = process.env.UI_SCREENSHOTS || "/tmp/phy-ui-verification";
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const url = process.env.UI_URL || "http://localhost:12000";
const errors = [];
async function setup(page) {
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => !!window.__app, null, { timeout: 120000 });
  await page.evaluate(() => { window.__app.ui.enablePaletteThumbnails = () => {}; });
  await page.waitForFunction(() => window.__app?.firstFrameMs && (!document.getElementById("loading") || document.getElementById("loading").classList.contains("hidden")), null, { timeout: 120000 });
  return page.evaluate(async () => {
    const app = window.__app;
    app.reset();
    app.resetView();
    app.ui.setPaletteOpen(false);
    const battery = await app.addPart("Battery Source", -0.16, 0);
    const resistor = await app.addPart("Resistor", 0.16, 0);
    resistor.rotY = Math.PI / 6;
    app.elementObjects.get(resistor.id).rotation.y = resistor.rotY;
    const branch = await app.addPart("Resistor", 0.16, -0.19);
    return { battery: battery.id, resistor: resistor.id, branch: branch.id };
  });
}
async function pin(page, id, index) {
  return page.evaluate(({ id, index }) => {
    const app = window.__app;
    const group = app.elementObjects.get(id);
    app.world.scene.updateMatrixWorld(true);
    app.world.camera.updateMatrixWorld(true);
    const point = group.localToWorld(group.userData.pinLocal[index].clone()).project(app.world.camera);
    const rect = app.canvas.getBoundingClientRect();
    return { x: rect.left + (point.x + 1) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 };
  }, { id, index });
}
async function clickPin(page, tap, id, index) {
  const point = await pin(page, id, index);
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, point), "viewport");
  await tap(point.x, point.y);
}
async function pending(page) {
  return page.evaluate(() => window.__app.rails.pendingWire);
}
async function wires(page) {
  return page.evaluate(() => window.__app.experiment.wires);
}
try {
  for (const touch of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: touch });
    const page = await context.newPage();
    const ids = await setup(page);
    const tap = touch ? (x, y) => page.touchscreen.tap(x, y) : (x, y) => page.mouse.click(x, y);
    await clickPin(page, tap, ids.battery, 1);
    assert.deepEqual(await pending(page), { id: ids.battery, pinIndex: 1 }, "First click must start wiring without selecting the body first");
    assert.equal((await wires(page)).length, 0);
    assert.equal(await page.locator(".wire-remove-pin:visible").count(), 0, "An unwired start pin has no disconnect cross");
    await clickPin(page, tap, ids.battery, 1);
    assert.equal(await pending(page), null);
    assert.equal((await wires(page)).length, 0);
    await clickPin(page, tap, ids.battery, 1);
    assert.equal(await page.getByRole("button", { name: "蓝色导线" }).getAttribute("aria-pressed"), "true");
    await clickPin(page, tap, ids.resistor, 0);
    const [wire] = await wires(page);
    assert.equal(wire.source, ids.battery);
    assert.equal(wire.sourcePin, 1);
    assert.equal(wire.target, ids.resistor);
    assert.equal(wire.targetPin, 0);
    assert.equal(await pending(page), null);
    assert.equal(await page.evaluate(() => window.__app.wireSystem.views.size), 1);
    await clickPin(page, tap, ids.battery, 0);
    await clickPin(page, tap, ids.resistor, 1);
    assert.equal((await wires(page)).length, 2, "Both pairs should connect through user clicks");
    const current = await page.evaluate(() => {
      const app = window.__app;
      app.simulate(false);
      return Math.abs(app.experiment.elements[0].statistics.电流);
    });
    assert.ok(Math.abs(current - 0.03) < 0.001, `Clicked circuit should conduct 0.03A, got ${current}`);
    await clickPin(page, tap, ids.battery, 1);
    assert.equal(await page.locator(".wire-remove-pin").count(), 2, "A connected terminal displays red crosses at both endpoints");
    await tap(640, 190);
    assert.equal(await page.locator("#wire-remove-pins").isVisible(), false, "Blank click exits disconnect mode");
    assert.equal((await wires(page)).length, 2);
    await clickPin(page, tap, ids.battery, 1);
    await page.locator(`.wire-remove-pin[data-pin="${ids.battery}:1"]`).click();
    assert.equal((await wires(page)).length, 1, "Clicking the red cross removes only its wire");
    await clickPin(page, tap, ids.battery, 1);
    assert.deepEqual(await pending(page), { id: ids.battery, pinIndex: 1 }, "A disconnected terminal can begin a new wire");
    await page.keyboard.press("Escape");
    assert.equal(await pending(page), null);
    console.log(`PASS ${touch ? "touch" : "mouse"}: direct terminal clicks, rotated part, two-wire real simulation, cancellation and disconnect`);
    if (!touch) {
      await clickPin(page, tap, ids.battery, 1);
      await page.evaluate(() => window.__app.canvas.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 })));
      assert.equal(await pending(page), null, "A cancelled gesture must never complete a connection");
      const start = await pin(page, ids.battery, 1), end = await pin(page, ids.resistor, 0);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 8 });
      await page.mouse.up();
      assert.equal((await wires(page)).length, 2, "Drag-to-connect remains supported");
      assert.equal(await pending(page), null);
      const junction = await pin(page, ids.battery, 1), branch = await pin(page, ids.branch, 0);
      await page.mouse.move(junction.x, junction.y);
      await page.mouse.down();
      await page.mouse.move(branch.x, branch.y, { steps: 8 });
      await page.mouse.up();
      assert.equal((await wires(page)).length, 3, "Dragging from a connected terminal adds a branch without losing its original wire");
      assert.equal(await pending(page), null);
      assert.equal(await page.locator("#wire-remove-pins").isVisible(), false);
      if (process.env.REQUIRE_WEBGL === "1") {
        assert.equal(await page.evaluate(() => window.__app.world.renderer.getContext().isContextLost()), false, "Wiring screenshot requires a working WebGL context");
      }
      await page.screenshot({ path: `${output}/wiring.png` });
      const gyro = await page.locator("#joystick").boundingBox();
      const x = gyro.x + gyro.width / 2, y = gyro.y + gyro.height / 2;
      const pose = () => page.evaluate(() => ({ camera: window.__app.world.camera.position.toArray(), target: window.__app.world.controls.target.toArray(), transform: getComputedStyle(document.getElementById("joystick-knob")).transform }));
      const original = await pose();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 25, y - 20, { steps: 5 });
      await page.waitForTimeout(100);
      const steered = await pose();
      assert.notDeepEqual(steered.camera, original.camera, "Dragging the fixed gyro still steers the camera");
      assert.equal(steered.transform, original.transform, "The gyro artwork stays fixed while steering");
      await page.mouse.up();
      await page.evaluate(() => window.__app.panCamera(50, 30));
      const moved = await pose();
      await page.mouse.click(x, y);
      const samePose = (actual, expected, message) => {
        assert.ok([...actual.camera, ...actual.target].every((v, i) => Math.abs(v - [...expected.camera, ...expected.target][i]) < 1e-9), message);
      };
      samePose(await pose(), moved, "Short press does not reset the camera");
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.waitForFunction(() => document.getElementById("toast").textContent === "已恢复默认视角");
      samePose(await pose(), original, "Long press restores the default view");
      await page.mouse.up();
      const panDirection = await page.evaluate(() => {
        const app = window.__app, point = new (app.world.camera.position.constructor)(0.2, 0.78, 0.2);
        const project = () => { const v = point.clone().project(app.world.camera); return [(v.x + 1) * innerWidth / 2, (1 - v.y) * innerHeight / 2]; };
        const before = project(); app.panCamera(18, 0); const horizontal = project(); app.panCamera(0, 18); const vertical = project();
        return { dx: horizontal[0] - before[0], dy: vertical[1] - horizontal[1] };
      });
      assert.ok(panDirection.dx > 0 && panDirection.dy > 0, `Dragging right/down should pan the scene right/down: ${JSON.stringify(panDirection)}`);
      const rateLimit = await page.evaluate(() => {
        const app = window.__app;
        app._clockWindowMs = 2000; app._clockWindowSteps = 10; app._clkAcc = 0; app.speedRate = 60;
        app.advanceSimulation(0);
        return { speed: app.speedRate, max: Number(document.getElementById("speed-slider").max), notice: document.getElementById("toast").textContent };
      });
      assert.equal(rateLimit.speed, 5);
      assert.equal(rateLimit.max, 5);
      assert.match(rateLimit.notice, /自动降低上限/);
      const angle = await page.evaluate(() => {
        const app = window.__app, offset = app.world.camera.position.clone().sub(app.world.controls.target);
        return Math.atan2(offset.y, Math.hypot(offset.x, offset.z)) * 180 / Math.PI;
      });
      assert.ok(angle >= 45 && angle <= 55, `Expected a flatter view around 50°, got ${angle}°`);
      console.log(`PASS consistent pan direction, adaptive rate ceiling, position-fixed gyro, camera steering, reset and ${angle.toFixed(1)}° default pitch`);
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
