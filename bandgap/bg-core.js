/**
 * bg-core.js  -  Band gap physics and fitting (no page code)
 * ==========================================================
 * Used by bg-app.js in the browser and by bg-tests.js in Node.
 *
 * EQUATIONS
 *   Photon energy        E = hc / wavelength,  hc = 1239.841984 eV nm
 *   Film, absorbance     alpha = ln(10) A / d
 *   Film, transmittance  alpha = -ln(T) / d
 *   Powder, reflectance  F(R) = (1 - R)^2 / (2R)          (Kubelka-Munk)
 *   Tauc                 (alpha E)^n = B (E - Eg)
 *                        n = 2, 1/2, 2/3, 1/3 (see TRANSITIONS)
 *   Baseline (Makula)    Eg = energy where the Tauc line meets the baseline
 *   Urbach               ln(alpha) = ln(alpha0) + E / EU,  EU = 1 / slope
 *
 * REFERENCES
 *   Makula et al., J. Phys. Chem. Lett. 9 (2018) 6814
 *   Viezbicke et al., Phys. Status Solidi B 252 (2015) 1700
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.BG = root.BG || {}; root.BG.core = api; }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HC = 1239.841984; // eV nm

  /** Exponent n applied to (alpha E). */
  const TRANSITIONS = {
    da: { name: 'Direct allowed',     n: 2,     label: '(αhν)²' },
    ia: { name: 'Indirect allowed',   n: 1 / 2, label: '(αhν)^1/2' },
    df: { name: 'Direct forbidden',   n: 2 / 3, label: '(αhν)^2/3' },
    if: { name: 'Indirect forbidden', n: 1 / 3, label: '(αhν)^1/3' },
  };

  /* ------------------------------ Reading data ------------------------------ */

  /**
   * Text to rows [x, y]. Accepts comma, semicolon, tab or space between columns,
   * and decimal commas when the columns are separated by something else.
   * Lines that do not start with two numbers (headers) are skipped and counted.
   */
  function parse(text) {
    const rows = [];
    let skipped = 0;
    text.split(/\r?\n/).forEach(function (raw) {
      const line = raw.trim();
      if (!line) return;
      let cells;
      if (/[;\t]/.test(line)) cells = line.split(/\s*[;\t]\s*/);
      else if (/\s/.test(line)) cells = line.split(/\s*,\s+|\s+,\s*|\s+/);
      else cells = line.split(',');
      const v = cells.slice(0, 2).map(function (c) {
        c = c.trim().replace(/^"|"$/g, '');
        if (/^[-+]?\d+,\d+(e[-+]?\d+)?$/i.test(c)) c = c.replace(',', '.');
        return c === '' ? NaN : Number(c);
      });
      if (v.length === 2 && isFinite(v[0]) && isFinite(v[1])) rows.push(v); else skipped++;
    });
    return { rows: rows, skipped: skipped };
  }

  /** x value in the chosen unit to photon energy in eV. */
  function toEnergy(x, unit) {
    return unit === 'eV' ? x : unit === 'cm' ? x * HC * 1e-7 : HC / x;
  }

  /**
   * Rows to absorption points { E, a, x, y }, sorted by energy.
   * a is alpha in 1/cm when the thickness is known, otherwise relative; for powders it is F(R).
   * @param {{unit:string, kind:string, percent:boolean, thickness:number}} o
   *        kind: A absorbance, T transmittance, R diffuse reflectance, a alpha, F F(R)
   */
  function toAbsorption(rows, o) {
    const cm = o.thickness > 0 ? o.thickness * 1e-7 : 1;
    const points = [];
    let dropped = 0, saturated = 0;
    rows.forEach(function (r) {
      const E = toEnergy(r[0], o.unit);
      let y = r[1], a;
      if ((o.kind === 'T' || o.kind === 'R') && o.percent) y /= 100;
      if (o.kind === 'A') { a = Math.LN10 * y / cm; if (y > 3) saturated++; }
      else if (o.kind === 'T') { a = -Math.log(y) / cm; if (y < 1e-3) saturated++; }
      else if (o.kind === 'R') a = (1 - y) * (1 - y) / (2 * y);
      else a = y;
      const bad = !(r[0] > 0) || !isFinite(E) || !isFinite(a) ||
        ((o.kind === 'T' || o.kind === 'R') && !(y > 0)) || (o.kind === 'R' && y > 1);
      if (bad) dropped++; else points.push({ E: E, a: a, x: r[0], y: r[1] });
    });
    points.sort(function (p, q) { return p.E - q.E; });
    return { points: points, dropped: dropped, saturated: saturated };
  }

  /** [E, (alpha E)^n]. Negative values keep their sign so noise around zero is not folded upwards. */
  function taucPoints(points, n) {
    return points.map(function (p) {
      const v = p.a * p.E;
      return [p.E, Math.sign(v) * Math.pow(Math.abs(v), n)];
    });
  }

  /** [E, ln alpha]; points with alpha <= 0 have no logarithm and are left out. */
  function urbachPoints(points) {
    return points.filter(function (p) { return p.a > 0; }).map(function (p) { return [p.E, Math.log(p.a)]; });
  }

  /* ------------------------------ Straight lines ------------------------------ */

  /**
   * Least-squares line through the points with from <= x <= to.
   * Written around the mean (y = ym + b (x - xm)): this avoids rounding loss, and
   * ym and b are then statistically independent, which keeps the error formulas short.
   */
  function fitLine(xy, from, to) {
    const p = xy.filter(function (q) { return q[0] >= from - 1e-9 && q[0] <= to + 1e-9; });
    const n = p.length;
    if (n < 3) return null;
    let xm = 0, ym = 0;
    p.forEach(function (q) { xm += q[0]; ym += q[1]; });
    xm /= n; ym /= n;
    let sxx = 0, sxy = 0, syy = 0;
    p.forEach(function (q) {
      const dx = q[0] - xm, dy = q[1] - ym;
      sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    });
    if (!(sxx > 0)) return null;
    const b = sxy / sxx;
    let sse = 0;
    p.forEach(function (q) { const r = q[1] - ym - b * (q[0] - xm); sse += r * r; });
    const s2 = sse / (n - 2);
    return {
      n: n, xm: xm, ym: ym, b: b, varY: s2 / n, varB: s2 / sxx,
      r2: syy > 0 ? 1 - sse / syy : 0, from: from, to: to,
      at: function (x) { return ym + b * (x - xm); },
    };
  }

  /** Where line L meets the baseline (or y = 0 when base is null), with its 1-sigma error. */
  function crossing(L, base) {
    const db = L.b - (base ? base.b : 0);
    if (!(db > 0)) return null;
    const x = base
      ? (base.ym - base.b * base.xm - L.ym + L.b * L.xm) / db
      : L.xm - L.ym / L.b;
    let v = L.varY + (x - L.xm) * (x - L.xm) * L.varB;
    if (base) v += base.varY + (x - base.xm) * (x - base.xm) * base.varB;
    return { value: x, sigma: Math.sqrt(v) / db };
  }

  /* ------------------------------ Automatic ranges ------------------------------ */

  /**
   * Find the steep straight part of a curve. Every window is tried and scored by
   * rise x slope^2 (long, but on the steepest part), divided by a penalty that grows
   * once the rms misfit exceeds MISFIT times the rise (so it must also be straight).
   */
  const MISFIT = 0.003;
  function findLinear(xy, lo, hi) {
    let p = xy.filter(function (q) { return q[0] >= lo && q[0] <= hi; });
    const stride = Math.ceil(p.length / 400);
    if (stride > 1) p = p.filter(function (q, i) { return i % stride === 0; });
    const N = p.length;
    if (N < 6) return null;
    const x0 = p[N >> 1][0];
    const S = [[0, 0, 0, 0, 0]];
    const scale = Math.max.apply(null, p.map(function (q) { return Math.abs(q[1]); })) || 1;
    p.forEach(function (q, i) {
      const x = q[0] - x0, y = q[1] / scale, s = S[i];
      S.push([s[0] + x, s[1] + y, s[2] + x * x, s[3] + x * y, s[4] + y * y]);
    });
    const minPoints = Math.max(6, Math.round(N * 0.03));
    const minWidth = Math.max(0.06, 0.02 * (p[N - 1][0] - p[0][0]));
    let best = null, top = 0;
    for (let i = 0; i < N; i++) {
      for (let j = i + minPoints - 1; j < N; j++) {
        const w = p[j][0] - p[i][0];
        if (w < minWidth) continue;
        const n = j - i + 1, A = S[i], B = S[j + 1];
        const sx = B[0] - A[0], sy = B[1] - A[1];
        const sxx = B[2] - A[2] - sx * sx / n, sxy = B[3] - A[3] - sx * sy / n, syy = B[4] - A[4] - sy * sy / n;
        const b = sxy / sxx;
        if (!(b > 0)) continue;
        const rise = b * w;
        const misfit = Math.sqrt(Math.max(0, syy - b * sxy) / n) / rise;
        if (misfit > 0.12) continue;
        const score = rise * b * b / (1 + Math.pow(misfit / MISFIT, 2));
        if (score > top) { top = score; best = [p[i][0], p[j][0]]; }
      }
    }
    return best;
  }

  /** Baseline range suggestion: a stretch just below the edge, clear of the absorption tail. */
  function suggestBaseline(xy, edge) {
    const w = Math.max(0.15, 0.1 * edge);
    const lo = Math.max(xy[0][0], edge - 1.7 * w), hi = edge - 0.7 * w;
    return hi - lo > 0.05 ? [lo, hi] : null;
  }

  /* ------------------------------ Complete analyses ------------------------------ */

  /** Largest change of f when either end of the range moves by up to 15 % of its width. */
  function rangeShift(from, to, value, f) {
    const d = 0.15 * (to - from);
    let worst = 0;
    [-d, 0, d].forEach(function (a) {
      [-d, 0, d].forEach(function (b) {
        const v = f(from + a, to + b);
        if (v !== null && isFinite(v)) worst = Math.max(worst, Math.abs(v - value));
      });
    });
    return worst;
  }

  /** Band gap from a Tauc curve. base = [from, to] of the baseline, or null. */
  function bandGap(xy, range, base) {
    const line = fitLine(xy, range[0], range[1]);
    const baseline = base ? fitLine(xy, base[0], base[1]) : null;
    if (!line || (base && !baseline)) return null;
    const c = crossing(line, baseline);
    if (!c) return null;
    return {
      Eg: c.value, sigma: c.sigma, line: line, baseline: baseline,
      shift: rangeShift(range[0], range[1], c.value, function (a, b) {
        const L = fitLine(xy, a, b), k = L && crossing(L, baseline);
        return k ? k.value : null;
      }),
    };
  }

  /** Urbach energy in eV from [E, ln alpha]. */
  function urbach(xy, range) {
    const line = fitLine(xy, range[0], range[1]);
    if (!line || !(line.b > 0)) return null;
    const EU = 1 / line.b;
    return {
      EU: EU, sigma: Math.sqrt(line.varB) * EU * EU, line: line,
      shift: rangeShift(range[0], range[1], EU, function (a, b) {
        const L = fitLine(xy, a, b);
        return L && L.b > 0 ? 1 / L.b : null;
      }),
    };
  }

  /** Automatic Urbach range: the straight part of ln(alpha) around and below the gap. */
  function findUrbach(xy, Eg) { return findLinear(xy, Eg - 1, Eg + 0.15); }

  /* ------------------------------ Simulated spectra ------------------------------ */

  /** Repeatable normal noise, so the samples and tests never change. */
  function noise(seed) {
    let s = seed;
    const u = function () { s = (s * 16807) % 2147483647; return s / 2147483647; };
    return function () { return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()); };
  }

  /**
   * Absorption with known Eg and EU: a Tauc edge joined smoothly to an Urbach tail.
   * The joint sits at Eg + EU / n, where both have (to first order) the same slope.
   */
  function edge(E, Eg, EU, n, B) {
    const joint = Eg + EU / n;
    const above = function (e) { return Math.pow(B * (e - Eg), 1 / n) / e; };
    return E >= joint ? above(E) : above(joint) * Math.exp((E - joint) / EU);
  }

  const SAMPLES = {
    zno: { name: 'ZnO film, absorbance', unit: 'nm', kind: 'A', thickness: 200, transition: 'da', baseline: false, Eg: 3.3, EU: 0.06 },
    tio2: { name: 'TiO₂ powder, reflectance', unit: 'nm', kind: 'R', thickness: 0, transition: 'ia', baseline: false, Eg: 3.2, EU: 0.05 },
  };

  /** Rows [wavelength, signal] of one sample. level scales the noise (0 = none). */
  function simulate(id, level, seed) {
    const s = SAMPLES[id], g = noise(seed || 12345), k = level === undefined ? 1 : level, rows = [];
    for (let nm = 300; nm <= 700; nm++) {
      const E = HC / nm;
      if (id === 'zno') {
        const A = edge(E, s.Eg, s.EU, 2, 1.21e12) * 200e-7 / Math.LN10;
        rows.push([nm, A + 0.001 * k * g()]);
      } else {
        const F = 0.0005 + edge(E, s.Eg, s.EU, 0.5, 7);
        rows.push([nm, 100 * (1 + F - Math.sqrt(F * F + 2 * F)) + 0.05 * k * g()]);
      }
    }
    return rows;
  }

  return {
    HC, TRANSITIONS, SAMPLES, parse, toEnergy, toAbsorption, taucPoints, urbachPoints, fitLine, crossing,
    findLinear, suggestBaseline, findUrbach, bandGap, urbach, simulate,
  };
});
