// colorhash/test/run.mjs — plain assertions, exit non-zero on failure
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LAB = join(dirname(fileURLToPath(import.meta.url)), '..', 'lab.html');

export function coreSource() {
  return readFileSync(LAB, 'utf8').split('/*CORE-START*/')[1].split('/*CORE-END*/')[0];
}
export function loadCore() { return new Function(`${coreSource()}; return CORE;`)(); }

let failed = 0;
export function check(name, fn) {
  try { fn(); console.log(`ok   ${name}`); }
  catch (e) { failed++; console.error(`FAIL ${name}: ${e.message}`); }
}
// NaN-hostile on purpose: NaN comparisons must FAIL, never pass silently.
export const approx = (a, b, tol = 1e-4) => {
  if (!(Math.abs(a - b) <= tol)) throw new Error(`${a} !~ ${b} (tol ${tol})`);
};

const C = loadCore();
check('core loads without DOM', () => { if (typeof C.fnv1a !== 'function') throw new Error('no fnv1a'); });
check('every CORE export is a function or table', () => {
  for (const [k, v] of Object.entries(C))
    if (v === undefined) throw new Error(`${k} undefined`);
});
check('no DOM/UI refs in core', () => {
  // v6 launders DOM access through $() and bare setTimeout — plain
  // /document\./ misses them, so match the laundered forms too.
  if (/\bdocument\.|\bwindow\.|\$\(|setTimeout|innerHTML|classList/.test(coreSource()))
    throw new Error('DOM/UI reference inside CORE');
});
check('oklab red matches Ottosson reference', () => {
  const [L, a, b] = C.linToOklab(...C.hexToLin('#ff0000'));   // spread: linToOklab takes 3 scalars
  approx(L, 0.627955, 1e-3); approx(a, 0.224863, 1e-3); approx(b, 0.125846, 1e-3);
});

import vectors from '../vectors.json' with { type: 'json' };
for (const v of vectors.hash) {
  check(`fnv1a ${JSON.stringify(v.input)}`, () => {
    const h = C.fnv1a(v.input);
    if (h !== parseInt(v.fnv1a32, 16)) throw new Error(`${h.toString(16)} != ${v.fnv1a32}`);
    if (h % 12 !== v.mod12) throw new Error(`bucket ${h % 12} != ${v.mod12}`);
  });
}

check('brettel preserves white', () => {
  const w = C.brettelTritan([1, 1, 1]); w.forEach(v => approx(v, 1, 5e-3));
});
check('brettel is idempotent', () => {
  const x = C.brettelTritan([0.7, 0.2, 0.4]); const y = C.brettelTritan(x);
  x.forEach((v, i) => approx(v, y[i], 5e-3));
});
check('brettel collapses a tritan confusion pair', () => {
  const d = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const before = d([0.1, 0.1, 0.9], [0.4, 0.5, 0.1]);
  const after = d(C.brettelTritan([0.1, 0.1, 0.9]), C.brettelTritan([0.4, 0.5, 0.1]));
  if (after > before * 0.8) throw new Error(`no compression: ${after} vs ${before}`);
});
check('brettelTritanAt endpoints', () => {
  const x = [0.3, 0.6, 0.2];
  C.brettelTritanAt(x, 0).forEach((v, i) => approx(v, x[i]));
  C.brettelTritanAt(x, 1).forEach((v, i) => approx(v, C.brettelTritan(x)[i]));
});

check('warmWhitePoint leaves red alone and attenuates blue most', () => {
  const p = C.warmWhitePoint(4000);
  const out = p([1, 1, 1]);
  approx(out[0], 1.0, 1e-9);
  if (!(out[1] < out[0] && out[2] < out[1]))
    throw new Error(`expected R > G > B attenuation, got ${out}`);
  approx(out[1], 205.82 / 255, 0.01);
  approx(out[2], 166.11 / 255, 0.01);
});
check('warmWhitePoint is identity at 6500K', () => {
  const out = C.warmWhitePoint(6500)([0.4, 0.5, 0.6]);
  approx(out[0], 0.4, 0.02); approx(out[1], 0.5, 0.02); approx(out[2], 0.6, 0.02);
});
check('warmWhitePoint clamps into gamut', () => {
  for (const v of C.warmWhitePoint(4000)([1, 1, 1])) {
    if (!(v >= 0 && v <= 1)) throw new Error(`out of gamut: ${v}`);
  }
});
check('both projection sets carry exactly one white-point entry', () => {
  const before = 1 + 2 * C.INTERACTIVE_SEVS.length + C.INTERACTIVE_SEVS.length;
  if (C.projections(C.INTERACTIVE_SEVS).length !== before + 1)
    throw new Error('projections() must gain exactly one entry');
  if (C.personalProjections({ protan: .1, deutan: .7, tritan: 0 }).length !== 5)
    throw new Error('personalProjections must be identity + 3 CVD + 1 white point');
});
check('the white point attacks blue-yellow, which is why it replaced the lightness floor', () => {
  // A pair separated only on b degrades under a warm shift; a pair separated on L does not.
  const p = C.warmWhitePoint(4000);
  const blueish = C.lchToHex(0.6, 0.15, 250), yellowish = C.lchToHex(0.6, 0.15, 90);
  const dBefore = Math.abs(C.linToOklab(...C.hexToLin(blueish))[2] - C.linToOklab(...C.hexToLin(yellowish))[2]);
  const dAfter = Math.abs(C.linToOklab(...p(C.hexToLin(blueish)))[2] - C.linToOklab(...p(C.hexToLin(yellowish)))[2]);
  if (!(dAfter < dBefore)) throw new Error(`warm shift must compress b: ${dBefore} -> ${dAfter}`);
});

// Task 1 (v8): this asserted a raw-ΔEok magnitude (d > 0.07) against the isotropic
// metric. pairDist now returns threshold units, so that number no longer means
// anything; Task 5 re-establishes a collapse-detection assertion against the new
// packer's own scoring. The NaN-safety half of this is still covered by the
// "pairDist is NaN-hostile" check above.
check('pairDist refuses two different projection sets', () => {
  // index-for-index comparison is only meaningful within one projection set. Task 8's
  // capacityHeadroom can hand it a palette pack (interactive sevs) and a personal fit;
  // that must be a loud failure, not a plausible-looking min over a misaligned prefix.
  const cell = { L: 0.60, C: 0.15, h: 120 };
  const a = C.candidateSurfaceLabs(cell, C.projections(C.INTERACTIVE_SEVS));
  const b = C.candidateSurfaceLabs(cell, C.personalProjections({ protan: 0.7, deutan: 0.25, tritan: 0 }));
  if (a.length === b.length) throw new Error('test is vacuous: same lengths');
  let msg = null;
  try { C.pairDist(a, b); } catch (e) { msg = e.message; }
  if (msg === null) throw new Error('no throw on mismatched projection sets');
  if (!/mismatch/.test(msg)) throw new Error(`unhelpful error: ${msg}`);
});
check('pack is deterministic', () => {
  const p1 = C.optimizePalette({ n: 8, rotation: 0, vib: 45 });
  const p2 = C.optimizePalette({ n: 8, rotation: 0, vib: 45 });
  if (JSON.stringify(p1) !== JSON.stringify(p2)) throw new Error('nondeterministic');
});
check('surfaceColors respects bands', () => {
  const s = C.surfaceColors({ L: 0.88, C: 0.15, h: 198 });
  const Ld = C.linToOklab(...s.dark)[0];               // spread — linToOklab takes 3 scalars
  if (Number.isNaN(Ld)) throw new Error('NaN L');
  if (Ld < C.BANDS.dark[0] - 0.02 || Ld > C.BANDS.dark[1] + 0.02) throw new Error(`dark L ${Ld}`);
});
check('candidates respect the theme-ground floor', () => {
  const cells = C.optimizePalette({ n: 12, rotation: 0, vib: 45 });
  for (const cell of cells) {
    const v = C.variantsFor(cell);
    if (C.contrastRatio(v.dark, '#2e3440') < 3.0) throw new Error(`dark-fg ${v.dark} < 3:1 on nord`);
    if (C.contrastRatio(v.light, '#eff1f5') < 3.0) throw new Error(`light-fg ${v.light} < 3:1 on latte`);
  }
});
// regression: lattice cells arrive as raw OKLab (a, b) rather than (C, h) — v6's
// labToHexClamped path. surfaceColors must keep reading them as-is.
check('lattice-shaped cells still render', () => {
  const cell = { L: 0.62, a: -0.03, b: 0.08 };
  const v = C.variantsFor(cell);
  const expect = C.linToHex(C.oklabToLin(cell.L, cell.a, cell.b));
  if (v.bg !== expect) throw new Error(`bg ${v.bg} != ${expect}`);
  for (const k of ['light', 'dark', 'led'])
    if (!/^#[0-9a-f]{6}$/.test(v[k])) throw new Error(`${k} = ${v[k]}`);
});
check('jitter is gone; bg equals identity hex', () => {
  if ('jitterVec' in C) throw new Error('jitterVec still exported');
  const cell = { L: 0.60, C: 0.17, h: 6 };
  const idHex = C.lchToHex(cell.L, cell.C, cell.h);
  if (C.variantsFor(cell).bg !== idHex) throw new Error('bg != identity');
});

const V2 = [[0.74,0.171,0],[0.60,0.172,6],[0.42,0.127,42],[0.88,0.070,48],[0.56,0.116,78],
  [0.74,0.155,102],[0.88,0.150,198],[0.79,0.138,228],[0.56,0.128,240],[0.65,0.167,246],
  [0.42,0.156,258],[0.51,0.172,354]].map(([L,C_,h]) => ({L, C: C_, h}));
check('scoreSurfaces reproduces the adversarially-verified numbers on v2', () => {
  const s = C.scoreSurfaces(V2);
  // Binding constraint is BRETTEL TRITAN on pair (2,11): 0.0864 hex-quantized /
  // 0.0871 unquantized. (The research's 9.5 headline was Machado-only from bg
  // hexes — it does NOT describe this function's output.)
  approx(s.identity.worst, 0.087, 0.005);
  if (s.dark.worst > 0.06) throw new Error(`dark ${s.dark.worst}`);   // verified 0.052-0.057; margin is thin — don't tighten
  if (!(s.worst < s.identity.worst)) throw new Error('worst must come from a variant surface');
});

/* ---------- Task 1: per-axis, per-surface threshold metric ---------- */
check('sizeInflation is 1.0 at the 2 degree reference', () => {
  const f = C.sizeInflation(2.0);
  approx(f[0], 1.0, 1e-9); approx(f[1], 1.0, 1e-9); approx(f[2], 1.0, 1e-9);
});
check('sizeInflation reproduces the recon 3.58 to 2.06 degree factors', () => {
  // Stone ND(50,s) = C + K/s. The K/C ratios were solved from the recon's own
  // published factors, so this test is the derivation running backwards.
  const at = d => C.sizeInflation(d);
  const r = i => at(2.06)[i] / at(3.58)[i];
  approx(r(0), 1.029, 0.002); approx(r(1), 1.055, 0.002); approx(r(2), 1.097, 0.002);
});
check('axisThresholds: screen text is inflated, LED lightness is discounted', () => {
  const id = C.axisThresholds('id'), light = C.axisThresholds('light'), led = C.axisThresholds('led');
  approx(id[0], 4.51, 1e-9); approx(id[1], 1.90, 1e-9); approx(id[2], 1.90, 1e-9);
  // 0.4 degrees is far below the 2 degree reference, so text thresholds RISE
  if (!(light[0] > id[0] * 1.2)) throw new Error(`light tL ${light[0]} not inflated`);
  if (!(light[2] > light[1])) throw new Error('b must inflate more than a (K/C is larger)');
  // near-abutting emissive: lightness is amplified, so its threshold FALLS
  // 2.06 degrees is just over the 2.0 reference, so LED thresholds carry a ~0.2%
  // deflation on top of LED_L_WEIGHT. Tolerance is 1e-2 to admit it ON PURPOSE:
  // tightening this to 1e-9 forces SUBTENSE.led out of axisThresholds and makes
  // the table entry decorative.
  approx(led[0], 4.51 * 0.60, 1e-2);
  approx(led[1], 1.90, 1e-2);
});
check('pairDist is in threshold units: 1.0 means one reference JND', () => {
  // one surface, one projection: a pure-L pair separated by exactly tL scores 1.0
  const tL = C.axisThresholds('id')[0] / 100;
  const a = new Float64Array([0.50, 0, 0]);
  const b = new Float64Array([0.50 + tL, 0, 0]);
  approx(C.pairDist(a, b, 1), 1.0, 1e-6);
});
check('pairDist weights chroma about 2.4x more than lightness per OKLab unit', () => {
  const a = new Float64Array([0.50, 0, 0]);
  const dL = new Float64Array([0.51, 0, 0]);
  const da = new Float64Array([0.50, 0.01, 0]);
  const ratio = C.pairDist(a, da, 1) / C.pairDist(a, dL, 1);
  approx(ratio, 4.51 / 1.90, 1e-6);
});
check('pairDist still fails loudly on a projection-set mismatch', () => {
  let threw = false;
  try { C.pairDist(new Float64Array(12), new Float64Array(24), 1); } catch (e) { threw = true; }
  if (!threw) throw new Error('length mismatch must throw, not silently min over a prefix');
});
check('pairDist rejects an nProj too small for the array (would index past SURFACES)', () => {
  // 48 = SURFACES.length(4) * nProj(4) * 3, but claiming nProj=2 divides evenly
  // (48 % 6 === 0) without actually describing this array — SURFACES[(i/3/nProj)|0]
  // would run past index 3 and read AXIS_T[undefined]. Must be caught at the door,
  // with a message that names nProj, not a TypeError from deep inside the loop.
  let msg = null;
  try { C.pairDist(new Float64Array(48), new Float64Array(48), 2); } catch (e) { msg = e.message; }
  if (msg === null) throw new Error('no throw on an nProj too small for the array');
  if (!/nProj/.test(msg)) throw new Error(`unhelpful error: ${msg}`);
});
check('pairDist is NaN-hostile', () => {
  const a = new Float64Array([NaN, 0, 0]), b = new Float64Array([0, 0, 0]);
  const d = C.pairDist(a, b, 1);
  if (!Number.isNaN(d) && d !== Infinity)
    throw new Error(`NaN input produced a plausible ${d} — it must not look like a real distance`);
});

/* ---------- Task 3: the LED surface, corrected ---------- */
check('padOccupiedLin scales the ENCODED byte but returns LINEAR', () => {
  // Fix round 1 (Task 8 Finding 0b): padOccupiedLin used to return the scaled byte
  // AS-IS (gamma-encoded), while every other surface value in this file is linear —
  // linToHex(padOccupiedLin(x)) was silently encoding a second time and came out
  // BRIGHTER than the input. The physics being modelled is still byte-space scaling
  // (decoding BEFORE scaling would be the v7 black-LED bug's sibling — a
  // comfort-floor cell's byte would round to PWM 0): byte 128 -> floor(128*0.55)
  // = 70 -> duty 70/255 ENCODED, decoded once at the very end because the return
  // value is linear.
  const srgbDecode = v => v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  const out = C.padOccupiedLin(C.hexToLin('#808080'));
  approx(out[0], srgbDecode(70 / 255), 0.004);
});
check('linToHex(padOccupiedLin(x)) does not brighten the input', () => {
  // The bug this replaces: encoding an already-encoded value comes out brighter,
  // not dimmer, than a plain scale — the opposite of what "occupied key" should do.
  const before = C.linToHex(C.hexToLin('#3070a0'));
  const after = C.linToHex(C.padOccupiedLin(C.hexToLin('#3070a0')));
  const lum = hex => { const [r, g, b] = C.hexToLin(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  if (!(lum(after) < lum(before)))
    throw new Error(`occupied rendering must be dimmer: ${before} -> ${after}`);
});
check('LED preserves identity chroma instead of forcing 0.40', () => {
  const s = C.surfaceColors({ L: 0.55, C: 0.06, h: 250 });
  const [, a, b] = C.linToOklab(...s.led);
  const chroma = Math.hypot(a, b);
  if (chroma > 0.20) throw new Error(`low-chroma cell rendered at chroma ${chroma}; v7 forced 0.40`);
});
check('LED_L_FLOOR is applied to the PALETTE colour, before OCCUPIED_SCALE', () => {
  // led-ramp measured the floor as the OKLab L of the palette byte (26 -> pixel
  // 14 -> PWM 4). Testing the 0.55-scaled value instead demands byte >= 48 and
  // rejects cells that are fine.
  const justAbove = C.oklabToLin(C.LED_L_FLOOR + 0.01, 0, 0).map(v => Math.max(0, Math.min(1, v)));
  const justBelow = C.oklabToLin(C.LED_L_FLOOR - 0.01, 0, 0).map(v => Math.max(0, Math.min(1, v)));
  if (!C.ledLitEnough(justAbove)) throw new Error('a cell above the floor was rejected');
  if (C.ledLitEnough(justBelow)) throw new Error('a cell below the floor was accepted');
});
check('no candidate LED rendering is black', () => {
  const projs = C.personalProjections({ protan: .15, deutan: .7, tritan: 0 });
  const cand = C.buildCandidates(0.18, projs, C.labsAllVisions);
  if (cand.length < 200) throw new Error(`only ${cand.length} candidates — filter is too strict`);
  for (const c of cand) {
    const led = C.linToHex(C.surfaceColors(c).led);
    if (led === '#000000') throw new Error(`black LED at L${c.L} h${c.h}`);
  }
});
check('candidates avoid the pad obstacles', () => {
  const projs = C.personalProjections({ protan: .15, deutan: .7, tritan: 0 });
  const cand = C.buildCandidates(0.18, projs, C.labsAllVisions);
  for (const c of cand) {
    for (const obs of C.PAD_OBSTACLES) {
      const d = C.pairDist(
        C.candidateSurfaceLabs(c, projs),
        C.candidateSurfaceLabs({ ...C.labToLch(C.linToOklab(...C.hexToLin(obs))) }, projs),
        projs.length);
      if (d < 1.0) throw new Error(`candidate at L${c.L} h${c.h} collides with obstacle ${obs}`);
    }
  }
});

/* ---------- Task 4: bands become parameters ---------- */
check('the light band floor is a parameter over the theme-anchored range', () => {
  approx(C.bandsFor(0.30).light[0], 0.30, 1e-9);
  approx(C.bandsFor(0.44).light[0], 0.44, 1e-9);
  approx(C.bandsFor(0.30).light[1], 0.62, 1e-9);   // upper bound is fixed
  approx(C.bandsFor(0.44).dark[0], 0.60, 1e-9);    // dark band never moves
});
check('0.44 is the Catppuccin Latte text anchor', () => {
  // v6 chose 0.44 because it matches Latte's own text lightness to 0.0045, so
  // coloured names carry the same visual weight as ordinary text. That is an
  // aesthetic principle, which is why it became a taste axis rather than a constant.
  const latteText = C.linToOklab(...C.hexToLin('#4c4f69'))[0];
  approx(latteText, 0.44, 0.006);
});
check('a wider band gives the light surface more lightness extent', () => {
  const cell = { L: 0.42, C: 0.12, h: 250 };
  const narrow = C.linToOklab(...C.surfaceColors(cell, C.bandsFor(0.44)).light)[0];
  const wide   = C.linToOklab(...C.surfaceColors(cell, C.bandsFor(0.30)).light)[0];
  if (!(wide < narrow)) throw new Error('a lower floor must darken the darkest light-fg cell');
});
check('every band choice still clears the theme-ground contrast floor', () => {
  for (const floor of [0.30, 0.36, 0.44]) {
    const projs = C.personalProjections({ protan: .15, deutan: .7, tritan: 0 });
    const cand = C.buildCandidates(0.18, projs, C.labsAllVisions, C.bandsFor(floor));
    if (!cand.length) throw new Error(`no candidates at light floor ${floor}`);
    for (const c of cand) {
      const s = C.surfaceColors(c, C.bandsFor(floor));
      if (C.contrastRatio(C.linToHex(s.light), C.GROUNDS.light) < C.MIN_GROUND_CONTRAST)
        throw new Error(`light-fg below 3:1 at floor ${floor}, L${c.L} h${c.h}`);
    }
  }
});
check('ledLitEnough actually rejects a cell when the LED band floor sits below LED_L_FLOOR', () => {
  // Task 3's review found ledLitEnough rejects zero candidates at the default bands
  // (BANDS.led floor 0.32 is already above LED_L_FLOOR 0.218, so the guard never
  // binds). Build a bands object whose LED floor sits below LED_L_FLOOR and confirm
  // the guard actually fires against it, rather than being untested-in-anger.
  const lowBands = { ...C.bandsFor(0.30), led: [0.10, 0.95] };
  // t=0 picks the band floor exactly (bandL(band, 0) === band[0]); a low-L, low-C
  // cell lands near t=0, so its led rendering should sit at ~0.10, below the 0.218 floor.
  const cell = { L: 0.42, C: 0.03, h: 250 };
  const surf = C.surfaceColors(cell, lowBands);
  if (C.ledLitEnough(surf.led)) throw new Error('guard did not fire: expected rejection under a below-floor band');
});

/* ---------- quiz state: one threaded object, no module-level mutation ---------- */
check('newQuizState starts empty and uncalibrated', () => {
  const q = C.newQuizState();
  if (q.fit !== null) throw new Error('not a fresh quiz');
});
check('applyPrior resets to a fresh fit', () => {
  // Task 9b: quiz.jud is gone (nothing produced it once judgmentTables/answerDuelPure were
  // retired) -- this test used to also assert q.jud got cleared; that assertion is gone with
  // the field, not migrated, since there is no longer anything for it to say.
  const q2 = C.applyPriorPure(C.newQuizState(), 'deutan');
  if (q2.fit === null || q2.fit.dEok === undefined) throw new Error('no fit after a prior');
});
check('applyPrior lands the fit on the prior severities', () => {
  const q = C.applyPriorPure(C.newQuizState(), 'deutan');
  approx(q.fit.deutan, 0.70, 0.03);   // zero judgments: the prior term is the whole loss
  approx(q.fit.tritan, 0, 0.03);
});
check('restoreFit lands the restored fit', () => {
  const q = C.newQuizState();
  // Task 9 shape: restoreFitPure takes whatever parseCalCode returns — { fit, params }.
  const q2 = C.restoreFitPure(q, { fit: { protan: 0, deutan: 0.55, tritan: 0, dEok: 0.06 }, params: null });
  if (q2.fit.deutan !== 0.55) throw new Error(`restored fit lost: ${q2.fit.deutan}`);
});
check('parseCalCode caps dEok at the fit grid ceiling (0.18)', () => {
  // CONTROLLER RULING: dEok stays CLAMP-to-0.18 (accept dEok <= 1, clamp; reject only
  // unparseable/out-of-envelope) — same semantics as before, new { fit, params } shape.
  // The wire format's field tag stays the literal character "T" (CH2/CH3 are versioned
  // formats already in the wild); the in-memory fit field is fit.dEok, deliberately NOT
  // named S — S is reserved for the ZEST posterior's threshold-unit quantity, a ~30x
  // different scale (fix round 1: a bare-S rename here would let fit.dEok silently
  // stand in for the posterior's S at a Task-7-style call site).
  const r = C.parseCalCode('CH2;p0.00;d0.55;t0.00;T0.5000');
  if (r === null || r.fit.dEok === undefined) throw new Error('missing fit.dEok');   // existence first — NaN-blind comparisons hide absent fields
  if (r.fit.dEok > 0.18) throw new Error(`dEok ${r.fit.dEok}`);
});
check('CH3 round-trips fit and params', () => {
  const fit = { protan: 0.0, deutan: 0.55, tritan: 0.05, dEok: 0.0623 };
  const r = C.parseCalCode(C.calCode(fit, { n: 14, rotation: 12, vib: 60 }));
  if (!r.fit || r.fit.deutan === undefined) throw new Error('missing fit fields');
  approx(r.fit.deutan, 0.55); approx(r.fit.dEok, 0.0623, 1e-3);
  if (!r.params || r.params.n !== 14 || r.params.rotation !== 12 || r.params.vib !== 60) throw new Error('params lost');
});
check('CH2 still parses (params null)', () => {
  const r = C.parseCalCode('CH2;p0.00;d0.55;t0.00;T0.0600');
  if (r.params !== null) throw new Error('params should be null');
  if (r.fit.deutan === undefined) throw new Error('missing deutan');
  approx(r.fit.deutan, 0.55, 1e-9);
});
check('CH4 round-trips the severity weights and sensitivity', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  let p2 = C.newPosterior2(cand, projs.length, env, 'none');
  p2 = C.posterior2Update(p2, C.RGSEV_GRID.map(s => 3.0*Math.exp(-2.2*s)), false);
  const fit = { protan: 0, deutan: 0, tritan: 0, dEok: 0.06 };
  const code = C.calCode(fit, { n: 12, rotation: 0, vib: 45 }, p2);
  if (!code.startsWith('CH4;')) throw new Error(`not CH4: ${code}`);
  const parsed = C.parseCalCode(code);
  if (!parsed) throw new Error('CH4 did not parse');
  if (!parsed.observer) throw new Error('no observer block');
  const w = C.binSevWeights(p2);
  for (let k = 0; k < w.length; k++) approx(parsed.observer.sevWeights[k], w[k], 5e-3);
  approx(parsed.observer.S, C.posteriorMean(C.marginalS(p2)), 5e-3);
});
check('two different observers produce different CH4 codes', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const fit = { protan: 0, deutan: 0, tritan: 0, dEok: 0.06 };
  const params = { n: 12, rotation: 0, vib: 45 };
  let strict = C.newPosterior2(cand, projs.length, env, 'none');
  let lax = C.newPosterior2(cand, projs.length, env, 'none');
  const probe = C.RGSEV_GRID.map(s => 3.0*Math.exp(-2.2*s));
  for (let i = 0; i < 6; i++) {
    strict = C.posterior2Update(strict, probe, false);
    lax = C.posterior2Update(lax, probe, true);
  }
  if (C.calCode(fit, params, strict) === C.calCode(fit, params, lax))
    throw new Error('CH4 is blind to the measurement -- the CH3 defect survives');
});
check('CH3, CH2 and CH1 still parse', () => {
  if (!C.parseCalCode('CH3;p0.00;d0.00;t0.00;T0.0600;n12;r0;v45')) throw new Error('CH3 broke');
  if (!C.parseCalCode('CH2;p0.25;d0.70;t0.00;T0.0600')) throw new Error('CH2 broke');
  if (!C.parseCalCode('CH1;p0.25;d0.70;t0.00;j0.03')) throw new Error('CH1 broke');
});
check('observer.worstPair is present, positive, and reproducible from the exported hex (spec 7.7)', () => {
  // The personal marginalised worst pair -- the quantity the packer actually optimises --
  // is not the same quantity as `scores` (population-wide, raw dEok, checked elsewhere).
  // margWorstFromHex must be independently reproducible from nothing but out.cells +
  // the observer block, exactly (not just to within 8-bit hex-quantisation rounding),
  // because it is sourced from the hex the export already carries.
  const p = C.optimizePalette({ n: 8, rotation: 0, vib: 45 });
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  let p2 = C.newPosterior2(cand, projs.length, env, 'none');
  p2 = C.posterior2Update(p2, C.RGSEV_GRID.map(s => 3.0*Math.exp(-2.2*s)), false);
  const out = C.emitPalette(p, { mode: 'palette', n: 8, rotation: 0, vib: 45 },
                            { protan: 0, deutan: 0, tritan: 0, dEok: 0.06 }, p2, 'none');
  if (!(out.observer.worstPair > 0)) throw new Error(`worstPair not positive: ${out.observer.worstPair}`);
  if (out.observer.worstPairUnits !== 'threshold') throw new Error(`worstPairUnits: ${out.observer.worstPairUnits}`);
  const w = C.binSevWeights(p2);
  const independent = C.margWorstFromHex(out.cells, C.MARG_SEV, w);
  approx(out.observer.worstPair, independent, 1e-9);
});
check('generator.lightFloor is exported and matches the light band actually in use', () => {
  // Fix round (Task 12): check_palette.py hardcoded a light floor of 0.40 against the
  // lab's real default of 0.30 (DEFAULT_LIGHT_FLOOR / BANDS.light[0]), and the light
  // floor is also a taste axis the lab can vary per palette -- so a fixed constant
  // silently drifts. The floor must travel with the export, pinned here so it cannot
  // drift again unnoticed.
  const p = C.optimizePalette({ n: 8, rotation: 0, vib: 45 });
  const out = C.emitPalette(p, { mode: 'palette', n: 8, rotation: 0, vib: 45 },
                            { protan: 0, deutan: 0, tritan: 0, dEok: 0.06 });
  if (out.generator.lightFloor == null) throw new Error('generator.lightFloor missing');
  approx(out.generator.lightFloor, C.BANDS.light[0], 1e-9);
});
// capacityHeadroom / findMaxNPure (rev-era, fit.dEok-based) are GONE: Task 7 replaces
// the whole "headroom over a 1.15x dEok bar" concept with a posterior-marginalised
// P(resolve) readout (pResolve/nSafe below). "findMaxNPure agrees with its own headroom
// check" is retired with them — there is no headroom function left for it to agree with;
// its job is superseded by "pResolve is monotone decreasing in n and brackets the target
// at nSafe" further down.

/* ---------- Task 5: a packer worth trusting ---------- */
const CAND = (() => {
  const projs = C.personalProjections({ protan: .15, deutan: .7, tritan: 0 });
  return { cand: C.buildCandidates(0.18, projs, C.labsAllVisions), nProj: projs.length };
})();
// Fix round 1 (Task 6 finding 2): envelope(cand, nProj, 24) alone measures ~1.6s.
// Every ZEST check below needs a posterior built from it; computing it once here and
// threading it through newPosterior's third argument, instead of once per check,
// is what keeps the suite fast enough that people keep running it before committing.
const ZEST_ENV = C.envelope(CAND.cand, CAND.nProj, 24);

check('maximinPack returns cells and its own worst score', () => {
  const r = C.maximinPack(CAND.cand, 12, { seedHue: 0, nProj: CAND.nProj });
  if (r.cells.length !== 12) throw new Error(`got ${r.cells.length} cells`);
  let w = Infinity;
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++)
    w = Math.min(w, C.pairDist(r.cells[i].surfaces, r.cells[j].surfaces, CAND.nProj));
  approx(r.worst, w, 1e-9);   // the reported score must BE the palette's worst pair
});
check('maximinPack is deterministic', () => {
  const a = C.maximinPack(CAND.cand, 12, { seedHue: 0, nProj: CAND.nProj });
  const b = C.maximinPack(CAND.cand, 12, { seedHue: 0, nProj: CAND.nProj });
  if (a.cells.map(c => c.hex).join() !== b.cells.map(c => c.hex).join())
    throw new Error('same inputs must give the same palette — no Math.random in CORE');
});
check('the envelope is monotone non-increasing in n', () => {
  const e = C.envelope(CAND.cand, CAND.nProj, 20);
  for (let n = 7; n <= 20; n++) {
    if (e[n] > e[n - 1] + 1e-12)
      throw new Error(`envelope rose at n=${n}: ${e[n - 1]} -> ${e[n]}`);
  }
});
check('the envelope is at least as good as a single greedy run', () => {
  const e = C.envelope(CAND.cand, CAND.nProj, 14);
  const one = C.maximinPack(CAND.cand, 14, { seedHue: 0, restarts: 1, nProj: CAND.nProj });
  if (!(e[14] >= one.worst - 1e-9))
    throw new Error(`envelope ${e[14]} worse than one greedy run ${one.worst}`);
});
check('packing is stable under a candidate-set perturbation', () => {
  // v7's packer moved up to 7.8% -- sometimes DOWNWARD -- when the candidate set
  // grew by 0.1%, which is impossible for a true optimum and poisoned every
  // differenced number computed from it.
  const grown = CAND.cand.concat(CAND.cand.slice(0, Math.max(1, (CAND.cand.length * 0.001) | 0)));
  const a = C.maximinPack(CAND.cand, 12, { seedHue: 0, nProj: CAND.nProj }).worst;
  const b = C.maximinPack(grown, 12, { seedHue: 0, nProj: CAND.nProj }).worst;
  if (b < a - 1e-9) throw new Error(`a strict superset scored WORSE: ${a} -> ${b}`);
  if (Math.abs(b - a) / a > 0.02) throw new Error(`unstable: ${a} vs ${b}`);
});
check('maximinPack score is monotone non-decreasing in restarts, even for non-nested counts', () => {
  // Evenly-spaced targets (r/restarts) only guarantee this for restart counts
  // where one divides the other -- a fine sweep on this exact fixture found six
  // violations in eighteen non-nested pairs, e.g. restarts=43 scored 2.0896,
  // WORSE than restarts=7's 2.1131, despite 6x the restarts. The fix was the
  // seed sequence itself (radicalInverse2 in lab.html, a van der Corput sweep):
  // its first R targets are a literal prefix -- hence subset -- of its first R'
  // targets for any R' > R, so refining every restart and keeping the best
  // refined result can only hold or improve as restarts grows. This set
  // (1,4,5,7,8,9,10,12,17,23,24,43,48) deliberately includes several pairs where
  // neither count divides the other, which is exactly what the old sweep failed on.
  const restartCounts = [1, 4, 5, 7, 8, 9, 10, 12, 17, 23, 24, 43, 48];
  let prev = -Infinity;
  for (const restarts of restartCounts) {
    const { worst } = C.maximinPack(CAND.cand, 12, { seedHue: 0, nProj: CAND.nProj, restarts });
    if (worst < prev - 1e-9)
      throw new Error(`restarts=${restarts} scored ${worst}, worse than a smaller restarts count's ${prev}`);
    prev = worst;
  }
});
check('n=12 under the deutan prior clears a measured lower bound', () => {
  // Re-establishes the score expectation Task 1 deleted (it asserted a raw-ΔEok
  // magnitude that pairDist's move to threshold units made meaningless). Measured
  // against this packer on 2026-08-21: worst = 2.12908 (threshold units), vs. the
  // v7 packer's 1.90648 on the identical candidate set — an 11.7% improvement,
  // squarely inside the 4.8-19.3% shortfall the brief measured elsewhere.
  //
  // The bound moved up from an earlier 1.94 (measured against a select-then-refine
  // packer that scored only 1.99683 here) once fix-round-1 corrected a real defect:
  // selecting the winning restart by its CONSTRUCTION score and refining only that
  // one made the packer non-monotone in `restarts` -- more restarts could score
  // WORSE, because a first-improvement swap's final basin depends on where it
  // started, and construction-best does not predict refinement-best. Refining
  // every restart and comparing REFINED scores raised the achievable floor to
  // 2.12908 and made the result monotone non-decreasing in `restarts`.
  //
  // 2.06 sits ~3.2% below the measured value: real headroom against restart/env
  // noise, but still comfortably above v7's 1.90648, so a regression back toward
  // v7-quality (or back to select-then-refine's 1.99683) still trips this. This is
  // a LOWER BOUND, never an equality -- a heuristic maximin search cannot certify
  // it found the true optimum, only report the best it happened to find.
  //
  // Re-measured after fix-round-2 replaced the evenly-spaced seed sweep with a
  // van der Corput one (see radicalInverse2 in lab.html): the value at the
  // default restarts=48 is unchanged, 2.12908, so this bound stands as-is.
  const r = C.maximinPack(CAND.cand, 12, { seedHue: 0, nProj: CAND.nProj });
  if (!(r.worst > 2.06)) throw new Error(`worst ${r.worst} did not clear the 2.06 lower bound`);
});

/* ---------- Task 6: the ZEST estimator ---------- */
check('the likelihood is a logistic in LINEAR distance with a guess floor', () => {
  // v8-rev1 wrote a probit in LOG distance -- a different function family. At
  // sigma 0.30 that made the posterior overconfident: nominal 50% intervals
  // covered the truth 33% of the time, so the band was itself false precision.
  //
  // CONTROLLER CORRECTION: pCorrect(0, S) is NOT exactly GUESS_RATE. The slope
  // term is sigma*S (scale-relative), so (0-S)/(sigma*S) = -1/sigma for every S
  // -- pCorrect(0, S) is a fixed ~1.6 points above chance, independent of S. This
  // is the documented behavior of the spec's chosen family, not a bug: fixing it
  // would require a different family, which is exactly the error rev1 made. Do
  // not "fix" this later without re-deriving sigma against the new family.
  const chance0 = C.GUESS_RATE + (1 - C.GUESS_RATE - C.LAPSE)/(1 + Math.exp(1/C.SLOPE));
  approx(C.pCorrect(0, 3), chance0, 1e-9);
  approx(C.pCorrect(0, 9), chance0, 1e-9);   // scale-relative slope: independent of S
  if (!(chance0 > C.GUESS_RATE && chance0 - C.GUESS_RATE < 0.02))
    throw new Error(`d=0 sits at ${chance0}, not near chance`);
  approx(C.pCorrect(1e6, 3), 1 - C.LAPSE, 1e-6);           // huge difference -> ceiling
  approx(C.pCorrect(3, 3), C.GUESS_RATE + (1 - C.GUESS_RATE - C.LAPSE) * 0.5, 1e-9);
});
check('p at threshold is the informative placement, not chance', () => {
  const p = C.pCorrect(3, 3);
  if (!(p > 0.70 && p < 0.76)) throw new Error(`p at d=S is ${p}; expected ~0.735`);
});
check('the posterior grid is derived from the envelope, not hardcoded', () => {
  // rev1 hardcoded S in [0.4, 4.0]; the measured span is ~1.8-8.85, so the grid
  // did not contain the answer.
  const post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  if (!(post.grid[0] < ZEST_ENV[24] && post.grid[post.grid.length - 1] > ZEST_ENV[6]))
    throw new Error(`grid [${post.grid[0]}, ${post.grid[post.grid.length - 1]}] misses [${ZEST_ENV[24]}, ${ZEST_ENV[6]}]`);
});
check('newPosterior accepts a precomputed envelope and matches the default path', () => {
  // envelope(cand, nProj, 24) is expensive (~1.6s); a caller that already has it
  // (Task 7's per-trial construction) must be able to thread it through instead
  // of paying for a second computation. This is the one check in the block that
  // legitimately re-pays that cost once, to prove the no-env fallback path agrees
  // with the threaded-env path.
  const a = C.newPosterior(CAND.cand, CAND.nProj);
  const b = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  if (a.grid.length !== b.grid.length) throw new Error('grid length mismatch');
  for (let i = 0; i < a.grid.length; i++)
    if (a.grid[i] !== b.grid[i]) throw new Error(`grid[${i}] differs: ${a.grid[i]} vs ${b.grid[i]}`);
});
check('a correct answer at threshold moves the posterior up, an error moves it down', () => {
  const post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  const m0 = C.posteriorMean(post);
  const up = C.posteriorMean(C.posteriorUpdate(post, m0, false));   // "same" when different -> less sensitive
  const dn = C.posteriorMean(C.posteriorUpdate(post, m0, true));
  if (!(up > m0)) throw new Error('an error must raise the sensitivity estimate');
  if (!(dn < m0)) throw new Error('a correct answer must lower it');
});
check('the posterior narrows with consistent answers', () => {
  let post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  const sd0 = C.posteriorSdLog(post);
  for (let i = 0; i < 20; i++) post = C.posteriorUpdate(post, 3.0, true);
  if (!(C.posteriorSdLog(post) < sd0 * 0.7)) throw new Error('20 consistent answers must narrow it');
});
check('one lapse cannot dominate the posterior', () => {
  let post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  for (let i = 0; i < 10; i++) post = C.posteriorUpdate(post, 3.0, true);
  const before = C.posteriorMean(post);
  const after = C.posteriorMean(C.posteriorUpdate(post, 100, false));   // impossible miss
  if (Math.abs(Math.log(after / before)) > 0.35)
    throw new Error(`one absurd error moved the estimate by ${Math.log(after / before)} nats`);
});
check('the posterior lives in threshold units, an order of magnitude above a plausible legacy dEok', () => {
  // Fix round 1, finding 1: fit.dEok (the legacy raw-ΔEok calibration threshold) and
  // this posterior's S (threshold units) are NOT the same quantity, and a bare rename
  // that made both spellable as "S" would let one silently stand in for the other at
  // a Task-7-style call site (e.g. nForS(env, fit.dEok) would read every observer as
  // maximally sensitive, no error, a perfectly plausible-looking N=24). This check is
  // crude on purpose: it converts "a reader must notice the units" into "the suite
  // notices" by asserting the two scales stay separated by at least an order of
  // magnitude, using 0.06 (the legacy default, see refitPure/T_DEFAULT) as the
  // plausible dEok value.
  const PLAUSIBLE_DEOK = 0.06;
  const post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  if (!(post.grid[0] > 10 * PLAUSIBLE_DEOK))
    throw new Error(`posterior floor ${post.grid[0]} is not >=10x a plausible dEok (${PLAUSIBLE_DEOK}) — S and dEok have collapsed toward the same scale`);
});
check('newQuizState carries the ZEST scaffold and no fit object carries both T and S', () => {
  const q = C.newQuizState();
  if (q.post !== null) throw new Error('post should start null — no cand/nProj at construction time');
  if (q.phase !== 'prior') throw new Error(`phase ${q.phase}, want 'prior'`);
  if (!Array.isArray(q.trials) || q.trials.length !== 0) throw new Error('trials should start as []');
  // Read the WHOLE file, not just the CORE slice: fit.T could survive in UI code
  // after CORE-END, and the rename must be total. (coreSource() alone would pass
  // vacuously here since nothing exports __source — see task-6 controller notes.)
  const whole = readFileSync(LAB, 'utf8');
  if (/fit\.T\b/.test(whole)) throw new Error('fit.T survives somewhere — S is the only sensitivity');
  // Fix round 1, finding 1: the legacy raw-ΔEok field must NOT be spelled fit.S either
  // — that would recreate the exact ambiguity the rename was meant to remove, just
  // under a different name than fit.T. Only the ZEST posterior's quantity is "S".
  if (/fit\.S\b/.test(whole)) throw new Error('fit.S survives somewhere — that recreates the T/S ambiguity under a new name');
});

/* ---------- Task 7: N as a readout (spec §7) ----------
   The user never sets N. Thirty binary answers cannot pin it to +-1 -- a perfectly
   consistent simulated observer with the optimal estimator produces two 30-trial runs
   that agree on N only 13-31% of the time, differing by ~3 colours. That is the
   information ceiling, not a flaw, and it is why this reports a BAND.

   CONTROLLER CORRECTION: the brief's adoptionQuantile()/nBand(...).safe formula --
   posteriorQuantile(post, (P_RESOLVE_TARGET-GUESS_RATE)/(1-GUESS_RATE-LAPSE)) -- is a
   category error. That ratio is the logistic's OUTPUT LEVEL (how far up the psychometric
   curve the target sits), not a posterior quantile; the two share the interval [0,1] and
   nothing else. It is replaced by pResolve()/nSafe(), which marginalise pCorrect over the
   posterior directly -- no quantile of S is needed or correct here. adoptionMargin() keeps
   the derived-multiple diagnostic as a separate, explicitly-a-margin readout. */
check('nForS reads the envelope, with an explicit no-fit branch', () => {
  const env = new Float64Array(25).fill(NaN);
  for (let n = 6; n <= 24; n++) env[n] = 4.0 - (n - 6) * 0.15;
  if (C.nForS(env, 4.0) !== 6) throw new Error('at the top of the curve N must be 6');
  if (C.nForS(env, 0.1) !== 24) throw new Error('a very sensitive observer gets the max');
  if (C.nForS(env, 99) !== null) throw new Error('nothing clears S — must return null, not 6');
});
check('the adoption margin is derived from the stated target, not chosen', () => {
  approx(C.P_RESOLVE_TARGET, 0.90, 1e-9);
  approx(C.adoptionMargin(), 1.522891, 1e-5);
  // It must MOVE if the likelihood constants move -- that is what "derived" means.
  // v7's effective bar was ~1.35-1.4x and rev1's quantile worked out to ~1.19x;
  // this is more conservative than both, which is the point of spec 7.3.
  if (!(C.adoptionMargin() > 1.4)) throw new Error('less conservative than v7 -- see spec 7.3');
});
check('pResolve is monotone decreasing in n and brackets the target at nSafe', () => {
  const post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  let prev = Infinity;
  for (let n = 6; n <= 20; n++) {
    const p = C.pResolve(ZEST_ENV, post, n);
    if (p > prev + 1e-12) throw new Error(`pResolve rose at n=${n}`);
    prev = p;
  }
  const ns = C.nSafe(ZEST_ENV, post);
  if (ns !== null) {
    if (!(C.pResolve(ZEST_ENV, post, ns) >= C.P_RESOLVE_TARGET))
      throw new Error('nSafe does not clear the target');
    if (ns + 1 < ZEST_ENV.length && !Number.isNaN(ZEST_ENV[ns + 1]) &&
        C.pResolve(ZEST_ENV, post, ns + 1) >= C.P_RESOLVE_TARGET)
      throw new Error('nSafe is not the largest clearing size');
  }
});
check('nSafe returns null, not a silent 6, when nothing clears the target', () => {
  // Fix round 1 finding 2: the monotonicity check above guards the null branch
  // behind `if (ns !== null)`, so it never actually exercises "nothing clears the
  // target" -- exactly the case the "never silently fall back to 6" rule protects.
  // A synthetic near-zero-distance envelope needs no packing run: against a
  // realistic posterior grid (built from ZEST_ENV, S roughly 0.9-5.2), a d of
  // 0.001 sits at essentially chance for every S on the grid, so pResolve can
  // never reach P_RESOLVE_TARGET at any n.
  const post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  const hopeless = new Float64Array(25).fill(NaN);
  for (let n = 6; n <= 24; n++) hopeless[n] = 0.001;
  if (C.nSafe(hopeless, post) !== null) throw new Error(`expected null, got ${C.nSafe(hopeless, post)}`);
});
check('nBand reports a band that brackets the safe pick', () => {
  const post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  const b = C.nBand(ZEST_ENV, post);
  if (!(b.lo <= b.safe && b.safe <= b.hi)) throw new Error(`band ${b.lo}-${b.hi} excludes safe ${b.safe}`);
});
check('the band narrows as evidence accumulates', () => {
  let post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  const w0 = C.nBand(ZEST_ENV, post).hi - C.nBand(ZEST_ENV, post).lo;
  for (let i = 0; i < 16; i++) post = C.posteriorUpdate(post, C.posteriorMean(post), i % 4 !== 0);
  const w1 = C.nBand(ZEST_ENV, post).hi - C.nBand(ZEST_ENV, post).lo;
  if (!(w1 <= w0)) throw new Error(`band widened: ${w0} -> ${w1}`);
});
check('consistency scores EXCESS over the achievable entropy floor', () => {
  // A raw log-loss gate at 0.62 flags a FLAWLESS simulated observer 72% of the
  // time at 20 trials, because ZEST places every trial near the informative point
  // by construction and the entropy floor sits right there.
  //
  // CONTROLLER CORRECTION: Math.random() is banned in CORE, but this is a test file --
  // still, an inherently probabilistic gate ('< 0.20') fed by a nondeterministic
  // generator is a flaky test waiting to happen in a suite this small. Use a tiny
  // deterministic LCG seeded by a literal instead.
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const perfect = [];
  for (let i = 0; i < 20; i++) perfect.push({ d: 3.0, correct: rnd() < C.pCorrect(3.0, 3.0), pModel: C.pCorrect(3.0, 3.0) });
  const x = C.excessLogLoss(perfect);
  if (!(x < 0.20)) throw new Error(`a model-consistent observer scored excess ${x}`);
});
check('the stopping state is keyed to S-informative trials, not total judgements', () => {
  const post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  if (C.quizState(post, 3).converged) throw new Error('3 trials cannot be converged');
  // "settled", never "converged": 12-16 real threshold trials do not converge anything.
  if (/converged/i.test(C.quizState(post, 14).label)) throw new Error('do not say "converged" at 14 trials');
});

check('contrastRatio black/white = 21', () => approx(C.contrastRatio('#000000', '#ffffff'), 21, 0.01));
check('cell-1 bg picks black text', () => {
  const r = C.bgTextFor('#d14a72');
  if (r.text !== '#000000') throw new Error(`picked ${r.text}`);
  approx(r.ratio, 4.93, 0.05);
});

/* ---------- Task 10: palette.json export + self-test panel ---------- */
check('emitPalette matches schema', () => {
  const p = C.optimizePalette({ n: 8, rotation: 0, vib: 45 });
  const out = C.emitPalette(p, { mode: 'palette', n: 8, rotation: 0, vib: 45 },
                            { protan: 0, deutan: 0, tritan: 0, dEok: 0.06 });
  if (out.colorhash !== 1) throw new Error('version');
  if (out.hash.n !== out.cells.length) throw new Error('hash.n mismatch');
  for (const c of out.cells)
    for (const k of ['bg', 'bgText', 'lightFg', 'darkFg', 'led'])
      if (!/^#[0-9a-f]{6}$/.test(c[k])) throw new Error(`${k} not hex: ${c[k]}`);
  if (!('identity' in out.scores && 'darkFg' in out.scores)) throw new Error('scores');
});
check('selfTest is green on a fresh pack', () => {
  const vec = JSON.parse(readFileSync(new URL('../vectors.json', import.meta.url)));
  const bad = C.runSelfTest(vec).filter(r => !r.pass);
  if (bad.length) throw new Error(bad.map(b => b.name).join(','));
});

/* ---------- Task 8: the block-grid stimulus ---------- */
check('composeGrid fills 12 slots in reading order and wrapping is allowed', () => {
  // Fix round 1 (Minor): this used to assert only slots.length === 12 -- reading
  // order and wrapping were comment-only claims. Pinning them for real: seed 0 with
  // this cellIdx/markedPair is deterministic (see "pure function of its seed"
  // below), and slots[5] (row 1, col 2 -- the last column of its row) landing on
  // the same fill value as slots[6] (row 2, col 0 -- the first column of the next
  // row) IS a run that wraps a row edge, not just an unexercised claim about one.
  // Chris's own sketch wraps: A A B B C C ... laid down in order at 3 per row.
  // v8-rev2 forbade wrapping runs, which made the stimulus LESS like the pad.
  // Wrapping stays; the QUESTION was sharpened instead (Task 9).
  const g = C.composeGrid([0, 1, 2, 3, 4, 5, 6], [1, 2], 0);
  if (g.slots.length !== 12) throw new Error(`${g.slots.length} slots`);
  if (g.slots.some(v => v === null || v === undefined))
    throw new Error(`every slot must be filled in reading order, got ${JSON.stringify(g.slots)}`);
  if (!(g.slots[5] === g.slots[6]))
    throw new Error(`expected a run wrapping the row1/row2 edge (slots[5]==slots[6]), got ${JSON.stringify(g.slots)}`);
});
check('the marked pair is orthogonally adjacent in the grid', () => {
  const g = C.composeGrid([0, 1, 2, 3, 4, 5, 6], [1, 2], 0);
  const [p, q] = g.marked;
  const rp = (p / 3) | 0, cp = p % 3, rq = (q / 3) | 0, cq = q % 3;
  if (Math.abs(rp - rq) + Math.abs(cp - cq) !== 1)
    throw new Error(`marked slots ${p},${q} are not orthogonally adjacent`);
});
check('the marked slots hold the two cells under test', () => {
  const g = C.composeGrid([10, 11, 12, 13, 14, 15, 16], [11, 14], 3);
  const [p, q] = g.marked;
  const pair = new Set([g.slots[p], g.slots[q]]);
  if (!(pair.has(11) && pair.has(14))) throw new Error('marked slots do not carry the tested pair');
});
check('composeGrid is a pure function of its seed', () => {
  const a = C.composeGrid([0, 1, 2, 3, 4, 5, 6], [1, 2], 7);
  const b = C.composeGrid([0, 1, 2, 3, 4, 5, 6], [1, 2], 7);
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('same seed must give the same grid');
  const c = C.composeGrid([0, 1, 2, 3, 4, 5, 6], [1, 2], 8);
  if (JSON.stringify(a) === JSON.stringify(c)) throw new Error('a different seed must vary the layout');
});
check('composeGrid never places the marked cells outside the marked slots', () => {
  const g = C.composeGrid([0, 1, 2, 3, 4, 5, 6], [1, 2], 5);
  const [p, q] = g.marked;
  for (let s = 0; s < g.slots.length; s++) {
    if (s === p || s === q) continue;
    if (g.slots[s] === 1 || g.slots[s] === 2)
      throw new Error(`cell under test leaked into unmarked slot ${s}`);
  }
});
check('GRID is 4 rows by 3 columns and DEFAULT_PX_PER_KEY is physically consistent', () => {
  if (C.GRID.rows !== 4 || C.GRID.cols !== 3) throw new Error(`GRID ${JSON.stringify(C.GRID)}`);
  const { pitch, cap, bezel } = C.DEFAULT_PX_PER_KEY;
  if (pitch !== 72 || cap !== 68 || bezel !== 4) throw new Error(`DEFAULT_PX_PER_KEY ${JSON.stringify(C.DEFAULT_PX_PER_KEY)}`);
  if (cap + bezel !== pitch) throw new Error(`cap+bezel must equal pitch: ${cap}+${bezel} != ${pitch}`);
});

/* ---------- Task 8 fix round 1 ---------- */
check('composeGrid\'s RNG divides by 0x80000000, not 0x7fffffff (Finding 1)', () => {
  // The LCG masks its state to [0, 0x7fffffff] with "& 0x7fffffff" -- that mask CAN
  // produce 0x7fffffff itself. Dividing by 0x7fffffff then returns exactly 1.0, one
  // past the intended [0,1) range; (rng()*adj.length)|0 becomes adj.length, indexing
  // one past the end of the adjacency array (undefined), and the very next line
  // (destructuring marked[0]/marked[1]) throws. Divide by the next power of two
  // instead so the worst-case masked state still lands strictly below 1.
  const src = coreSource();
  const m = src.match(/const rng = [^\n]*/);
  if (!m) throw new Error("could not find composeGrid's rng line in CORE");
  if (!/\/ 0x80000000\)/.test(m[0]))
    throw new Error(`rng does not divide by 0x80000000: ${m[0]}`);
  if (!(0x7fffffff / 0x80000000 < 1))
    throw new Error('0x80000000 does not actually clear the boundary — math itself is wrong');
});
check('composeGrid never throws across a wide seed sweep, including negative seeds', () => {
  // Cheap regression for Finding 1 (can't hit the exact masked-state boundary
  // through the public seed argument without walking the LCG's full 2^31-state
  // period — infeasible in a test) and the Minor "negative seed" ask. This at
  // least proves the fix holds over every seed anyone will plausibly pass
  // (the seed is quiz.trials.length, which starts at 0 and only grows) plus a
  // negative sweep. Was QUIZ.jud.length before Task 9b retired the judgment log.
  for (let seed = -500; seed < 2000; seed++) {
    const g = C.composeGrid([0, 1, 2, 3, 4, 5, 6], [1, 2], seed);
    if (g.slots.length !== 12 || g.marked.length !== 2)
      throw new Error(`seed ${seed} produced a malformed grid`);
  }
});
check('composeGrid throws instead of silently leaving undefined slots when the filler pool is empty (Finding 2)', () => {
  // others = cellIdx.filter(not A/B) -- if cellIdx holds ONLY the marked pair,
  // others is empty and the old code did others[oi++ % 0], i.e. others[NaN] ===
  // undefined, silently violating "every slot filled". composeGrid is a general
  // CORE export (the brief's own edge-case list names "fewer cells than slots"),
  // not just today's caller, which happens to have a slider enforcing min="6".
  let threw = false;
  try { C.composeGrid([1, 2], [1, 2], 0); }
  catch (e) { threw = true; }
  if (!threw) throw new Error('composeGrid with no filler cells must throw, not silently fill with undefined');
});
check('the achromatic marker keeps contrast even at the top of BANDS.led, after padOccupiedLin (Finding 3 / Risk A)', () => {
  // The grid renders the LED surface, whose band tops out at BANDS.led[1] (0.95) --
  // well above the identity surface's 0.881 ceiling an earlier draft of this fix
  // cited as the reason near-white was unreachable. That argument doesn't apply to
  // the LED surface. What actually caps it is rendering through padOccupiedLin
  // (Finding 0's fix) instead of the old fake-display path: verify that, don't
  // just trust it. L=0.881 (LGRID's own ceiling) with near-zero chroma is the
  // closest a real candidate gets to white on this surface.
  const brightest = C.surfaceColors({ L: 0.881, C: 0.001, h: 0 }).led;
  const hex = C.linToHex(C.padOccupiedLin(brightest));
  const vsWhite = C.contrastRatio(hex, '#ffffff'), vsBlack = C.contrastRatio(hex, '#000000');
  if (!(vsWhite > 2 && vsBlack > 2))
    throw new Error(`marker ring would lose contrast at ${hex}: vs white ${vsWhite.toFixed(2)}, vs black ${vsBlack.toFixed(2)}`);
});

/* ---------- Task 9: trial construction and the question ---------- */
check('surfacePairs ranks by the pair distance ON THAT SURFACE, not the 4-surface min', () => {
  const { cells } = C.maximinPack(CAND.cand, 12, { nProj: CAND.nProj });
  const onLed = C.surfacePairs(cells, 'led', CAND.nProj, 3);
  const onLight = C.surfacePairs(cells, 'light', CAND.nProj, 3);
  const key = p => `${p.i},${p.j}`;
  if (onLed.map(key).join() === onLight.map(key).join())
    throw new Error('two surfaces returned the same ranking — selection is not surface-restricted');
  for (const p of onLed) {
    if (!(p.d > 0)) throw new Error('surface distance must be positive');
  }
});
check('a trial records the distance on the surface it showed', () => {
  const { cells } = C.maximinPack(CAND.cand, 12, { nProj: CAND.nProj });
  const q = C.newQuizState();
  // rev 8: nextTrial needs a joint posterior (posterior2Update-shaped), not the old 1-D
  // one -- see Task 8's dBySev guard.
  q.post = C.newPosterior2(CAND.cand, CAND.nProj, ZEST_ENV, 'none');
  const t = C.nextTrial(q, cells, ZEST_ENV, CAND.nProj);
  const direct = C.surfacePairs(cells, t.surface, CAND.nProj, 99)
    .find(p => p.i === t.pair.i && p.j === t.pair.j);
  approx(t.d, direct.d, 1e-9);
});
check('catch trials exist and are excluded from the posterior', () => {
  let q = C.newQuizState();
  q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV);
  const before = C.posteriorMean(q.post);
  q = C.answerTrial(q, { isCatch: true, d: 99, surface: 'light', pair: { i: 0, j: 1 } }, false);
  approx(C.posteriorMean(q.post), before, 1e-12);
  if (!q.catchFails) throw new Error('a failed catch must be recorded somewhere');
});
check('trial budget follows the binding surface, and never probes identity', () => {
  const { cells } = C.maximinPack(CAND.cand, 12, { nProj: CAND.nProj });
  // rev 8: nextTrial/answerTrial need a joint posterior now.
  let q = C.newQuizState(); q.post = C.newPosterior2(CAND.cand, CAND.nProj, ZEST_ENV, 'none');
  const seen = {};
  for (let i = 0; i < 16; i++) {
    const t = C.nextTrial(q, cells, ZEST_ENV, CAND.nProj);
    seen[t.surface] = (seen[t.surface] || 0) + 1;
    q = C.answerTrial(q, t, true);
  }
  if (seen.id) throw new Error('identity binds 0% of pairs — no trial should probe it');
  if (!seen.led) throw new Error('the pad must get some trials even though it rarely binds');
  if (!(seen.light + (seen.dark || 0) > seen.led))
    throw new Error('the budget must favour the surfaces that actually bind');
});

