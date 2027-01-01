// Single-page production smoke: node tools/verify_parity_browser.mjs <built-dist> <new-output-dir>
// PLAYWRIGHT_MODULE and CHROMIUM_PATH may point to system installations.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
assert.ok(process.argv[2] && process.argv[3], 'Pass the built site and a fresh screenshot directory');
const dist = await realpath(process.argv[2]);
const output = resolve(process.argv[3]);
await mkdir(output);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
    const path = await realpath(join(dist, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    if (!path.startsWith(dist + sep)) return res.writeHead(403).end();
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});

let browser;
const errors = [];
try {
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const headedGles = process.env.PARITY_GLES === '1';
  const chromiumArgs = headedGles
    ? ['--no-sandbox', '--ignore-gpu-blocklist', '--use-angle=gles', '--disable-dev-shm-usage',
       '--disable-gpu-sandbox', '--disable-gpu-compositing', '--disable-gpu-rasterization']
    : ['--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
       '--use-gl=angle', '--use-angle=swiftshader', '--disable-gpu-watchdog'];
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    headless: headedGles ? false : true, args: chromiumArgs });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  console.log({ dist, output, chromium: browser.version(), headedGles, chromiumArgs });
  page.setDefaultTimeout(90_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
    if (['error', 'warning'].includes(msg.type())) console.log('console', msg.type(), msg.text());
  });
  page.on('response', r => { if (!r.ok()) errors.push(`${r.status()} ${r.url()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  if (process.env.SKIP_PALETTE_THUMBNAILS === '1') {
    // Follow verify_logic_chips on software WebGL: avoid a second renderer
    // for off-screen menu thumbnails. Never bypass the main scene renderer.
    await page.waitForFunction(() => !!window.__app);
    await page.evaluate(() => { window.__app.ui.enablePaletteThumbnails = () => {}; });
    console.log('Palette thumbnail renderer disabled');
  }
  await page.waitForFunction(() => window.__app?.firstFrameMs && !document.getElementById('loading'));
  await page.evaluate(() => {
    const app = window.__app;
    app.clearDocument();
    app.running = false; // All solves are explicit, never automatic clock ticks.
    app.canvas.addEventListener('webglcontextlost', () => console.error('WebGL context lost'));
  });

  // The render loop updates light materials *after* renderer.render. Let the
  // second frame paint before checking the scene or capturing the pixels.
  async function settle() {
    const info = await page.evaluate(async () => {
      const app = window.__app;
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      return { lost: app.world.renderer.getContext().isContextLost(), error: app.lastSimError,
        triangles: app.world.renderer.info.render.triangles, wires: app.experiment.wires.length };
    });
    console.log('frame', info);
    assert.equal(info.lost, false);
    assert.ok(info.triangles > 0);
    assert.ifError(info.error);
    return info;
  }
  async function capture(name) {
    const png = await page.screenshot({ path: join(output, `${name}.png`) });
    // Inspect real screenshot pixels, not the UI bars: reject flat black or
    // solid backgrounds even if the WebGL context still reports success.
    const sample = await page.evaluate(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 240; canvas.height = 100;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 160, 200, 960, 400, 0, 0, 240, 100);
      const rgba = ctx.getImageData(0, 0, 240, 100).data;
      const colors = new Set();
      let green = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        colors.add((r >> 4) * 256 + (g >> 4) * 16 + (b >> 4));
        if (g > 130 && g > r + 30 && g > b + 30) green++;
      }
      return { colors: colors.size, green, lost: window.__app.world.renderer.getContext().isContextLost() };
    }, png.toString('base64'));
    console.log(name, png.length, sample);
    assert.equal(sample.lost, false);
    assert.ok(png.length > 20_000 && sample.colors > 30, 'empty screenshot');
  }

  await page.evaluate(async () => {
    const app = window.__app;
    const a = await app.addPart('8bit Input', -0.118, 0);
    const b = await app.addPart('8bit Display', 0.118, 0);
    a.properties.十进制 = 0x53;
    for (let i = 0; i < 8; i++) app.experiment.addWire(a.id, i, b.id, i, '蓝色导线');
    app.select(null);
    app.syncWires();
    const { camera, controls } = app.world;
    controls.target.set(0, a.position.y + 0.02, 0);
    camera.position.set(0, controls.target.y + 0.55, 0.036);
    camera.zoom = 1.32;
    camera.updateProjectionMatrix();
    controls.update();
  });
  for (const [mode, [label, text]] of [['DEC', '83'], ['BIN', '01010011'], ['HEX', '53'], ['ASCII', 'S']].entries()) {
    await page.evaluate(mode => {
      const app = window.__app;
      app.experiment.elements[1].properties.状态 = mode;
      app.simulate(false);
    }, mode);
    assert.equal((await settle()).wires, 8);
    const panels = await page.evaluate(() => {
      const app = window.__app;
      return app.experiment.elements.map(el => {
        const board = app.elementObjects.get(el.id).userData.byteBoard;
        const lit = fn => board.leds.filter(fn).map(led => led.bitIndex);
        const { mesh, text, texture } = board.readout;
        return { model: el.modelId, text, mode: board.mode, stats: el.statistics,
          attached: !!(mesh.parent?.parent && mesh.visible && texture && mesh.material.map === texture),
          on: lit(led => led.on), glow: lit(led => led.glow.visible),
          emissive: lit(led => led.mesh.material.emissive.getHex() !== 0) };
      });
    });
    console.log('panels', JSON.stringify(panels));
    await capture(`boards-${label}`);
    assert.deepEqual(panels.map(p => [p.mode, p.text]), [['DEC', '83'], [label, text]]);
    assert.equal(panels[1].stats.十进制, 83);
    for (const panel of panels) {
      assert.ok(panel.attached);
      for (const lit of [panel.on, panel.glow, panel.emissive]) assert.deepEqual(lit, [0, 1, 4, 6]);
    }
  }

  await page.evaluate(async () => {
    const app = window.__app;
    app.clearDocument();
    const source = await app.addPart('Battery Source', -0.10, 0, { 电压: 3, 内阻: 0 });
    await app.addPart('Light-Emitting Diode', 0.10, 0);
    app.select(null);
    const { camera, controls } = app.world;
    controls.target.set(0, source.position.y + 0.02, 0);
    camera.position.set(0, controls.target.y + 0.47, 0.31);
    camera.zoom = 1.4;
    camera.updateProjectionMatrix();
    controls.update();
  });
  // Disconnect the lit device, not only the already dark reverse circuit.
  for (const state of ['reverse', 'forward', 'open']) {
    await page.evaluate(state => {
      const app = window.__app;
      const doc = app.experiment;
      const [source, led] = doc.elements;
      if (state === 'open') doc.removeWire(doc.wires[1]);
      else {
        for (const w of doc.wires) doc.removeWire(w);
        const pin = Number(state === 'reverse');
        doc.addWire(source.id, 0, led.id, pin, '红色导线');
        doc.addWire(source.id, 1, led.id, 1 - pin, '黑色导线');
      }
      app.syncWires();
      app.simulate(false);
    }, state);
    assert.equal((await settle()).wires, state === 'open' ? 1 : 2);
    const result = await page.evaluate(() => {
      const app = window.__app;
      const led = app.experiment.elements[1];
      const entry = app.elementObjects.get(led.id).userData.ledGlowNodes?.绿光;
      const saved = JSON.parse(app.experiment.toPlsave().Experiment.StatusSave);
      return { stats: led.statistics, brightness: entry?.level, visible: entry?.light.visible,
        intensity: entry?.light.intensity, emissive: entry?.mainMeshes[0]?.material.emissiveIntensity,
        models: saved.Elements.map(el => el.ModelID), pins: saved.Wires.map(w => w.TargetPin) };
    });
    console.log('led', state, JSON.stringify(result));
    await capture(`led-${state}`);
    assert.deepEqual(result.models, ['Battery Source', 'Light-Emitting Diode']);
    assert.deepEqual(result.pins, state === 'open' ? [0] : state === 'forward' ? [0, 1] : [1, 0]);
    assert.equal(result.visible, state === 'forward');
    assert.equal(result.brightness, result.stats.亮度 ?? 0);
    assert.equal(result.intensity, result.brightness * 2);
    assert.equal(result.emissive, result.brightness);
    if (state === 'forward') assert.ok(result.brightness > 0.2 && result.stats.电流 > 0.002);
    if (state === 'reverse') assert.ok(result.stats.电压 < -2.9 && result.brightness === 0);
    if (state === 'open') assert.deepEqual(result.stats, {});
  }
  assert.deepEqual(errors, []);
  console.log('PASS byte boards and live LED: one page, no WebGL loss or console errors');
} finally {
  console.log('errors', errors);
  try { await browser?.close(); }
  finally { await new Promise(done => server.close(done)); }
  console.log('browser and server closed');
}
