import { describe, expect, it } from 'vitest';
import {
  BASE_MAP_IMAGE,
  DEFAULT_CALIBRATION,
  WIKI_WORLD_BOUNDS,
  affineFromBounds,
  fitAffine,
  imageCornersMercatorUnit,
  imageToWorld,
  mercatorUnitToWorld,
  parseCalibration,
  percentToWorld,
  worldToImage,
  worldToMercatorUnit,
  worldToPercent,
  type Affine,
  type Calibration,
  type ControlPoint,
  type WorldPoint,
} from './index';

const cal = DEFAULT_CALIBRATION;
const b = WIKI_WORLD_BOUNDS;

/** Deterministic PRNG so failures reproduce. */
function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function randomWorld(rand: () => number): WorldPoint {
  return { x: b.minX + rand() * (b.maxX - b.minX), y: b.minY + rand() * (b.maxY - b.minY) };
}

/** A rotated, anisotropically scaled, flipped, shifted world → image transform. */
function knownAffine(): Affine {
  const theta = (1.7 * Math.PI) / 180;
  const sx = 0.0031;
  const sy = -0.00305; // y flip
  return [
    sx * Math.cos(theta),
    -sy * Math.sin(theta),
    1043.5,
    sx * Math.sin(theta),
    sy * Math.cos(theta),
    1188.25,
  ];
}

function apply(a: Affine, p: WorldPoint) {
  return { px: a[0] * p.x + a[1] * p.y + a[2], py: a[3] * p.x + a[4] * p.y + a[5] };
}

function cpsFor(a: Affine, worlds: WorldPoint[], noise = 0, seed = 1): ControlPoint[] {
  const rand = rng(seed);
  return worlds.map((w, i) => {
    const img = apply(a, w);
    return {
      world: w,
      image: { px: img.px + (rand() - 0.5) * 2 * noise, py: img.py + (rand() - 0.5) * 2 * noise },
      label: `p${i + 1}`,
    };
  });
}

describe('round trips', () => {
  it('world → image → world stays within 1 cm across the whole map (default and fitted calibrations)', () => {
    const fitted: Calibration = { ...cal, affine: knownAffine() };
    const rand = rng(42);
    for (const c of [cal, fitted]) {
      for (let i = 0; i < 2_000; i++) {
        const w = randomWorld(rand);
        const back = imageToWorld(c, worldToImage(c, w));
        expect(Math.abs(back.x - w.x)).toBeLessThan(1);
        expect(Math.abs(back.y - w.y)).toBeLessThan(1);
      }
    }
  });

  it('percent → world → percent is exact to 1e-9 %, and the world → percent → world trip stays within 1 cm', () => {
    const rand = rng(7);
    for (let i = 0; i < 1_000; i++) {
      const pct = { x: 2.5 + rand() * 95, y: 2.5 + rand() * 95 };
      const again = worldToPercent(cal, percentToWorld(cal, pct));
      expect(again.x).toBeCloseTo(pct.x, 9);
      expect(again.y).toBeCloseTo(pct.y, 9);
      const w = randomWorld(rand);
      const back = percentToWorld(cal, worldToPercent(cal, w));
      expect(Math.abs(back.x - w.x)).toBeLessThan(1);
      expect(Math.abs(back.y - w.y)).toBeLessThan(1);
    }
  });

  it('percent corners are the wiki bounds, with game +y pointing down the image', () => {
    const tl = percentToWorld(cal, { x: 0, y: 0 });
    expect(tl.x).toBeCloseTo(b.minX, 6);
    expect(tl.y).toBeCloseTo(b.minY, 6);
    const br = percentToWorld(cal, { x: 100, y: 100 });
    expect(br.x).toBeCloseTo(b.maxX, 6);
    expect(br.y).toBeCloseTo(b.maxY, 6);
    // Centre of the map image is the centre of the bounds.
    const mid = percentToWorld(cal, { x: 50, y: 50 });
    expect(mid.x).toBeCloseTo((b.minX + b.maxX) / 2, 6);
    expect(mid.y).toBeCloseTo((b.minY + b.maxY) / 2, 6);
  });

  it('mercator unit ↔ world round trips, and the mercator square never leaves [0.25, 0.75] for the image', () => {
    const rand = rng(3);
    for (let i = 0; i < 1_000; i++) {
      const w = randomWorld(rand);
      const m = worldToMercatorUnit(cal, w);
      expect(m.u).toBeGreaterThanOrEqual(0.25 - 1e-12);
      expect(m.u).toBeLessThanOrEqual(0.75 + 1e-12);
      expect(m.v).toBeGreaterThanOrEqual(0.25 - 1e-12);
      expect(m.v).toBeLessThanOrEqual(0.75 + 1e-12);
      const back = mercatorUnitToWorld(cal, m);
      expect(Math.abs(back.x - w.x)).toBeLessThan(1);
      expect(Math.abs(back.y - w.y)).toBeLessThan(1);
    }
  });

  it('mercator placement preserves aspect for non-square images', () => {
    const wide: Calibration = {
      ...cal,
      imageWidth: 4000,
      imageHeight: 2000,
      affine: affineFromBounds(b, 4000, 2000, false),
    };
    const [tl, tr, br, bl] = imageCornersMercatorUnit(wide);
    expect(tl).toEqual({ u: 0.25, v: 0.375 });
    expect(tr).toEqual({ u: 0.75, v: 0.375 });
    expect(br).toEqual({ u: 0.75, v: 0.625 });
    expect(bl).toEqual({ u: 0.25, v: 0.625 });
  });

  it('a y-flipped bounds affine puts maxY at the top edge', () => {
    const flipped: Calibration = {
      ...cal,
      affine: affineFromBounds(b, BASE_MAP_IMAGE.width, BASE_MAP_IMAGE.height, true),
    };
    const top = worldToImage(flipped, { x: b.minX, y: b.maxY });
    expect(top.px).toBeCloseTo(0, 9);
    expect(top.py).toBeCloseTo(0, 9);
    const w = { x: 100_000, y: -200_000 };
    const back = imageToWorld(flipped, worldToImage(flipped, w));
    expect(back.x).toBeCloseTo(w.x, 6);
    expect(back.y).toBeCloseTo(w.y, 6);
  });
});