/* ---------- Task 10: the phase machine (spec §9) ---------- */
check('the nominal and worst-case budgets are both stated', () => {
  if (C.BUDGET.nominal !== 34 || C.BUDGET.max !== 42)
    throw new Error(`budget ${JSON.stringify(C.BUDGET)} — retries must be counted, not hidden`);
});
check('verification is k-of-m, not any-single-failure', () => {
  // At the adopted quantile SOME failures are EXPECTED: that is what a 90%
  // resolve target means. Dropping N on the first miss would fight the model.
  if (!C.verifyKofM([true, true, false])) throw new Error('2 of 3 must pass');
  if (C.verifyKofM([true, false, false])) throw new Error('1 of 3 must fail');
});
check('a quiz cannot exceed the worst-case budget', () => {
  let q = C.newQuizState();
  const projs = C.personalProjections({ protan: .15, deutan: .7, tritan: 0, S: 3 });
  const cand = C.buildCandidates(0.18, projs, C.labsAllVisions);
  q.post = C.newPosterior(cand, projs.length);
  for (let i = 0; i < 100; i++) q = C.advance(q);
  if (q.trials.length > C.BUDGET.max) throw new Error(`ran ${q.trials.length} trials`);
  if (q.phase !== 'done') throw new Error(`stuck in phase ${q.phase}`);
  // The check above is VACUOUS by itself: advance() never touches quiz.trials (that
  // is nextTrial/answerTrial's job, not bookkeeping's), so trials.length stays 0 and
  // "0 > BUDGET.max" passes trivially whether or not advance ever ran correctly.
  // q.step is the field advance actually increments -- assert it directly so a
  // machine that runs forever, or one that never starts, would actually fail here.
  if (!(q.step > 0)) throw new Error('advance never moved — q.step stayed at 0');
  if (q.step > C.BUDGET.max) throw new Error(`q.step ${q.step} exceeds BUDGET.max`);
});
check('phases run in dependency order', () => {
  // Taste cannot be sampled at equal headroom until S exists, so constraint is first.
  const order = C.PHASES.map(p => p.name);
  if (order.indexOf('constraint') > order.indexOf('taste')) throw new Error('taste before constraint');
  if (order.indexOf('capacity') > order.indexOf('taste')) throw new Error('taste before capacity');
  if (order[order.length - 1] !== 'verify') throw new Error('verification must be last');
});
check('a full run drives both catch kinds, and never exceeds budget', () => {
  // Task 9's review left the identical-pair catch variant unreached (the existing
  // 16-call loop stops before the second catch at n=19). Driving a whole quiz
  // through advance() makes n=19 reachable and both catch kinds checkable.
  const { cells } = C.maximinPack(CAND.cand, 12, { nProj: CAND.nProj });
  let q = C.newQuizState();
  // rev 8: nextTrial/answerTrial need a joint posterior now.
  q.post = C.newPosterior2(CAND.cand, CAND.nProj, ZEST_ENV, 'none');
  q = C.advance(q);   // phase 0 (prior) spends no trials -- moves straight to constraint
  let sawTrivial = false, sawIdentical = false, guard = 0;
  while (q.phase !== 'done' && guard++ < 100) {
    const t = C.nextTrial(q, cells, ZEST_ENV, CAND.nProj);
    if (t.isCatch) {
      if (t.pair.i === t.pair.j) sawIdentical = true; else sawTrivial = true;
    }
    q = C.answerTrial(q, t, true);
    q = C.advance(q);
  }
  if (q.phase !== 'done') throw new Error('quiz never reached done within the guard');
  if (q.step > C.BUDGET.max) throw new Error(`q.step ${q.step} exceeds BUDGET.max`);
  if (!sawTrivial) throw new Error('the trivially-different catch variant never appeared');
  if (!sawIdentical) throw new Error('the identical-pair catch variant never appeared (Task 9 review finding)');
});

