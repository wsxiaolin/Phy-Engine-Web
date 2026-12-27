import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';

const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output = process.env.UI_SCREENSHOTS || '/tmp/phy-logic-chip-verification';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.env.UI_URL || 'http://127.0.0.1:12002/');
  await page.waitForFunction(() => !!window.__app, null, { timeout: 120_000 });
  await page.evaluate(() => { window.__app.ui.enablePaletteThumbnails = () => {}; });
  await page.waitForFunction(() => window.__app?.firstFrameMs && !document.getElementById('loading'), null, { timeout: 120_000 });
  const capture = async name => {
    const available = await page.evaluate(() => !window.__app.world.renderer.getContext().isContextLost());
    if (process.env.REQUIRE_WEBGL === '1') assert.equal(available, true, 'A live WebGL context is required for visual evidence');
    if (available) await page.screenshot({ path: `${output}/${name}.png` });
  };

  await page.getByRole('tab', { name: '逻辑电路' }).click();
  assert.deepEqual((await page.locator('.pname').allTextContents()).slice(0, 8), ['方波发生器', '逻辑输入', '逻辑输出', '非门', '与门', '或门', '或非门', '与非门']);
  const square = page.locator('.pcard').filter({ hasText: '方波发生器' }).locator('img');
  await square.waitFor();
  await page.waitForFunction(() => document.querySelector('.pcard img')?.naturalWidth > 0);
  assert.match(await square.getAttribute('src'), /^data:image\/svg\+xml,/);
  if (process.env.REQUIRE_WEBGL === '1') {
    // Palette thumbnails are GPU readbacks and can take minutes on a software
    // WebGL runner. Require a working context rather than waiting for every
    // thumbnail; the chip silk and socket assertions below are independent.
    assert.equal(await page.evaluate(() => window.__app.world.renderer.getContext().isContextLost()), false,
      'Visual artifacts require a functioning WebGL context');
  }
  await capture('logic-tray');
  await page.click('#btn-add');
  const parts = await page.evaluate(async () => {
    const app = window.__app;
    app.reset();
    const full = await app.addPart('Full Adder', 0, 0.04);
    const half = await app.addPart('Half Adder', 0, 0.25);
    const timer = await app.addPart('555 Timer', -0.26, 0.25);
    const a = await app.addPart('Logic Input', 0.27, 0.09);
    const b = await app.addPart('Logic Input', 0.27, -0.06);
    const cin = await app.addPart('Logic Input', 0.27, -0.21);
    const sum = await app.addPart('Logic Output', -0.27, 0.08);
    const carry = await app.addPart('Logic Output', -0.27, -0.10);
    app.select(null);
    return { full: full.id, half: half.id, timer: timer.id, a: a.id, b: b.id, cin: cin.id, sum: sum.id, carry: carry.id };
  });
  for (const [id, expected] of [[parts.full, ['S', 'Cout', 'B', 'Cin', 'A']], [parts.half, ['S', 'C', 'B', 'A']], [parts.timer, ['Ground', 'Trig', 'Out', 'Reset', 'Ctrl', 'Thr', 'Dis', 'V+']]]) {
    const model = await page.evaluate(id => {
      const group = window.__app.elementObjects.get(id);
      return { pins: group.userData.pinNames, ink: !!group.getObjectByName('Board silkscreen'), sockets: group.userData.pinNames.map((_, i) => !!group.getObjectByName(`Pin ${i + 1} socket`)) };
    }, id);
    assert.deepEqual(model, { pins: expected, ink: true, sockets: expected.map(() => true) });
  }

  const wrongAnchors = await page.evaluate(ids => {
    const app = window.__app;
    return ids.filter(id => {
      const group = app.elementObjects.get(id);
      const box = app._selectBox3.clone().setFromObject(group.getObjectByName('Pin_1'), true);
      const center = group.worldToLocal(box.getCenter(group.position.clone()));
      const anchor = group.userData.pinLocal[0];
      return Math.hypot(center.x - anchor.x, center.z - anchor.z) > 0.001 || anchor.y <= center.y;
    });
  }, [parts.a, parts.b, parts.cin, parts.sum, parts.carry]);
  assert.deepEqual(wrongAnchors, [], 'Logic input and output wires must end in the rendered sockets');

  async function clickPin(id, label) {
    const point = await page.evaluate(({ id, label }) => {
      const app = window.__app;
      const group = app.elementObjects.get(id);
      const index = group.userData.pinNames.indexOf(label);
      if (index < 0) throw new Error(`Missing ${label} on ${id}`);
      app.world.scene.updateMatrixWorld(true);
      const p = group.localToWorld(group.userData.pinLocal[index].clone()).project(app.world.camera);
      const rect = app.canvas.getBoundingClientRect();
      return [rect.left + (p.x + 1) * rect.width / 2, rect.top + (1 - p.y) * rect.height / 2];
    }, { id, label });
    await page.mouse.click(...point);
  }
  const firstPin = id => page.evaluate(id => window.__app.elementObjects.get(id).userData.pinNames[0], id);
  for (const [source, pin] of [[parts.a, 'A'], [parts.b, 'B'], [parts.cin, 'Cin']]) {
    await clickPin(source, await firstPin(source));
    await clickPin(parts.full, pin);
  }
  for (const [target, pin] of [[parts.sum, 'S'], [parts.carry, 'Cout']]) {
    await clickPin(parts.full, pin);
    await clickPin(target, await firstPin(target));
  }
  const result = await page.evaluate(({ full, a, b, cin, sum, carry }) => {
    const app = window.__app;
    const rows = [];
    for (let value = 0; value < 8; value++) {
      const bits = [value & 1, (value >> 1) & 1, (value >> 2) & 1];
      [a, b, cin].forEach((id, i) => { app.experiment.getElement(id).properties.开关 = bits[i]; });
      app.simulate(false);
      rows.push([sum, carry].map(id => app.experiment.getElement(id).statistics.状态));
    }
    const doc = app.experiment.toPlsave();
    const wires = JSON.parse(doc.Experiment.StatusSave).Wires;
    return { rows, ends: wires.map(w => w.Source === full ? w.SourcePin : w.TargetPin) };
  }, parts);
  assert.deepEqual(result.ends, [4, 2, 3, 0, 1]);
  assert.deepEqual(result.rows, [[0, 0], [1, 0], [1, 0], [0, 1], [1, 0], [0, 1], [0, 1], [1, 1]]);
  await capture('wired-logic-chips');
  const halfResult = await page.evaluate(({ full, half, a, b, sum, carry }) => {
    const app = window.__app;
    const chip = app.elementObjects.get(half);
    const pin = name => chip.userData.pinNames.indexOf(name);
    app.deleteElement(full);
    app.experiment.addWire(a, 0, half, pin('A'), '蓝色导线');
    app.experiment.addWire(b, 0, half, pin('B'), '蓝色导线');
    app.experiment.addWire(half, pin('S'), sum, 0, '蓝色导线');
    app.experiment.addWire(half, pin('C'), carry, 0, '蓝色导线');
    app.syncWires();
    const rows = [];
    for (let value = 0; value < 4; value++) {
      app.experiment.getElement(a).properties.开关 = value & 1;
      app.experiment.getElement(b).properties.开关 = value >> 1;
      app.simulate(false);
      rows.push([sum, carry].map(id => app.experiment.getElement(id).statistics.状态));
    }
    return rows;
  }, parts);
  assert.deepEqual(halfResult, [[0, 0], [1, 0], [1, 0], [0, 1]]);
  assert.deepEqual(errors, []);
  console.log('PASS logic tray order, rendered sockets and silkscreen, mouse wiring, saved pin indices, and WASM full- and half-adder truth tables');
} finally {
  await browser.close();
}