describe('fitAffine', () => {
  it('recovers a known rotated, flipped transform exactly from 3 points', () => {
    const a = knownAffine();
    const fit = fitAffine(cpsFor(a, [{ x: -300_000, y: -300_000 }, { x: 400_000, y: -250_000 }, { x: 0, y: 350_000 }]));
    fit.affine.forEach((v, i) => expect(v).toBeCloseTo(a[i]!, 9));
    expect(fit.rmsPx).toBeLessThan(1e-6);
    expect(fit.maxPx).toBeLessThan(1e-6);
    expect(fit.residualsPx).toHaveLength(3);
  });

  it('recovers the default bounds calibration from points taken off it', () => {
    const rand = rng(11);
    const worlds = Array.from({ length: 8 }, () => randomWorld(rand));
    const fit = fitAffine(cpsFor(cal.affine, worlds));
    fit.affine.forEach((v, i) => expect(v).toBeCloseTo(cal.affine[i]!, 9));
  });

  it('with noisy clicks, lands close to the truth and reports the noise as residuals', () => {
    const a = knownAffine();
    const rand = rng(99);
    const worlds = Array.from({ length: 12 }, () => randomWorld(rand));
    const fit = fitAffine(cpsFor(a, worlds, 3, 5));
    // Prediction error anywhere on the map stays near the click noise.
    for (let i = 0; i < 200; i++) {
      const w = randomWorld(rand);
      const truth = apply(a, w);
      const got = apply(fit.affine, w);
      expect(Math.hypot(got.px - truth.px, got.py - truth.py)).toBeLessThan(4);
    }
    expect(fit.rmsPx).toBeGreaterThan(0.5);
    expect(fit.rmsPx).toBeLessThan(4.3); // ≤ max noise √2 · 3
    expect(fit.maxPx).toBeGreaterThanOrEqual(fit.rmsPx);
    const rms = Math.sqrt(fit.residualsPx.reduce((s, r) => s + r * r, 0) / fit.residualsPx.length);
    expect(rms).toBeCloseTo(fit.rmsPx, 12);
  });

  it('flags the one mis-picked point with the largest residual', () => {
    const a = knownAffine();
    const rand = rng(21);
    const cps = cpsFor(a, Array.from({ length: 8 }, () => randomWorld(rand)));
    cps[4] = { ...cps[4]!, image: { px: cps[4]!.image.px + 120, py: cps[4]!.image.py - 80 } };
    const fit = fitAffine(cps);
    const worst = fit.residualsPx.indexOf(fit.maxPx);
    expect(worst).toBe(4);
  });

  it('works at real world magnitudes without losing precision', () => {
    const a = knownAffine();
    const worlds = [
      { x: -324_600, y: -375_000 },
      { x: 425_300, y: -375_000 },
      { x: 425_300, y: 375_000 },
      { x: -324_600, y: 375_000 },
      { x: 50_000.5, y: 0.25 },
    ];
    const fit = fitAffine(cpsFor(a, worlds));
    expect(fit.maxPx).toBeLessThan(1e-6);
  });

  it('throws on fewer than 3 points', () => {
    expect(() => fitAffine([])).toThrow(/at least 3/);
    expect(() => fitAffine(cpsFor(knownAffine(), [{ x: 0, y: 0 }, { x: 1, y: 1 }]))).toThrow(/at least 3/);
  });

  it('throws on collinear or coincident world points', () => {
    const a = knownAffine();
    const line = [{ x: 0, y: 0 }, { x: 100_000, y: 50_000 }, { x: 200_000, y: 100_000 }, { x: -50_000, y: -25_000 }];
    expect(() => fitAffine(cpsFor(a, line))).toThrow(/collinear/);
    const same = [{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }];
    expect(() => fitAffine(cpsFor(a, same))).toThrow(/same world position/);
  });

  it('throws when the image points are collinear (the fit would not invert)', () => {
    const cps: ControlPoint[] = [
      { world: { x: 0, y: 0 }, image: { px: 100, py: 100 }, label: 'a' },
      { world: { x: 100_000, y: 0 }, image: { px: 200, py: 200 }, label: 'b' },
      { world: { x: 0, y: 100_000 }, image: { px: 300, py: 300 }, label: 'c' },
    ];
    expect(() => fitAffine(cps)).toThrow(/singular/);
  });

  it('throws on non-finite coordinates, naming the point', () => {
    const cps = cpsFor(knownAffine(), [{ x: 0, y: 0 }, { x: 100_000, y: 0 }, { x: 0, y: 100_000 }]);
    cps[1] = { ...cps[1]!, world: { x: Number.NaN, y: 0 } };
    expect(() => fitAffine(cps)).toThrow(/Control point 2 \(p2\)/);
  });
});