/* ---------- Task 11: the taste phase ---------- */
check('taste candidates are packed at the SAME N', () => {
  // v7 varied colourfulness 25%->100% between candidates, which changed chroma
  // 0.14->0.26 -- so the pair differed in prettiness AND in separation, and
  // "which do you prefer" partly re-measured discriminability.
  let q = C.newQuizState(); q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV); q.adoptedN = 12;
  const d = C.nextTasteDuel(q, CAND.cand, CAND.nProj);
  if (d.a.cells.length !== d.b.cells.length) throw new Error('candidates differ in N');
  if (d.a.cells.length !== 12) throw new Error('taste must pack at the adopted N');
});
check('taste duels vary exactly one axis at a time', () => {
  let q = C.newQuizState(); q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV); q.adoptedN = 12;
  const d = C.nextTasteDuel(q, CAND.cand, CAND.nProj);
  const differing = ['hueAnchor', 'chroma', 'lightFloor'].filter(k => d.a.taste[k] !== d.b.taste[k]);
  if (differing.length !== 1) throw new Error(`${differing.length} axes differ: ${differing}`);
  if (differing[0] !== d.axis) throw new Error('the reported axis is not the one that varies');
});
check('headroom difference between candidates is reported, not assumed away', () => {
  let q = C.newQuizState(); q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV); q.adoptedN = 12;
  const d = C.nextTasteDuel(q, CAND.cand, CAND.nProj);
  if (typeof d.headroomDelta !== 'number')
    throw new Error('no continuous lever hits an exact headroom target — report the residual');
});
check('the light-floor axis spans the theme anchor', () => {
  const ax = C.TASTE_AXES.find(a => a.key === 'lightFloor');
  approx(ax.range[0], 0.30, 1e-9);
  approx(ax.range[1], 0.44, 1e-9);
});

