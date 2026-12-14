// Canvas coordinates are a projection of the SI XZ plane, always at Y = 0.
export const WORLD = Object.freeze({ minX: -1.5, maxX: 1.5, minZ: -1, maxZ: 1 });
export const MAX_OBJECTS = 16;
export const MAX_MAGNETS = 4;
export const MODELS = Object.freeze({
  positive: { kind: "charge", modelId: "Positive Charge", label: "正电荷", symbol: "+", chargeC: 1e-7, test: false },
  negative: { kind: "charge", modelId: "Negative Charge", label: "负电荷", symbol: "−", chargeC: -1e-7, test: false },
  "positive-test": { kind: "charge", modelId: "Positive Test Charge", label: "正试探电荷", symbol: "+", chargeC: 1e-12, test: true },
  "negative-test": { kind: "charge", modelId: "Negative Test Charge", label: "负试探电荷", symbol: "−", chargeC: -1e-12, test: true },
  magnet: { kind: "barMagnet", label: "条形磁铁" },
  compass: { kind: "compass", label: "指南针" },
});
export const QUALITY = Object.freeze({
  low: { columns: 9, rows: 7, seeds: 4, maxSegments: 64, segmentLengthM: 0.035, lineBudget: 24 },
  medium: { columns: 15, rows: 11, seeds: 6, maxSegments: 100, segmentLengthM: 0.025, lineBudget: 32 },
  high: { columns: 21, rows: 15, seeds: 8, maxSegments: 160, segmentLengthM: 0.015, lineBudget: 40 },
});

export function createObject(id, type, position) {
  if (!MODELS[type]) throw new Error("未知电磁对象类型");
  const object = { id, type, position: clampPosition(position) };
  if (MODELS[type].kind === "charge") return { ...object, velocity: [0, 0, 0] };
  return { ...object, angleDegrees: type === "magnet" ? 90 : 0,
    strengthAm2: type === "magnet" ? 1 : 0.1, lengthM: 0.45 };
}

export function clampPosition([x, _y, z]) {
  return [Math.max(WORLD.minX, Math.min(WORLD.maxX, x)), 0,
    Math.max(WORLD.minZ, Math.min(WORLD.maxZ, z))];
}

export function directionVector(angleDegrees) {
  const radians = angleDegrees * Math.PI / 180;
  return [Math.sin(radians), 0, Math.cos(radians)];
}

export function createViewport(width, height) {
  const scale = Math.max(1, Math.min((width - 64) / 3, (height - 64) / 2));
  return {
    scale,
    toCanvas: ([x, _y, z]) => [width / 2 + x * scale, height / 2 - z * scale],
    toWorld: (x, y) => [(x - width / 2) / scale, 0, (height / 2 - y) / scale],
  };
}

/** Build bounded engine queries, never duplicate field/force physics in JS. */
export function buildRequest(objects, settings, probe, selectedId) {
  const quality = QUALITY[settings.quality] ?? QUALITY.low;
  const charges = objects.filter((object) => MODELS[object.type].kind === "charge");
  const magnets = objects.filter((object) => object.type === "magnet");
  const compasses = objects.filter((object) => object.type === "compass");
  const grid = [];
  for (let row = 0; row < quality.rows; row++) {
    for (let col = 0; col < quality.columns; col++) {
      grid.push({ position: [WORLD.minX + (col + 0.5) * 3 / quality.columns, 0,
        WORLD.minZ + (row + 0.5) * 2 / quality.rows] });
    }
  }
  const selected = objects.find((object) => object.id === selectedId);
  const queries = [...grid, { position: probe }];
  if (selected) queries.push({ position: selected.position, excludeBodyId: selected.id });
  const fieldLines = [];
  const config = {
    integrator: settings.integrator,
    segmentLengthM: quality.segmentLengthM,
    maxSegments: quality.maxSegments,
    bounds: { min: [-1.5, -0.35, -1], max: [1.5, 0.35, 1] },
  };
  if (settings.showLines && settings.showElectric) {
    const sources = charges.filter((charge) => !MODELS[charge.type].test);
    // Reserve eight interior seeds when a uniform E field is enabled.
    const budget = quality.lineBudget - (settings.electricEnabled ? 8 : 0);
    const perSource = Math.min(quality.seeds, Math.floor(budget / Math.max(1, sources.length)));
    for (const charge of sources) {
      for (let seed = 0; seed < perSource; seed++) {
        const angle = seed * 2 * Math.PI / perSource;
        fieldLines.push({
          field: "electric", direction: Math.sign(MODELS[charge.type].chargeC),
          start: clampPosition([charge.position[0] + 0.045 * Math.cos(angle), 0,
            charge.position[2] + 0.045 * Math.sin(angle)]), config,
        });
      }
    }
    if (settings.electricEnabled) {
      for (const z of [-0.75, -0.25, 0.25, 0.75]) {
        // Trace both ways from the interior so every uniform E angle is visible.
        for (const direction of [1, -1]) {
          fieldLines.push({ field: "electric", start: [0, 0, z], direction, config });
        }
      }
    }
  }
  if (settings.showLines && settings.showMagnetic) {
    const perMagnet = Math.min(quality.seeds, Math.floor(quality.lineBudget / Math.max(1, magnets.length)));
    for (const magnet of magnets) {
      const axis = directionVector(magnet.angleDegrees);
      for (let seed = 0; seed < perMagnet; seed++) {
        const direction = seed % 2 === 0 ? 1 : -1;
        const side = seed < 2 ? -1 : 1;
        const axial = direction * (magnet.lengthM / 2 + 0.045);
        const lateral = side * 0.05;
        fieldLines.push({ field: "magnetic", direction,
          start: clampPosition([magnet.position[0] + axis[0] * axial + axis[2] * lateral, 0,
            magnet.position[2] + axis[2] * axial - axis[0] * lateral]), config });
      }
    }
    if (settings.magneticEnabled) {
      for (const x of [-0.8, 0, 0.8]) {
        fieldLines.push({ field: "magnetic", start: [x, 0, 0], direction: 1,
          config: { ...config, maxSegments: Math.min(32, quality.maxSegments) } });
      }
    }
  }
  const request = {
    charges: charges.map((charge) => ({
      id: charge.id, bodyId: charge.id, modelId: MODELS[charge.type].modelId,
      position: charge.position, velocity: charge.velocity,
    })),
    barMagnets: magnets.map((magnet) => ({
      // Segment IDs have their own range. bodyId always identifies the scene object.
      id: magnet.id * 16, bodyId: magnet.id, position: magnet.position,
      axis: directionVector(magnet.angleDegrees), lengthM: magnet.lengthM,
      strengthAm2: magnet.strengthAm2, segmentCount: 4,
    })),
    compasses: compasses.map((compass) => ({
      id: compass.id, bodyId: compass.id, position: compass.position,
      direction: directionVector(compass.angleDegrees), strengthAm2: compass.strengthAm2,
    })),
    minimumDistanceM: 0.01,
    uniformElectricField: settings.electricEnabled
      ? { strengthVPerM: settings.electricStrength, angleDegrees: settings.electricAngle } : null,
    uniformMagneticField: settings.magneticEnabled
      ? { strengthTesla: settings.magneticStrength, direction: settings.magneticDirection } : null,
    fieldQueries: queries, fieldLines,
  };
  return { request, gridCount: grid.length, probeIndex: grid.length,
    selectedIndex: selected ? grid.length + 1 : null };
}