describe('parseCalibration', () => {
  const good = (): Record<string, unknown> => JSON.parse(JSON.stringify({
    ...cal,
    controlPoints: [{ world: { x: 1, y: 2 }, image: { px: 3, py: 4 }, label: 'Home base' }],
    residualPx: 1.25,
  }));

  it('accepts the default calibration and a fitted one, unchanged', () => {
    expect(parseCalibration(JSON.parse(JSON.stringify(cal)))).toEqual(cal);
    const g = good();
    expect(parseCalibration(g)).toEqual(g);
  });

  it('round trips what the tool exports (fit → JSON → parse)', () => {
    const cps = cpsFor(knownAffine(), [{ x: -1e5, y: -1e5 }, { x: 2e5, y: -5e4 }, { x: 0, y: 3e5 }, { x: 1e5, y: 1e5 }], 2);
    const fit = fitAffine(cps);
    const out: Calibration = { ...cal, affine: fit.affine, controlPoints: cps, residualPx: fit.rmsPx };
    expect(parseCalibration(JSON.parse(JSON.stringify(out)))).toEqual(out);
  });

  it.each([
    ['not an object', [], /expected a JSON object/],
    ['missing key', (() => { const g = good(); delete g.affine; return g; })(), /missing key "affine"/],
    ['unknown key', { ...good(), flipY: true }, /unknown key "flipY"/],
    ['empty imageId', { ...good(), imageId: '' }, /imageId/],
    ['zero width', { ...good(), imageWidth: 0 }, /positive/],
    ['string height', { ...good(), imageHeight: '2400' }, /imageHeight must be a finite number/],
    ['short affine', { ...good(), affine: [1, 0, 0, 0, 1] }, /6 numbers/],
    ['NaN in affine', { ...good(), affine: [1, 0, null, 0, 1, 0] }, /affine\[2\]/],
    ['singular affine', { ...good(), affine: [1, 2, 0, 2, 4, 0] }, /singular/],
    ['controlPoints not array', { ...good(), controlPoints: {} }, /controlPoints must be an array/],
    ['bad control point world', { ...good(), controlPoints: [{ world: { x: 1 }, image: { px: 0, py: 0 }, label: '' }] }, /controlPoints\[0\]\.world\.y/],
    ['control point no label', { ...good(), controlPoints: [{ world: { x: 1, y: 1 }, image: { px: 0, py: 0 } }] }, /label/],
    ['negative residual', { ...good(), residualPx: -1 }, /residualPx/],
  ])('rejects %s', (_name, json, msg) => {
    expect(() => parseCalibration(json)).toThrow(msg);
  });
});