// The critical finding this task exists to fix: before `pin`, EVERY restart's swap
// pass refined straight back to the same strong optimum regardless of where it
// started, so all six hue anchors produced byte-identical palettes -- a taste axis
// that showed six identical options. `pin` fixes the anchor cell in slot 0 and
// starts the refinement loop at slot 1, so the anchor actually survives.
check('maximinPack pin holds the anchor cell through refinement -- 6 distinct anchors give 6 distinct palettes', () => {
  const nearestByHue = (cand, target) => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < cand.length; i++) {
      const c = cand[i];
      const dh = Math.min(Math.abs(c.h - target), 360 - Math.abs(c.h - target));
      const d = dh + Math.abs(c.L - 0.64) * 50;
      if (d < bd) { bd = d; bi = i; }
    }
    return bi;
  };
  const anchors = [0, 60, 120, 180, 240, 300];
  const palettes = new Set(anchors.map(hue => {
    const pin = nearestByHue(CAND.cand, hue);
    return C.maximinPack(CAND.cand, 12, { nProj: CAND.nProj, pin }).cells.map(c => c.hex).join(',');
  }));
  if (palettes.size !== 6) throw new Error(`only ${palettes.size}/6 anchors gave distinct palettes`);
});
check('the hue-anchor bracket settles to one of the six anchors after 5 duels', () => {
  let q = C.newQuizState(); q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV); q.adoptedN = 12;
  for (let i = 0; i < 5; i++) {
    const d = C.nextTasteDuel(q, CAND.cand, CAND.nProj);
    if (d.axis !== 'hueAnchor') throw new Error(`duel ${i} axis ${d.axis}, expected hueAnchor`);
    q = C.applyTasteAnswer(q, i % 2 === 0 ? 'a' : 'b');
  }
  const anchors = C.TASTE_AXES.find(a => a.key === 'hueAnchor').anchors;
  if (!anchors.includes(q.taste.hueAnchor)) throw new Error(`settled anchor ${q.taste.hueAnchor} not one of ${anchors}`);
});
check('the chroma axis settles within its stated range after its 4 duels', () => {
  // applyTasteAnswer needs no duel object (it recomputes its own state), so the
  // hue-anchor axis can be fast-forwarded here without paying for its packs.
  let q = C.newQuizState(); q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV); q.adoptedN = 12;
  for (let i = 0; i < 5; i++) q = C.applyTasteAnswer(q, 'a');
  for (let i = 0; i < 4; i++) {
    const d = C.nextTasteDuel(q, CAND.cand, CAND.nProj);
    if (d.axis !== 'chroma') throw new Error(`duel axis ${d.axis}, expected chroma`);
    q = C.applyTasteAnswer(q, 'b');
  }
  const [lo, hi] = C.TASTE_AXES.find(a => a.key === 'chroma').range;
  if (!(q.taste.chroma >= lo - 1e-9 && q.taste.chroma <= hi + 1e-9))
    throw new Error(`settled chroma ${q.taste.chroma} outside [${lo},${hi}]`);
});
check('the light-floor axis settles within its stated range after its 3 duels', () => {
  let q = C.newQuizState(); q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV); q.adoptedN = 12;
  for (let i = 0; i < 9; i++) q = C.applyTasteAnswer(q, 'a');
  for (let i = 0; i < 3; i++) {
    const d = C.nextTasteDuel(q, CAND.cand, CAND.nProj);
    if (d.axis !== 'lightFloor') throw new Error(`duel axis ${d.axis}, expected lightFloor`);
    q = C.applyTasteAnswer(q, 'b');
  }
  const [lo, hi] = C.TASTE_AXES.find(a => a.key === 'lightFloor').range;
  if (!(q.taste.lightFloor >= lo - 1e-9 && q.taste.lightFloor <= hi + 1e-9))
    throw new Error(`settled lightFloor ${q.taste.lightFloor} outside [${lo},${hi}]`);
});
check('hueAnchorCost reports a real, non-negative cost against the unpinned optimum', () => {
  const cost = C.hueAnchorCost(CAND.cand, 12, CAND.nProj, 120);
  if (!(cost.reference > 0) || !(cost.anchored > 0)) throw new Error('packs must be real, positive scores');
  if (!(cost.cost >= -1e-9)) throw new Error(`anchored pack scored BETTER than the unpinned optimum (${cost.cost}) -- suspicious`);
  if (cost.cost > 0.20) throw new Error(`anchor cost ${cost.cost} implausibly large`);
});
check('applyTasteAnswer mutates and returns the same quiz reference (quiz-state convention)', () => {
  let q = C.newQuizState(); q.post = C.newPosterior(CAND.cand, CAND.nProj, ZEST_ENV); q.adoptedN = 12;
  const r = C.applyTasteAnswer(q, 'a');
  if (r !== q) throw new Error('applyTasteAnswer must mutate and return the same reference, like answerTrial/advance');
});

/* ---------- Task 12: demolition ---------- */
check('no deleted symbol survives anywhere in the file', () => {
  const src = readFileSync(LAB, 'utf8');
  for (const dead of ['randomDistortion', 'distortHex', 'buildLattice', 'vstreak',
                      'findMaxNPure', 'p-n', 'p-sp', 'p-v', 'p-h', 'TGRID'])
    if (src.includes(dead)) throw new Error(`${dead} still present`);
});
check('no control writes a quantity the quiz infers', () => {
  const src = readFileSync(LAB, 'utf8');
  if (/<input[^>]*type="range"/.test(src.split('/*CORE-END*/')[1].split('0b')[0]))
    throw new Error('a range input survives in the controls section');
});
check('the self-test exercises the SHIPPING packer', () => {
  // v7's runSelfTest called optimizePalette, which no longer ships. An acceptance
  // criterion that exercises code nobody runs is worthless.
  const src = C.runSelfTest.toString();
  if (src.includes('optimizePalette')) throw new Error('self-test still calls the retired packer');
  if (!src.includes('maximinPack')) throw new Error('self-test must exercise maximinPack');
});
check('the determinism claim is now true', () => {
  const core = coreSource();
  if (/Math\.random/.test(core)) throw new Error('Math.random survives in CORE');
});
check('nSafe returns null when nothing clears, and callers must not paper over it', () => {
  const projs = C.personalProjections({ protan: 0, deutan: 0, tritan: 0 });
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  // A sensitivity far above what any pack can deliver: nothing in 6..24 clears it.
  const impossible = env[6] * 10;
  if (C.nForS(env, impossible) !== null)
    throw new Error('nForS should be null when even n=6 fails');
  // The UI contract: liveN's source of truth is nBand(...).safe, which is null here.
  const post = { grid: Float64Array.from([impossible]), logp: Float64Array.from([0]) };
  const band = C.nBand(env, post);
  if (band.safe !== null) throw new Error(`nBand.safe should be null, got ${band.safe}`);
});

check('no UI site invents an N with a || fallback', () => {
  // The defect this guards is a CLASS, not a line. `nSafe` returns null to mean "no palette
  // size works for this observer" -- an honest, reachable answer. Three separate sites turned
  // that null into `P.n || 12`, and the page dead-ended at step 34 of 34 showing a palette the
  // observer had just failed. Two were live; the third sat unreachable behind a guard, which is
  // how it survived review.
  //
  // Scanned below CORE-END because CORE never touches P (the UI's palette params) at all.
  const live = readFileSync(LAB, 'utf8').split('/*CORE-END*/')[1];
  const offenders = live.split('\n')
    .map((l, i) => [i + 1, l])
    // Skip comment lines: the fix for this very defect DESCRIBES the pattern in prose, and a
    // scanner that cannot tell code from a comment about code fails on its own documentation.
    .filter(([, l]) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .filter(([, l]) => /\|\|\s*P\.n\b/.test(l) || /\|\|\s*12\b/.test(l));
  if (offenders.length)
    throw new Error('N fallback reintroduced at line(s) ' +
      offenders.map(([n, l]) => `${n}: ${l.trim()}`).join(' | '));
});

check('refitPure no longer exists', () => {
  if (typeof C.refitPure === 'function')
    throw new Error('refitPure survives: two live estimates of one quantity');
});
check('fitLossPure no longer exists', () => {
  if (typeof C.fitLossPure === 'function')
    throw new Error('fitLossPure survives with no caller');
});
check('applyPriorPure sets prior mass, not a fitted severity', () => {
  const quiz = C.newQuizState();
  C.applyPriorPure(quiz, 'deutan');
  if (quiz.fit && quiz.fit.deutan === undefined)
    throw new Error('fit must carry severities or be absent, not be half-populated');
  if (quiz.priorName !== 'deutan')
    throw new Error('the declared preset name must be recorded for the posterior prior');
});

check('rgSevPrior(0.70) reproduces PRIOR_PRESETS.deutan exactly', () => {
  const p = C.rgSevPrior(0.70);
  approx(p.protan, C.PRIOR_PRESETS.deutan.protan, 1e-9);
  approx(p.deutan, C.PRIOR_PRESETS.deutan.deutan, 1e-9);
  approx(p.tritan, 0, 1e-12);
});
check('the protan component of rgSevPrior is inert in the metric', () => {
  // pairDist takes the min over projections, so the more severe of protan/deutan binds.
  // The 0.357 exists to put s=0.70 on the shipping preset, NOT to change any distance.
  // If this ever fails, the ratio has drifted above ~0.6 and now bites -- see spec 6.7.
  const chroma = 0.10 + 0.45*0.16;
  const pack = r => {
    const projs = C.personalProjections({ protan: 0.70*r, deutan: 0.70, tritan: 0 });
    const cand = C.buildCandidates(chroma, projs, C.labsAllVisions);
    return C.maximinPack(cand, 12, { nProj: projs.length }).worst;
  };
  approx(pack(C.RGSEV_RATIO), pack(0), 1e-9);
});
check('RGSEV_GRID is 19 cells from 0 to 0.90', () => {
  if (C.RGSEV_GRID.length !== 19) throw new Error(`${C.RGSEV_GRID.length} cells`);
  approx(C.RGSEV_GRID[0], 0, 1e-12);
  approx(C.RGSEV_GRID[18], 0.90, 1e-9);
});
check('declaredSevWeights sums to 1 and matches prevalence for "none"', () => {
  for (const name of ['none', 'protan', 'deutan', 'tritan']) {
    const w = C.declaredSevWeights(name);
    if (w.length !== C.RGSEV_GRID.length) throw new Error(`${name}: wrong length`);
    let s = 0; for (const v of w) s += v;
    approx(s, 1, 1e-9);
    if (![...w].every(v => v > 0)) throw new Error(`${name}: a zero weight forbids evidence`);
  }
  const none = C.declaredSevWeights('none');
  let normalMass = 0;
  C.RGSEV_GRID.forEach((s, i) => { if (s < 0.15) normalMass += none[i]; });
  approx(normalMass, 0.92, 0.02);
});
check('a red-green declaration puts its mass on the deficient range', () => {
  const w = C.declaredSevWeights('deutan');
  let deficient = 0;
  C.RGSEV_GRID.forEach((s, i) => { if (s >= 0.15) deficient += w[i]; });
  if (!(deficient > 0.85)) throw new Error(`only ${deficient.toFixed(3)} on deficient cells`);
});

check('newPosterior2 starts at the declared mass and marginalises cleanly', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const p2 = C.newPosterior2(cand, projs.length, env, 'none');
  if (p2.logp.length !== C.RGSEV_GRID.length) throw new Error('wrong row count');
  if (p2.logp[0].length !== p2.grid.length) throw new Error('wrong row width');
  const w = C.sevWeights(p2);
  let s = 0; for (const v of w) s += v; approx(s, 1, 1e-9);
  // the severity marginal at zero trials IS the declared prior
  const declared = C.declaredSevWeights('none');
  for (let i = 0; i < w.length; i++) approx(w[i], declared[i], 1e-6);
  // the S marginal is shape-compatible with the existing 1-D consumers
  const m = C.marginalS(p2);
  if (m.grid.length !== p2.grid.length) throw new Error('marginalS grid mismatch');
  const mw = C.posteriorWeights(m);
  let ms = 0; for (const v of mw) ms += v; approx(ms, 1, 1e-9);
});
check('posterior2Update moves severity mass toward the hypothesis that predicted the answer', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  let p2 = C.newPosterior2(cand, projs.length, env, 'none');
  const before = C.sevMean(p2);
  // An a-axis probe: large distance for a trichromat, small for a deficient observer.
  // Answering WRONG is evidence for deficiency, so the severity mean must RISE.
  const dBySev = C.RGSEV_GRID.map(s => 3.0 * Math.exp(-2.2 * s));
  for (let t = 0; t < 8; t++) p2 = C.posterior2Update(p2, dBySev, false);
  const after = C.sevMean(p2);
  if (!(after > before)) throw new Error(`severity mean did not rise: ${before} -> ${after}`);
});
check('posterior2Update does not mutate its input', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const p2 = C.newPosterior2(cand, projs.length, env, 'none');
  const snapshot = Array.from(p2.logp[3]);
  C.posterior2Update(p2, C.RGSEV_GRID.map(() => 1.0), true);
  for (let i = 0; i < snapshot.length; i++)
    if (p2.logp[3][i] !== snapshot[i]) throw new Error('input mutated');
});
check('posterior2Update rejects a dBySev of the wrong length', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const p2 = C.newPosterior2(cand, projs.length, env, 'none');
  let threw = false;
  try { C.posterior2Update(p2, [1.0, 2.0], true); } catch (e) { threw = true; }
  if (!threw) throw new Error('a short dBySev must fail loudly, not read undefined');
});

check('binSevWeights bins the 19-cell posterior onto 5 representatives, preserving mass', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const p2 = C.newPosterior2(cand, projs.length, env, 'none');
  const b = C.binSevWeights(p2);
  if (b.length !== C.MARG_SEV.length) throw new Error(`${b.length} bins`);
  let s = 0; for (const v of b) s += v; approx(s, 1, 1e-9);
  if (!(b[0] > 0.85)) throw new Error(`declared "none" should sit in bin 0, got ${b[0]}`);
});
check('every candidate carries aligned per-severity surfaces', () => {
  const ctx = C.buildMargContext(0.172, [0.2, 0.2, 0.2, 0.2, 0.2]);
  if (ctx.perSev.length !== C.MARG_SEV.length) throw new Error('wrong severity count');
  for (const arr of ctx.perSev)
    if (arr.length !== ctx.cells.length) throw new Error('per-severity length mismatch');
});
check('the marginalised metric matches a hand-computed weighted mean', () => {
  const w = [0.1, 0.2, 0.3, 0.25, 0.15];
  const ctx = C.buildMargContext(0.172, w);
  const D = C.margDistMatrix(ctx);
  const m = ctx.cells.length;
  const i = 3, j = 17;
  let expected = 0;
  for (let k = 0; k < w.length; k++)
    expected += w[k] * C.pairDist(ctx.perSev[k][i], ctx.perSev[k][j], ctx.projSets[k].length);
  approx(D[i*m + j], expected, 1e-4);
  approx(D[j*m + i], expected, 1e-4);   // symmetric
});
// NOTE ON WHAT THIS MEASURES (corrected 2026-08-21). This compares the closest pair in the
// whole CANDIDATE SET, which is a metric-fidelity check: does reweighting distort distances?
// It is NOT the quantity maximinPack optimises -- that is the worst pair of a CHOSEN subset
// of size n, and the check for it is the separate 'packed palette' test below. The two are
// easy to conflate and the spec conflated them for a while: the closest candidate pair is
// dominated by lattice adjacency (both arms draw from the same LGRID x HUES grid), so it
// barely moves under reweighting and is a much weaker signal than it appears.
check('5-cell marginalisation tracks 19-cell on candidate-set closest pair (metric fidelity)', () => {
  // The acceptance criterion. Min pair is the quantity maximinPack optimises, so it is
  // the column that decides whether the coarse grid is honest -- not mean or max error.
  const shapes = {
    none:      s => (s < 0.15 ? 0.92/3 : 0.08/16),
    partial:   s => Math.exp(-((s-0.34)**2)/(2*0.26**2)),
    confident: s => Math.exp(-((s-0.70)**2)/(2*0.12**2)),
  };
  const norm = a => { const z = a.reduce((x, y) => x + y, 0); return a.map(v => v/z); };
  const bin = fw => {
    const out = new Array(C.MARG_SEV.length).fill(0);
    C.RGSEV_GRID.forEach((s, i) => {
      let best = 0, bd = Infinity;
      C.MARG_SEV.forEach((c, k) => { const d = Math.abs(c - s); if (d < bd) { bd = d; best = k; } });
      out[best] += fw[i];
    });
    return out;
  };
  for (const [name, f] of Object.entries(shapes)) {
    const fw = norm(C.RGSEV_GRID.map(f));
    const fine = C.buildMargContext(0.172, fw, C.RGSEV_GRID);
    const coarse = C.buildMargContext(0.172, norm(bin(fw)));
    const minOf = ctx => {
      const D = C.margDistMatrix(ctx), m = ctx.cells.length;
      let w = Infinity;
      for (let i = 0; i < m; i++) for (let j = i+1; j < m; j++) if (D[i*m+j] < w) w = D[i*m+j];
      return w;
    };
    const a = minOf(fine), b = minOf(coarse);
    if (!(Math.abs(b - a)/a < 0.03))
      throw new Error(`${name}: min pair ${a.toFixed(4)} vs ${b.toFixed(4)} = ${((b/a-1)*100).toFixed(2)}%`);
  }
});

check('5-cell marginalisation costs little on the PACKED palette (spec 14.10)', () => {
  // THIS is the acceptance criterion. maximinPack maximises the worst pair over a chosen
  // subset of size n, so the decision-relevant question is: does packing against the coarse
  // metric hand you a materially worse palette than packing against the fine one? Both packs
  // are scored under the FINE metric, which is the ground truth we are approximating.
  //
  // Bound is 12%, not 3%, and deliberately TWO-SIDED. Measured 2026-08-21: none 8.69%,
  // partial -2.74%, confident 5.96%. The negative entry is the important one -- the coarse
  // pack beat the fine pack there, which is only possible because maximinPack is a heuristic
  // returning lower bounds. So a chunk of this spread is search noise, not metric distortion,
  // and a one-sided "coarse must not be worse" gate would fail on a palette that is better.
  const shapes = {
    none:      s => (s < 0.15 ? 0.92/3 : 0.08/16),
    partial:   s => Math.exp(-((s-0.34)**2)/(2*0.26**2)),
    confident: s => Math.exp(-((s-0.70)**2)/(2*0.12**2)),
  };
  const norm = a => { const z = a.reduce((x, y) => x + y, 0); return a.map(v => v/z); };
  const bin = fw => {
    const out = new Array(C.MARG_SEV.length).fill(0);
    C.RGSEV_GRID.forEach((s, i) => {
      let best = 0, bd = Infinity;
      C.MARG_SEV.forEach((c, k) => { const d = Math.abs(c - s); if (d < bd) { bd = d; best = k; } });
      out[best] += fw[i];
    });
    return out;
  };
  for (const [name, f] of Object.entries(shapes)) {
    const fw = norm(C.RGSEV_GRID.map(f));
    const fine = C.buildMargContext(0.172, fw, C.RGSEV_GRID);
    const coarse = C.buildMargContext(0.172, norm(bin(fw)));
    const packOf = ctx =>
      C.maximinPack(ctx.cells, 12, { nProj: ctx.projSets[0].length, D: C.margDistMatrix(ctx) }).cells;
    const scoreFine = C.margWorstOf(fine, packOf(fine));
    const scoreCoarse = C.margWorstOf(fine, packOf(coarse));
    const rel = (scoreCoarse - scoreFine)/scoreFine;
    if (!(Math.abs(rel) < 0.12))
      throw new Error(`${name}: packed worst ${scoreFine.toFixed(4)} (fine) vs ` +
        `${scoreCoarse.toFixed(4)} (coarse) = ${(rel*100).toFixed(2)}%`);
  }
});

check('margEnvelope scores in the marginalised metric, not the gate severity', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env0 = C.envelope(cand, projs.length, 24);
  const w = C.binSevWeights(C.newPosterior2(cand, projs.length, env0, 'none'));
  const ctx = C.buildMargContext(0.172, w);
  const D = C.margDistMatrix(ctx);
  const r = C.maximinPack(ctx.cells, 12, { nProj: C.MARG_SEV.length, D });
  const viaD = (() => {
    const m = ctx.cells.length;
    const idx = r.cells.map(rc => ctx.cells.findIndex(c => c.hex === rc.hex && c.L === rc.L && c.h === rc.h));
    let w2 = Infinity;
    for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++)
      w2 = Math.min(w2, D[idx[a]*m + idx[b]]);
    return w2;
  })();
  approx(C.margWorstOf(ctx, r.cells), viaD, 1e-3);
  // and the raw maximinPack score must NOT be what the envelope reports
  if (Math.abs(r.worst - viaD)/viaD < 0.5)
    throw new Error('test is vacuous: pick a posterior where the gate and metric differ');
});

check('margGateIndex responds to the measurement instead of pinning to max severity', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env0 = C.envelope(cand, projs.length, 24);
  const wNone = C.binSevWeights(C.newPosterior2(cand, projs.length, env0, 'none'));
  const gateNone = C.margGateIndex(wNone);
  if (!(gateNone < C.MARG_SEV.length - 1))
    throw new Error(`declared "none" should gate below max severity, got index ${gateNone}`);

  const wDeutan = C.binSevWeights(C.newPosterior2(cand, projs.length, env0, 'deutan'));
  const gateDeutan = C.margGateIndex(wDeutan);
  if (!(gateDeutan >= C.MARG_SEV.length - 2))
    throw new Error(`declared "deutan" should gate near max severity, got index ${gateDeutan}`);
});

/* ---------- rev 8: information-maximising trial placement (spec §6.7) ---------- */
check('expectedSevEntropy prefers a discriminating stimulus over an agreeing one', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const p2 = C.newPosterior2(cand, projs.length, env, 'none');
  // Agreeing: every severity hypothesis predicts the same distance, so the answer
  // cannot discriminate between them at all.
  const flat = C.RGSEV_GRID.map(() => 2.0);
  // Discriminating: distance collapses with severity, the way an a-axis probe does.
  const probe = C.RGSEV_GRID.map(s => 3.0*Math.exp(-2.2*s));
  const hFlat = C.expectedSevEntropy(p2, flat);
  const hProbe = C.expectedSevEntropy(p2, probe);
  if (!(hProbe < hFlat))
    throw new Error(`probe should leave LESS severity entropy: ${hProbe} vs ${hFlat}`);
});
check('nextTrial emits a dBySev aligned to RGSEV_GRID', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const ctx = C.buildMargContext(0.172, C.binSevWeights(
    C.newPosterior2(cand, projs.length, env, 'none')));
  const cells = C.maximinPack(cand, 12, { nProj: projs.length }).cells;
  const quiz = C.newQuizState();
  quiz.post = C.newPosterior2(cand, projs.length, env, 'none');
  const t = C.nextTrial(quiz, cells, env, projs.length, ctx);
  if (!t.dBySev) throw new Error('no dBySev on the trial');
  if (t.dBySev.length !== C.RGSEV_GRID.length)
    throw new Error(`dBySev has ${t.dBySev.length}, expected ${C.RGSEV_GRID.length}`);
  if (![...t.dBySev].every(v => v >= 0 && isFinite(v)))
    throw new Error('dBySev contains a negative or non-finite distance');
});
check("dBySev is the distance ON THE SHOWN SURFACE, not the four-surface min", () => {
  // The old test asserted only length + finiteness, which the buggy four-surface version
  // satisfied perfectly. surfacePairs' own comment records what that costs when it slips
  // in: S 0.83 against a true 1.60, adopted N 23.6 against a true 15.
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const cells = C.maximinPack(cand, 12, { nProj: projs.length }).cells;
  // Independent recomputation: slice the flat per-severity array at the surface's own
  // offset. Deliberately written out here rather than calling the function under test.
  const truth = (a, b, surface) => {
    const si = C.SURFACES.indexOf(surface), t = C.axisThresholds(surface);
    return C.RGSEV_GRID.map(sev => {
      const p = C.personalProjections(C.rgSevPrior(sev));
      const A = C.candidateSurfaceLabs(a, p), B = C.candidateSurfaceLabs(b, p);
      let best = Infinity;
      for (let k = 0; k < p.length; k++) {
        const i = si * p.length * 3 + k * 3;
        const dL = (A[i] - B[i]) * 100 / t[0], da = (A[i + 1] - B[i + 1]) * 100 / t[1], db = (A[i + 2] - B[i + 2]) * 100 / t[2];
        best = Math.min(best, dL * dL + da * da + db * db);
      }
      return Math.sqrt(best);
    });
  };
  const fourSurface = (a, b) => C.RGSEV_GRID.map(sev => {
    const p = C.personalProjections(C.rgSevPrior(sev));
    return C.pairDist(C.candidateSurfaceLabs(a, p), C.candidateSurfaceLabs(b, p), p.length);
  });
  let sawDivergence = false;
  for (const surface of ['light', 'dark', 'led']) {
    for (const [i, j] of [[0, 1], [2, 5], [3, 9], [7, 11]]) {
      const got = C.pairDistBySev(cells[i], cells[j], surface);
      const want = truth(cells[i], cells[j], surface);
      for (const k of [0, 4, 9, 14, 18]) approx(got[k], want[k], 1e-9);
      // ...and the test is only non-vacuous if some pair actually DIFFERS from the
      // four-surface min. Assert we found one, so a silent regression cannot hide here.
      const four = fourSurface(cells[i], cells[j]);
      if (want.some((v, k) => Math.abs(v - four[k]) > 1e-6)) {
        sawDivergence = true;
        for (const k of [0, 9, 18]) if (Math.abs(got[k] - four[k]) < 1e-9 && Math.abs(want[k] - four[k]) > 1e-6)
          throw new Error(`dBySev fell back to the four-surface min on ${surface}`);
      }
    }
  }
  if (!sawDivergence)
    throw new Error('no probed pair differed between the surface and four-surface metrics - the test is vacuous');
});
check('pairDistBySev refuses an unknown surface rather than guessing one', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  let threw = false;
  try { C.pairDistBySev(cand[0], cand[1], 'nonesuch'); } catch { threw = true; }
  if (!threw) throw new Error('a missing/unknown surface must fail loudly');
});
check('the catch schedule holds per PHASE, even when a retry is spent (spec 9)', () => {
  // Keying catches off the GLOBAL trial index gave constraint 15+1 instead of 14+2, and
  // slid verify's catch out of the phase entirely once capacity spent a retry -- which
  // silently turned verifyKofM's 2-of-3 into 3-of-4.
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const cells = C.maximinPack(cand, 12, { nProj: projs.length }).cells;
  const tally = {};
  for (const spendRetry of [false, true]) {
    let q = C.newQuizState();
    q.post = C.newPosterior2(cand, projs.length, env, 'none');
    q = C.advance(q);
    const t2 = tally[spendRetry] = {};
    let guard = 0;
    while (q.phase !== 'done' && guard++ < 100) {
      if (q.phase === 'taste') { q = C.advance(q); continue; }
      const ph = q.phase;
      const tr = C.nextTrial(q, cells, env, projs.length);
      t2[ph] = t2[ph] || { inf: 0, cat: 0 };
      tr.isCatch ? t2[ph].cat++ : t2[ph].inf++;
      // fail capacity's first informative step so a retry is genuinely spent
      q = C.answerTrial(q, tr, !(spendRetry && ph === 'capacity' && t2[ph].inf === 1));
      q = C.advance(q);
    }
    if (q.phase !== 'done') throw new Error('quiz never reached done');
    if (t2.constraint.inf !== 14 || t2.constraint.cat !== 2)
      throw new Error(`constraint ${t2.constraint.inf}+${t2.constraint.cat}, spec 9 asks 14+2`);
    if (t2.verify.cat !== 1)
      throw new Error(`verify got ${t2.verify.cat} catches, spec 9 asks exactly 1`);
    if (t2.verify.inf < 3)
      throw new Error(`verify got ${t2.verify.inf} informative steps, spec 9 asks at least 3 (k-of-m)`);
    if (t2.capacity.cat !== 0) throw new Error('capacity spends no catch trials');
  }
  if (tally[true].capacity.inf <= tally[false].capacity.inf)
    throw new Error('the retry arm never actually spent a retry - the test is vacuous');
});
check('answerTrial logs what the 7.4 consistency gate reads', () => {
  // excessLogLoss reads t.pModel and t.correct; rev 8 logged only { d, isCatch }, so every
  // term was NaN and the "your answers aren't lining up" state was unreachable.
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const cells = C.maximinPack(cand, 12, { nProj: projs.length }).cells;
  const run = (mode, seed) => {
    let q = C.newQuizState();
    q.post = C.newPosterior2(cand, projs.length, env, 'none');
    q = C.advance(q);
    const rng = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    let guard = 0;
    while (q.phase !== 'done' && guard++ < 100) {
      if (q.phase === 'taste') { q = C.advance(q); continue; }
      const t = C.nextTrial(q, cells, env, projs.length);
      // 'honest' = an observer who really is what they declared (severity 0), answering
      // from the model's own likelihood. 'noise' = a misclicker: a coin flip every trial.
      const said = t.isCatch ? t.pair.i !== t.pair.j
        : mode === 'honest' ? rng() < C.pCorrect(t.dBySev[0], 2.5)
          : rng() < 0.5;
      q = C.answerTrial(q, t, said);
      q = C.advance(q);
    }
    const inf = q.trials.filter(t => !t.isCatch);
    if (!inf.length) throw new Error('no informative trials logged');
    for (const t of inf) {
      if (!Number.isFinite(t.pModel)) throw new Error('a trial reached the log without a finite pModel');
      if (typeof t.correct !== 'boolean') throw new Error('a trial reached the log without a boolean correct');
    }
    // a catch trial must NOT carry a model prediction -- it never touched the posterior
    for (const t of q.trials) if (t.isCatch && t.pModel !== undefined)
      throw new Error('a catch trial carries a pModel it never earned');
    const x = C.excessLogLoss(q.trials);
    if (!Number.isFinite(x)) throw new Error(`excessLogLoss is ${x} -- the gate is dead`);
    return { x, q, state: C.quizState(C.marginalS(q.post), inf.length, q.trials, q.catchFails || 0) };
  };
  const honest = run('honest', 7919), noise = run('noise', 7919);
  // excessLogLoss must still be FINITE and must still ORDER the two streams -- it survives as
  // a diagnostic, and a NaN there means answerTrial stopped logging pModel/correct.
  if (!(noise.x > honest.x))
    throw new Error(`noise ${noise.x} did not score worse than honest ${honest.x}`);
  // But it is NOT the gate. Inconsistency is keyed to catch trials, whose ground truth is
  // known by construction. excessLogLoss flagged 98% of honestly-answering MIS-DECLARED
  // observers -- exactly the population rev 8 serves, answering exactly the way it needs them
  // to. An honest observer must never be called inconsistent, whatever their declaration.
  if (honest.state.inconsistent)
    throw new Error(`an honest observer was flagged inconsistent (catchFails ${honest.q.catchFails})`);
});
check('inconsistency is keyed to catch trials, not to model disagreement', () => {
  // The gate must fire on missed CATCH trials (known ground truth) and must NOT fire merely
  // because the answers disagree with a wrong declared prior -- that disagreement is the
  // signal the estimator learns from.
  const post = { grid: Float64Array.from([2, 3, 4]), logp: Float64Array.from([0, 0, 0]) };
  const clean = C.quizState(post, 14, [], 0);
  const oneMiss = C.quizState(post, 14, [], 1);
  const twoMiss = C.quizState(post, 14, [], 2);
  if (clean.inconsistent) throw new Error('no catch misses must not be inconsistent');
  if (oneMiss.inconsistent) throw new Error('a single catch miss is a lapse, not inconsistency');
  if (!twoMiss.inconsistent) throw new Error('two catch misses must flag inconsistency');
  // and it must not fire before there is enough evidence to judge
  if (C.quizState(post, 4, [], 3).inconsistent)
    throw new Error('flagged inconsistent before 12 informative trials');
});
check('a marginalised pack is NOT the declared-fit pack (spec 7.7)', () => {
  // F1: recompute() used to pack from QUIZ.fit, the declared button, so the whole
  // marginalisation apparatus never reached the emitted palette. These two packs must be
  // different objects computed from different evidence -- if they agree bit-for-bit the
  // measurement is decorative again.
  const P = { n: 12, rotation: 0, vib: 45 }, chroma = 0.10 + (P.vib / 100) * 0.16;
  const declared = C.optimizePersonal(P, { protan: 0, deutan: 0, tritan: 0, dEok: 0.06 });
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(chroma, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  let post = C.newPosterior2(cand, projs.length, env, 'none');
  const packFrom = p2 => {
    const ctx = C.buildMargContext(chroma, C.binSevWeights(p2));
    return C.maximinPack(ctx.cells, P.n,
      { seedHue: P.rotation, nProj: ctx.projSets[0].length, D: C.margD(ctx) }).cells
      .map(c => c.hex).join(',');
  };
  const atPrior = packFrom(post);
  // Drive the severity marginal hard toward a deficient hypothesis.
  const probe = C.RGSEV_GRID.map(s => 4.0 * Math.exp(-2.6 * s));
  for (let i = 0; i < 14; i++) post = C.posterior2Update(post, probe, false);
  const moved = packFrom(post);
  if (atPrior === moved)
    throw new Error('the pack did not move when the posterior did -- 7.7 is not connected');
  if (moved === declared.map(c => c.hex).join(','))
    throw new Error('the marginalised pack collapsed onto the declared-fit pack');
});
check('margD memoises on the context, never at module scope', () => {
  const ctx = C.buildMargContext(0.172, [0.2, 0.2, 0.2, 0.2, 0.2]);
  const a = C.margD(ctx);
  if (C.margD(ctx) !== a) throw new Error('margD recomputed for the same context');
  // A DIFFERENT context must get its own matrix -- a module-scope cache is how a stale
  // matrix outlives the observer it was built for.
  const other = C.buildMargContext(0.172, [0.05, 0.10, 0.15, 0.30, 0.40]);
  const b = C.margD(other);
  if (b === a) throw new Error('a fresh context reused another context matrix');
  let differs = false;
  for (let i = 0; i < a.length && !differs; i++) if (Math.abs(a[i] - b[i]) > 1e-6) differs = true;
  if (!differs) throw new Error('two different weightings produced an identical matrix');
});
check('a marginalisation context records the chroma it was built at', () => {
  // QUIZ_MARG goes stale when P.vib moves: the candidate SET is built at a chroma, so a
  // context built at another one has the packer scoring the wrong candidates.
  const a = C.buildMargContext(0.172, [0.2, 0.2, 0.2, 0.2, 0.2]);
  const b = C.buildMargContext(0.220, [0.2, 0.2, 0.2, 0.2, 0.2]);
  approx(a.chroma, 0.172, 1e-12);
  approx(b.chroma, 0.220, 1e-12);
  if (a.cells.length === b.cells.length && a.cells[0].hex === b.cells[0].hex)
    throw new Error('two chromas produced the same candidate set - the guard would be pointless');
});
check('answering trials narrows the severity marginal', () => {
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const cells = C.maximinPack(cand, 12, { nProj: projs.length }).cells;
  const ctx = C.buildMargContext(0.172, [0.2,0.2,0.2,0.2,0.2]);
  const quiz = C.newQuizState();
  quiz.post = C.newPosterior2(cand, projs.length, env, 'none');
  quiz.phase = 'constraint';
  const spread = w => {
    const m = C.sevMean(quiz.post);
    let v = 0; for (let i = 0; i < w.length; i++) v += w[i]*(C.RGSEV_GRID[i]-m)**2;
    return Math.sqrt(v);
  };
  const before = spread(C.sevWeights(quiz.post));
  for (let i = 0; i < 14; i++) {
    const t = C.nextTrial(quiz, cells, env, projs.length, ctx);
    C.answerTrial(quiz, t, true);
  }
  const after = spread(C.sevWeights(quiz.post));
  if (!(after < before))
    throw new Error(`severity sd did not narrow: ${before.toFixed(4)} -> ${after.toFixed(4)}`);
});
check('adaptive placement overrides a wrong declared prior, on the real path (spec 14.9)', () => {
  // Asserts on a MEAN over fixed seeds, never a single run: at 16 trials the severe
  // observer's mass spans 3-86% across seeds, so a single-run threshold is a lottery and
  // any seed that passes it would be cherry-picked, not evidence.
  const projs = C.personalProjections(C.PRIOR_PRESETS.none);
  const cand = C.buildCandidates(0.172, projs, C.labsAllVisions);
  const env = C.envelope(cand, projs.length, 24);
  const cells = C.maximinPack(cand, 12, { nProj: projs.length }).cells;
  const ctx = C.buildMargContext(0.172,
    C.binSevWeights(C.newPosterior2(cand, projs.length, env, 'none')));
  const rgMass = p2 => {
    const w = C.sevWeights(p2);
    let s = 0; C.RGSEV_GRID.forEach((v, i) => { if (v >= C.RGSEV_NORMAL_MAX) s += w[i]; });
    return s;
  };
  // mulberry32: the test file is not CORE, so a seeded PRNG is allowed here. Fixed seeds
  // keep it deterministic. (Do NOT move this into CORE -- CORE forbids RNG.)
  const run = (sTrue, seed, nTrials) => {
    let s2 = seed >>> 0;
    const rng = () => { s2 = (s2 + 0x6D2B79F5) >>> 0; let t = s2;
      t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const q = C.newQuizState();
    q.post = C.newPosterior2(cand, projs.length, env, 'none');
    q.phase = 'constraint';
    const iTrue = C.RGSEV_GRID.findIndex(v => Math.abs(v - sTrue) < 1e-9);
    const marks = {};
    for (let t = 1; t <= nTrials; t++) {
      const tr = C.nextTrial(q, cells, env, projs.length, ctx);
      C.answerTrial(q, tr, rng() < C.pCorrect(tr.dBySev[iTrue], 3.0));
      if (t === 4 || t === 16) marks[t] = rgMass(q.post);
    }
    return marks;
  };
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const SEEDS = [7919, 15838, 23757, 31676, 39595, 47514, 55433, 63352];
  const severe = SEEDS.map(s => run(0.70, s, 16));
  const tri = SEEDS.map(s => run(0.00, s, 16));
  const sev16 = mean(severe.map(m => m[16])), sev4 = mean(severe.map(m => m[4]));
  const tri16 = mean(tri.map(m => m[16]));
  // (a) overrides a wrong declaration
  if (!(sev16 > 0.25))
    throw new Error(`severe mean at 16 trials ${(sev16*100).toFixed(1)}%, need >25%`);
  // (b) does NOT invent a deficiency for a trichromat
  if (!(tri16 < 0.10))
    throw new Error(`trichromat mean at 16 trials ${(tri16*100).toFixed(1)}%, need <10%`);
  // (c) it actually learns with more evidence
  if (!(sev16 > sev4))
    throw new Error(`no learning: ${(sev4*100).toFixed(1)}% -> ${(sev16*100).toFixed(1)}%`);
  // (d) it DISCRIMINATES -- (a) and (c) alone would pass for a rule that always drifts
  //     toward "deficient" regardless of the answers, which would be useless.
  if (!(sev16 > 5*tri16))
    throw new Error(`severe/trichromat ratio ${(sev16/tri16).toFixed(1)}x, need >5x`);
});

/* ---------- Task 9b: the legacy fit apparatus is retired ---------- */
check('the legacy fit apparatus is fully retired', () => {
  for (const name of ['refitPure', 'fitLossPure', 'answerDuelPure',
                      'judgmentTables', 'modelDist', 'undoLast']) {
    if (typeof C[name] === 'function') throw new Error(`${name} survives`);
  }
});
check('no shipping code reads a fitted dEok', () => {
  // fit.dEok is frozen at 0.06 for every observer once refitPure is gone, so any UI that
  // still divides by it is presenting a constant as a personal measurement. This scans only
  // the LIVE region below CORE-END on purpose (Task 9b ruling): CORE itself (calCode/
  // parseCalCode) is allowed to keep dEok as wire-format plumbing -- only the UI is forbidden
  // from displaying it as measured.
  const live = readFileSync(LAB, 'utf8').split('/*CORE-END*/')[1];
  if (/QUIZ\.fit\.dEok/.test(live))
    throw new Error('a UI site still reads QUIZ.fit.dEok');
});

check('more chroma gives MORE separation, so the "no palette works" advice points up', () => {
  // The UI tells a stuck observer which knob to turn. It used to say "Lower colourfulness",
  // which is backwards: measured E(6) climbs 4.57 -> 5.67 as vibrancy goes 0 -> 100, because
  // more chroma gives the packer more room to separate colours. A user following the old
  // advice made their own situation strictly worse.
  //
  // This pins the DIRECTION, not the numbers, so the advice string cannot silently invert
  // again. If this ever fails, the message in serveTasteDuel and renderCapacityWarning must
  // flip with it -- they are the reason this test exists.
  const w = [0.92, 0.02, 0.025, 0.02, 0.015];
  const worstAt = chroma => {
    const ctx = C.buildMargContext(chroma, w);
    const cells = C.maximinPack(ctx.cells, 6,
      { nProj: ctx.projSets[0].length, D: C.margDistMatrix(ctx) }).cells;
    return C.margWorstOf(ctx, cells);
  };
  const lo = worstAt(0.10), hi = worstAt(0.26);
  if (!(hi > lo))
    throw new Error(`raising chroma did not raise separation: ${lo.toFixed(3)} -> ${hi.toFixed(3)}`);
});

process.exit(failed ? 1 : 0);
