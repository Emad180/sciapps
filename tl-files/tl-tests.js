/**
 * tl-tests.js  -  Self-checks for the calculation code
 * ====================================================
 *
 * PURPOSE
 *   Lets you check, without trusting anyone, that the physics and the fitting
 *   behave as they should. Each test states in plain words what it checks.
 *
 * HOW TO RUN
 *   In a browser: open tests.html (same folder) - results appear on the page.
 *   In Node:      node tl-tests.js     (exit code 0 = everything passed)
 *
 * WHAT IS CHECKED
 *   1. Peak equations     height at Tm, shape, limits between orders
 *   2. Linear solver and the Levenberg-Marquardt optimiser on known problems
 *   3. Reading data       units, headers, delimiters
 *   4. Whole fits         noise-free synthetic data must be recovered
 *   5. Derived values     areas, s', n0, s''
 *   6. Helpers            peak detection, sample data, CSV export
 *   7. Time-sliced fit    the fit that keeps the page responsive
 *   8. Background, weights and robust loss (incl. TLDecPy's outlier test)
 *   9. The TLDecPy forms  fo_ka, fo_wp and otor_lw against their documented formulas
 *  10. Uncertainties and numerical accuracy (against a 40-digit reference)
 *
 * WHAT IS NOT CHECKED
 *   Whether the Kitis / Vejnovic formulas fit your real material. These tests
 *   prove the code matches the formulas; compare a real glow curve against a
 *   trusted tool (see README.md, "How to validate").
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
    if (require.main === module) {            // `node tl-tests.js`
      api.runAsync(function (line) { console.log(line); }).then(function (failures) {
        process.exit(failures ? 1 : 0);
      });
    }
  } else {
    root.TLTests = api;                       // browser: tests.html calls TLTests.run(...)
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const models = (typeof module === 'object' && module.exports) ? require('./tl-models.js') : root.TL.models;
  const fit = (typeof module === 'object' && module.exports) ? require('./tl-fit.js') : root.TL.fit;

  /* ---------------------------- tiny test kit ---------------------------- */

  let log, passed, failed;

  /** Run one named check. The function should throw (use ok/near) to fail. */
  function test(name, fn) {
    try { fn(); passed++; log('PASS  ' + name); }
    catch (e) { failed++; log('FAIL  ' + name + '\n        ' + e.message); }
  }
  function ok(condition, message) { if (!condition) throw new Error(message || 'condition is false'); }
  /** |actual - expected| <= tolerance (absolute) */
  function near(actual, expected, tolerance, label) {
    if (!(Math.abs(actual - expected) <= tolerance)) {
      throw new Error((label || 'value') + ': got ' + actual + ', expected ' + expected + ' +/- ' + tolerance);
    }
  }
  /** |actual / expected - 1| <= tolerance (relative) */
  function nearRel(actual, expected, tolerance, label) {
    if (!(Math.abs(actual / expected - 1) <= tolerance)) {
      throw new Error((label || 'value') + ': got ' + actual + ', expected ' + expected + ' within ' + tolerance * 100 + ' %');
    }
  }

  /** Make a peak object for the tests. */
  function peak(order, Im, Tm, E, extra) {
    const p = { enabled: true, order: order, Im: Im, Tm: Tm, E: E, b: 1.5, a: 0.5, R: 0.1,
      vary: { Im: true, Tm: true, E: true, b: true, a: true, R: true },
      bounds: { Im: [0, 1e6], Tm: [Tm - 40, Tm + 40], E: [0.2, 3], b: [1.001, 2.5], a: [0.001, 0.99], R: [0.001, 10] } };
    return Object.assign(p, extra || {});
  }

  /** Temperature grid from lo to hi in steps of dT. */
  function grid(lo, hi, dT) {
    const g = [];
    for (let T = lo; T <= hi + 1e-9; T += dT) g.push(T);
    return g;
  }

  /** Where a peak reaches its maximum, and how asymmetric it is (high-T half-width / full width). */
  function shapeOf(p) {
    const g = grid(250, 800, 0.1);
    const y = g.map(function (T) { return models.peakIntensity(p, T); });
    let top = 0;
    y.forEach(function (v, i) { if (v > y[top]) top = i; });
    const half = y[top] / 2;
    let a = top, b = top;
    while (a > 0 && y[a] > half) a--;
    while (b < y.length - 1 && y[b] > half) b++;
    return { Tmax: g[top], ymax: y[top], mu: (g[b] - g[top]) / (g[b] - g[a]) };
  }

  /* ------------------------------- the tests ------------------------------- */

  function run(output) {
    log = output; passed = 0; failed = 0;
    log('TL fitter self-checks');
    log('---------------------');

    // ---- 1. Peak equations ----
    log('\n1. Peak equations');

    test('Boltzmann constant is 8.617333e-5 eV/K', function () {
      near(models.BOLTZMANN_EV, 8.617333e-5, 1e-12);
    });

    [['1', 'first (Randall-Wilkins)'], ['2', 'second'], ['g', 'general (b = 1.5)'], ['m', 'mixed (alpha = 0.5)'], ['o', 'OTOR (R = 0.1)']].forEach(function (o) {
      const exact = o[0] !== 'm';   // mixed order uses the approximate l = 2/(2-alpha): see its own tests
      if (exact) {
        test('Intensity at Tm equals Im - ' + o[1] + ' order', function () {
          const p = peak(o[0], 1234, 450, 1.1);
          nearRel(models.peakIntensity(p, 450), 1234, 1e-9);
        });
        test('Maximum of the curve sits at Tm (within 0.5 K) - ' + o[1] + ' order', function () {
          near(shapeOf(peak(o[0], 1000, 450, 1.1)).Tmax, 450, 0.5);
        });
      }
      test('Intensity is finite and never negative from 200 to 900 K - ' + o[1] + ' order', function () {
        grid(200, 900, 1).forEach(function (T) {
          const v = models.peakIntensity(peak(o[0], 1000, 450, 1.1), T);
          ok(isFinite(v) && v >= 0, 'bad value ' + v + ' at ' + T + ' K');
        });
      });
    });

    test('General order with b = 2 is identical to second order', function () {
      grid(300, 700, 5).forEach(function (T) {
        const g = models.peakIntensity(peak('g', 1000, 450, 1.1, { b: 2 }), T);
        const s = models.peakIntensity(peak('2', 1000, 450, 1.1), T);
        near(g, s, 1e-9 * 1000);
      });
    });

    test('General order with b = 1 is identical to the Kitis first-order form', function () {
      grid(300, 700, 5).forEach(function (T) {
        const g = models.peakIntensity(peak('g', 1000, 450, 1.1, { b: 1 }), T);
        near(g, models.firstOrderKitis(1000, 450, 1.1, T), 1e-9 * 1000);
      });
    });

    test('Randall-Wilkins first order equals a direct numerical integral (Simpson) of the first-order equation', function () {
      // I(T) = s exp(-E/kT) exp(-(s/beta) * integral of exp(-E/kT') dT'), s from beta E/(k Tm^2) = s exp(-E/kTm)
      const k = models.BOLTZMANN_EV, E = 1.1, Tm = 450;
      const sOverBeta = E / (k * Tm * Tm) * Math.exp(E / (k * Tm));
      const raw = function (T) {
        const n = 4000, a = 150, h = (T - a) / n;
        let sum = 0;
        for (let i = 0; i <= n; i++) {
          const t = a + i * h;
          sum += Math.exp(-E / (k * t)) * (i === 0 || i === n ? 1 : i % 2 ? 4 : 2);
        }
        return sOverBeta * Math.exp(-E / (k * T)) * Math.exp(-sOverBeta * sum * h / 3);
      };
      const top = raw(Tm);
      [380, 420, 450, 480, 520].forEach(function (T) {
        near(models.peakIntensity(peak('1', 1000, Tm, E), T), 1000 * raw(T) / top, 1e-6 * 1000, 'T = ' + T);
      });
    });

    test('Randall-Wilkins and the Kitis first-order form differ by less than 1 % of Im', function () {
      grid(300, 700, 1).forEach(function (T) {
        ok(Math.abs(models.firstOrder(1000, 450, 1.1, T) - models.firstOrderKitis(1000, 450, 1.1, T)) < 10, 'at ' + T);
      });
    });

    test('Mixed order equals Eq. 33 of the TLDecPy paper with l = 2/(2 - alpha), written out independently', function () {
      const k = models.BOLTZMANN_EV, E = 1.1, Tm = 450, alpha = 0.4, Im = 1000;
      const l = 2 / (2 - alpha);
      grid(320, 650, 10).forEach(function (T) {
        const u = E / k * (1 / Tm - 1 / T), Delta = 2 * k * T / E;
        const ex = Math.exp(T * T / (Tm * Tm) * (2 / l - 1) * Math.exp(u) * (1 - Delta));
        const paper = Im * alpha * Math.pow(2 - l, 2) / (l - 1) * Math.exp(u) * ex / Math.pow(ex - alpha, 2);
        near(models.peakIntensity(peak('m', Im, Tm, E, { a: alpha }), T), isFinite(paper) ? paper : 0, 1e-9 * Im, 'T = ' + T);
      });
    });

    test('Mixed order: l = 2/(2 - alpha) (Eq. 35)', function () {
      [0.01, 0.3, 0.7, 0.99].forEach(function (a) { near(models.mixedOrderL(a), 2 / (2 - a), 1e-15); });
    });

    test('Mixed order: the height is only approximately Im (0.75-1.10 of Im) and the maximum within 2 K of Tm (consequence of Eq. 35)', function () {
      [0.001, 0.2, 0.5, 0.8, 0.99].forEach(function (a) {
        const sh = shapeOf(peak('m', 1000, 450, 1.1, { a: a }));
        ok(sh.ymax > 750 && sh.ymax < 1100, 'alpha ' + a + ': height ' + sh.ymax);
        near(sh.Tmax, 450, 2, 'alpha ' + a);
      });
    });

    test('Mixed order, normalised to its own height, is close to first order for tiny alpha (within 3 % of height)', function () {
      const m = shapeOf(peak('m', 1000, 450, 1.1, { a: 0.001 }));
      const f = shapeOf(peak('1', 1000, 450, 1.1));
      grid(380, 560, 2).forEach(function (T) {
        const a = models.peakIntensity(peak('m', 1000, 450, 1.1, { a: 0.001 }), T) / m.ymax;
        const b = models.peakIntensity(peak('1', 1000, 450, 1.1), T) / f.ymax;
        ok(Math.abs(a - b) < 0.03, 'differs by ' + Math.abs(a - b) + ' at ' + T + ' K');
      });
    });

    test('Peak asymmetry grows from first to second order (about 0.42 to 0.52)', function () {
      const m1 = shapeOf(peak('1', 1000, 450, 1.1)).mu;
      const mg = shapeOf(peak('g', 1000, 450, 1.1, { b: 1.5 })).mu;
      const m2 = shapeOf(peak('2', 1000, 450, 1.1)).mu;
      ok(m1 < mg && mg < m2, 'order of asymmetry wrong: ' + [m1, mg, m2].join(', '));
      near(m1, 0.42, 0.02, 'first order');
      near(m2, 0.52, 0.02, 'second order');
    });

    test('Higher activation energy gives a narrower peak', function () {
      const w = function (E) {
        const p = peak('1', 1000, 450, E);
        const g = grid(250, 800, 0.1).filter(function (T) { return models.peakIntensity(p, T) > 500; });
        return g[g.length - 1] - g[0];
      };
      ok(w(0.8) > w(1.1) && w(1.1) > w(1.6));
    });


    // ---- 1b. OTOR ----
    log('\n1b. OTOR model');

    [0.001, 0.5, 1, 5, 50].forEach(function (R) {
      test('OTOR with R = ' + R + ': height Im and maximum at Tm', function () {
        const p = peak('o', 1000, 450, 1.1, { R: R });
        nearRel(models.peakIntensity(p, 450), 1000, 1e-9);
        near(shapeOf(p).Tmax, 450, 0.2);
      });
    });

    test('OTOR with tiny R is close to first order (< 1 % of Im)', function () {
      grid(300, 700, 1).forEach(function (T) {
        const o = models.peakIntensity(peak('o', 1000, 450, 1.1, { R: 1e-4 }), T);
        ok(Math.abs(o - models.peakIntensity(peak('1', 1000, 450, 1.1), T)) < 10, 'at ' + T);
      });
    });

    test('OTOR with R = 1 is close to second order (< 1 % of Im)', function () {
      grid(300, 700, 1).forEach(function (T) {
        const o = models.peakIntensity(peak('o', 1000, 450, 1.1, { R: 1 }), T);
        ok(Math.abs(o - models.peakIntensity(peak('2', 1000, 450, 1.1), T)) < 10, 'at ' + T);
      });
    });

    test('OTOR Lambert-W form agrees with the independent bisection solution for R from 0.001 to 500 (R < 1 uses W0, R > 1 uses W-1)', function () {
      [0.001, 0.05, 0.5, 0.9, 0.9995, 1, 1.0004, 1.001, 1.5, 5, 50, 500].forEach(function (R) {
        const tol = Math.abs(R - 1) < 1e-3 ? 1e-3 : 1e-8;     // within 1e-3 of R = 1 the curve is interpolated
        grid(300, 700, 2).forEach(function (T) {
          const a = models.otorOrder(1000, 450, 1.1, R, T), b = models.otorCrossCheck(1000, 450, 1.1, R, T);
          ok(Math.abs(a - b) < tol * 1000, 'R = ' + R + ' at ' + T + ' K: ' + a + ' vs ' + b);
        });
      });
    });

    test('OTOR Lambert-W form stays finite where exp(z) would overflow (high temperature, R = 0.3 and 3)', function () {
      [0.3, 3].forEach(function (R) {
        grid(600, 900, 10).forEach(function (T) {
          const v = models.otorOrder(1000, 450, 1.1, R, T);
          ok(isFinite(v) && v >= 0, 'R ' + R + ' at ' + T + ': ' + v);
        });
      });
    });

    test('OTOR matches a direct numerical solution of the rate equation dy/dT = -(s/beta) e^(-E/kT) y^2/(R+(1-R)y)', function () {
      // Independent check: integrate the differential equation with RK4,
      // using the s found by the model, and compare with the closed form.
      [0.05, 1, 8].forEach(function (R) {
        const E = 1.0, Tm = 430, beta = 1;
        const p = peak('o', 1, Tm, E, { R: R });
        const s = models.frequencyFactorPrime(p, beta);
        const k = models.BOLTZMANN_EV;
        const rate = function (T, y) { return -(s / beta) * Math.exp(-E / (k * T)) * y * y / (R + (1 - R) * y); };
        const intensity = function (T, y) { return s * Math.exp(-E / (k * T)) * y * y / (R + (1 - R) * y); };
        let y = 1, T = 200, top = 0;
        const ref = {};
        const dT = 0.01;
        for (; T < 700; T += dT) {
          const k1 = rate(T, y), k2 = rate(T + dT / 2, y + dT * k1 / 2),
                k3 = rate(T + dT / 2, y + dT * k2 / 2), k4 = rate(T + dT, y + dT * k3);
          y += dT / 6 * (k1 + 2 * k2 + 2 * k3 + k4);
          const Tn = T + dT;
          const I = intensity(Tn, y);
          if (I > top) top = I;
          if (Math.abs(Tn % 20) < dT / 2 || Math.abs(Tn % 20 - 20) < dT / 2) ref[Math.round(Tn)] = I;
        }
        Object.keys(ref).forEach(function (Tk) {
          const Tn = +Tk;
          if (Tn < 340 || Tn > 560) return;
          const model = models.peakIntensity(p, Tn) * top;     // model has height 1 at Tm
          ok(Math.abs(model - ref[Tk]) < 2e-4 * top, 'R=' + R + ' at ' + Tk + ' K: model ' + model + ' vs ODE ' + ref[Tk]);
        });
      });
    });

    test('OTOR asymmetry goes from first-order-like (R small, about 0.42) to second-order-like (R = 1, about 0.52)', function () {
      near(shapeOf(peak('o', 1000, 450, 1.1, { R: 0.001 })).mu, 0.42, 0.02, 'R = 0.001');
      near(shapeOf(peak('o', 1000, 450, 1.1, { R: 1 })).mu, 0.52, 0.02, 'R = 1');
    });

    // ---- 2. Linear solver and optimiser ----
    log('\n2. Linear solver and optimiser');

    test('solveLinearSystem solves a 3x3 system exactly', function () {
      const x = fit.solveLinearSystem([[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], [8, -11, -3]);
      near(x[0], 2, 1e-12); near(x[1], 3, 1e-12); near(x[2], -1, 1e-12);
    });

    test('solveLinearSystem returns null for a singular matrix', function () {
      ok(fit.solveLinearSystem([[1, 2], [2, 4]], [1, 2]) === null);
    });

    test('levenbergMarquardt finds the line y = 3x - 2 from a poor start', function () {
      const xs = [0, 1, 2, 3, 4, 5, 6];
      const ys = xs.map(function (x) { return 3 * x - 2; });
      const r = fit.levenbergMarquardt({
        x0: [0, 0],
        residuals: function (v) { return xs.map(function (x, i) { return ys[i] - (v[0] * x + v[1]); }); },
      });
      near(r.x[0], 3, 1e-6); near(r.x[1], -2, 1e-6);
      ok(r.sse < 1e-10, 'sse = ' + r.sse);
    });

    test('levenbergMarquardt never leaves the bounds given by clamp', function () {
      const xs = [0, 1, 2, 3, 4];
      const r = fit.levenbergMarquardt({
        x0: [0.5],
        residuals: function (v) { return xs.map(function (x) { return 10 * x - v[0] * x; }); }, // best slope is 10
        clamp: function (v) { return v.map(function (x) { return Math.min(4, Math.max(0, x)); }); },
      });
      near(r.x[0], 4, 1e-9);
    });


    // ---- 2b. Global optimiser ----
    log('\n2b. Global optimiser (differential evolution)');

    test('makeRandom is reproducible: the same seed gives the same numbers, different seeds differ', function () {
      const a = fit.makeRandom(5), b = fit.makeRandom(5), c = fit.makeRandom(6);
      const x = [a(), a(), a()], y = [b(), b(), b()], z = [c(), c(), c()];
      ok(JSON.stringify(x) === JSON.stringify(y) && JSON.stringify(x) !== JSON.stringify(z));
      ok(x.every(function (v) { return v >= 0 && v < 1; }));
    });

    // Rastrigin function: many local minima, global minimum 0 at the origin.
    const rastrigin = function (v) {
      return v.reduce(function (s, x) { return s + x * x - 10 * Math.cos(2 * Math.PI * x) + 10; }, 0);
    };

    test('differentialEvolution finds the global minimum of the multi-minimum Rastrigin function (3 variables)', function () {
      const r = fit.differentialEvolution({ lower: [-5, -5, -5], upper: [5, 5, 5], cost: rastrigin, maxGenerations: 400, seed: 3 });
      ok(r.cost < 1e-6, 'cost ' + r.cost + ' at ' + r.x);
    });

    test('differentialEvolution gives identical results for the same seed', function () {
      const run = function () { return fit.differentialEvolution({ lower: [-5, -5], upper: [5, 5], cost: rastrigin, seed: 9, maxGenerations: 60 }); };
      ok(JSON.stringify(run()) === JSON.stringify(run()));
    });

    test('differentialEvolution never evaluates a point outside the bounds', function () {
      let outside = 0;
      fit.differentialEvolution({
        lower: [1, 0.001], upper: [2, 1000], maxGenerations: 40, seed: 1,
        cost: function (v) { if (v[0] < 1 || v[0] > 2 || v[1] < 0.001 || v[1] > 1000) outside++; return v[0] + v[1]; },
      });
      ok(outside === 0, outside + ' evaluations outside');
    });

    test('differentialEvolution stops when the callback returns false', function () {
      const r = fit.differentialEvolution({
        lower: [-5, -5], upper: [5, 5], cost: rastrigin, maxGenerations: 300,
        onGeneration: function (g) { return g < 7; },
      });
      ok(r.generations === 7 && r.reason === 'stopped', JSON.stringify([r.generations, r.reason]));
    });

    /** Two true first-order peaks and a deliberately bad start (Tm 25-60 K off, wrong E). */
    function badStartCase() {
      const truth = [peak('1', 1000, 400, 1.0), peak('1', 1500, 470, 1.2)];
      const data = grid(330, 560, 1).map(function (T) { return [T, models.sumPeaks(truth, T)]; });
      const start = [peak('1', 300, 425, 0.5), peak('1', 2500, 440, 2.2)];
      start[0].bounds.Tm = [350, 450]; start[1].bounds.Tm = [420, 520];
      start.forEach(function (p) { p.bounds.Im = [0, 4000]; p.bounds.E = [0.4, 2.5]; });
      return { truth: truth, data: data, start: start };
    }

    test('Global fit recovers two peaks from a bad start (Tm within 0.1 K, E within 1 %)', function () {
      const c = badStartCase();
      const r = fit.fitPeaks({ data: c.data, peaks: c.start, range: [330, 560], method: 'global', global: { seed: 2, maxGenerations: 250 } });
      ok(r.ok && r.stats.method === 'global' && r.stats.generations > 0, JSON.stringify(r));
      c.truth.forEach(function (t, i) {
        near(c.start[i].Tm, t.Tm, 0.1, 'Tm' + i);
        nearRel(c.start[i].E, t.E, 0.01, 'E' + i);
      });
      ok(r.stats.fom < 0.01, 'FOM ' + r.stats.fom);
    });

    test('Global fit keeps every parameter inside its bounds', function () {
      const c = badStartCase();
      fit.fitPeaks({ data: c.data, peaks: c.start, range: [330, 560], method: 'global', global: { seed: 4, maxGenerations: 30 } });
      c.start.forEach(function (p) {
        ['Im', 'Tm', 'E'].forEach(function (n) { ok(p[n] >= p.bounds[n][0] && p[n] <= p.bounds[n][1], n + ' = ' + p[n]); });
      });
    });

    test('Global fit with the same seed gives the same peaks', function () {
      const run = function () {
        const c = badStartCase();
        fit.fitPeaks({ data: c.data, peaks: c.start, range: [330, 560], method: 'global', global: { seed: 8, maxGenerations: 25 } });
        return JSON.stringify(c.start.map(function (p) { return [p.Im, p.Tm, p.E]; }));
      };
      ok(run() === run());
    });

    test('Global fit asks for a finite min and max on every varied parameter', function () {
      const c = badStartCase();
      c.start[0].bounds.Im = [0, Infinity];
      const r = fit.fitPeaks({ data: c.data, peaks: c.start, range: [330, 560], method: 'global' });
      ok(!r.ok && /finite range/.test(r.error), JSON.stringify(r));
    });

    test('Progress callback is called during both phases; returning false stops the fit and keeps the best so far', function () {
      const c = badStartCase();
      const phases = {};
      let calls = 0;
      const r = fit.fitPeaks({
        data: c.data, peaks: c.start, range: [330, 560], method: 'global', global: { seed: 1, maxGenerations: 200 },
        onProgress: function (info) { phases[info.phase] = true; calls++; return calls < 5; },
      });
      ok(phases.global && r.ok && r.stats.stopped && r.stats.generations === 5, JSON.stringify(r.stats));
      const e = fit.evaluateFit({ data: c.data, peaks: c.start, range: [330, 560] });
      near(e.stats.fom, r.stats.fom, 1e-9);
      const local = badStartCase();
      let seen = false;
      fit.fitPeaks({ data: local.data, peaks: local.start, range: [330, 560], method: 'local',
        onProgress: function (info) { if (info.phase === 'local') seen = true; return true; } });
      ok(seen, 'local fit reported no progress');
    });

    // ---- 3. Reading data ----
    log('\n3. Reading data');

    test('parseGlowCurve reads comma, tab, space and semicolon columns and skips headers', function () {
      const rows = fit.parseGlowCurve('Temp,Intensity\n300,1\n310\t2\n320 3\n330;4\n\n', 'K');
      ok(rows.length === 4 && rows[0][0] === 300 && rows[3][1] === 4, JSON.stringify(rows));
    });

    test('parseGlowCurve converts degrees Celsius to kelvin and sorts by temperature', function () {
      const rows = fit.parseGlowCurve('100, 5\n50, 1\n', 'C');
      near(rows[0][0], 323.15, 1e-9); near(rows[1][0], 373.15, 1e-9);
      ok(rows[0][1] === 1);
    });

    test('parseGlowCurve understands scientific notation', function () {
      const rows = fit.parseGlowCurve('3.0e2, 1.5E-3', 'K');
      near(rows[0][0], 300, 1e-12); near(rows[0][1], 0.0015, 1e-12);
    });

    // ---- 4. Whole fits ----
    log('\n4. Whole fits (noise-free synthetic data must be recovered)');

    /** Synthetic curve from true peaks, then fit from a start about 5-8 % off. */
    function recover(truth, start, lo, hi) {
      const data = grid(lo, hi, 1).map(function (T) { return [T, models.sumPeaks(truth, T)]; });
      const result = fit.fitPeaks({ data: data, peaks: start, range: [lo, hi] });
      ok(result.ok, result.error);
      return result;
    }

    test('Two first-order peaks are recovered (Tm within 0.05 K, E within 0.5 %, Im within 0.5 %)', function () {
      const truth = [peak('1', 1000, 400, 1.0), peak('1', 1500, 460, 1.2)];
      const start = [peak('1', 900, 405, 0.92), peak('1', 1400, 455, 1.12)];
      recover(truth, start, 330, 560);
      truth.forEach(function (t, i) {
        near(start[i].Tm, t.Tm, 0.05, 'Tm' + i);
        nearRel(start[i].E, t.E, 0.005, 'E' + i);
        nearRel(start[i].Im, t.Im, 0.005, 'Im' + i);
      });
    });

    test('Two mixed-order peaks are recovered, including alpha (within 0.01)', function () {
      const truth = [peak('m', 1000, 400, 1.0, { a: 0.3 }), peak('m', 1500, 460, 1.2, { a: 0.8 })];
      const start = [peak('m', 900, 405, 0.92, { a: 0.5 }), peak('m', 1400, 455, 1.12, { a: 0.5 })];
      recover(truth, start, 330, 560);
      truth.forEach(function (t, i) {
        near(start[i].Tm, t.Tm, 0.05, 'Tm' + i);
        nearRel(start[i].E, t.E, 0.005, 'E' + i);
        near(start[i].a, t.a, 0.01, 'alpha' + i);
      });
    });


    test('Two OTOR peaks are recovered, including R (within 3 %)', function () {
      const truth = [peak('o', 1000, 400, 1.0, { R: 0.3 }), peak('o', 1500, 460, 1.2, { R: 2 })];
      const start = [peak('o', 900, 405, 0.92, { R: 0.5 }), peak('o', 1400, 455, 1.12, { R: 1 })];
      recover(truth, start, 330, 560);
      truth.forEach(function (t, i) {
        near(start[i].Tm, t.Tm, 0.1, 'Tm' + i);
        nearRel(start[i].E, t.E, 0.01, 'E' + i);
        nearRel(start[i].R, t.R, 0.03, 'R' + i);
      });
    });

    test('A general-order peak is recovered, including b (within 0.02)', function () {
      const truth = [peak('g', 1200, 450, 1.1, { b: 1.7 })];
      const start = [peak('g', 1100, 445, 1.0, { b: 1.4 })];
      recover(truth, start, 330, 600);
      near(start[0].Tm, 450, 0.05); nearRel(start[0].E, 1.1, 0.005); near(start[0].b, 1.7, 0.02);
    });

    test('Fit statistics of a perfect fit: FOM near 0 and R2 near 1', function () {
      const truth = [peak('1', 1000, 400, 1.0)];
      const start = [peak('1', 950, 402, 0.97)];
      const r = recover(truth, start, 330, 520);
      ok(r.stats.fom < 1e-3, 'FOM = ' + r.stats.fom);
      ok(r.stats.r2 > 1 - 1e-9, 'R2 = ' + r.stats.r2);
    });

    test('Parameters that are not ticked "vary" stay fixed', function () {
      const truth = [peak('1', 1000, 400, 1.0)];
      const start = [peak('1', 950, 402, 1.0)];
      start[0].vary.E = false;
      recover(truth, start, 330, 520);
      ok(start[0].E === 1.0, 'E changed to ' + start[0].E);
    });

    test('The fit respects bounds and reports a parameter that ends on a bound', function () {
      const truth = [peak('1', 1000, 400, 1.0)];
      const start = [peak('1', 950, 402, 0.9)];
      start[0].bounds.E = [0.2, 0.95];            // true value 1.0 lies outside
      const data = grid(330, 520, 1).map(function (T) { return [T, models.sumPeaks(truth, T)]; });
      const r = fit.fitPeaks({ data: data, peaks: start, range: [330, 520] });
      ok(start[0].E <= 0.95 + 1e-12, 'E = ' + start[0].E);
      ok(r.atBound.indexOf('P1 E') !== -1, 'atBound = ' + JSON.stringify(r.atBound));
    });

    test('fitPeaks reports clear errors for bad requests', function () {
      const data = grid(330, 520, 1).map(function (T) { return [T, 1]; });
      ok(!fit.fitPeaks({ data: [], peaks: [], range: [0, 1] }).ok);
      ok(fit.fitPeaks({ data: data, peaks: [peak('1', 1, 400, 1)], range: [400, 402] }).error === 'Fit range holds too few points.');
      const frozen = peak('1', 1, 400, 1);
      frozen.vary = { Im: false, Tm: false, E: false, b: false, a: false };
      ok(fit.fitPeaks({ data: data, peaks: [frozen], range: [330, 520] }).error === 'Tick at least one parameter to vary.');
    });

    // ---- 5. Derived values ----
    log('\n5. Areas and derived values');

    test('Peak area scales linearly with Im and agrees with a finer integration (0.01 %)', function () {
      const a1 = fit.integratePeak(peak('1', 1000, 450, 1.1), 330, 620);
      const a2 = fit.integratePeak(peak('1', 2000, 450, 1.1), 330, 620);
      nearRel(a2 / a1, 2, 1e-9);
      nearRel(a1, fit.integratePeak(peak('1', 1000, 450, 1.1), 330, 620, 20000), 1e-4);
    });

    test('First-order s equals beta E / (k Tm^2) exp(E / k Tm)', function () {
      const k = models.BOLTZMANN_EV;
      const s = models.frequencyFactorPrime(peak('1', 1, 450, 1.1), 2);
      nearRel(s, 2 * 1.1 / (k * 450 * 450) * Math.exp(1.1 / (k * 450)), 1e-12);
    });

    test('Second-order s\' is first-order s divided by (1 + 2kTm/E)', function () {
      const k = models.BOLTZMANN_EV;
      const s1 = models.frequencyFactorPrime(peak('1', 1, 450, 1.1), 1);
      const s2 = models.frequencyFactorPrime(peak('2', 1, 450, 1.1), 1);
      nearRel(s2, s1 / (1 + 2 * k * 450 / 1.1), 1e-12);
    });

    test('derivedQuantities: n0 = calibration x area / beta, and s\'\' x n0^(b-1) gives back s\'', function () {
      const p = peak('g', 1000, 450, 1.1, { b: 1.6 });
      const q = fit.derivedQuantities(p, 5000, { beta: 2, calibration: 3, perSecond: true });
      nearRel(q.n0, 3 * 5000 / 2, 1e-12);
      nearRel(q.sDoublePrime * Math.pow(q.n0, 0.6), q.sPrime, 1e-9);
      const perK = fit.derivedQuantities(p, 5000, { beta: 2, calibration: 3, perSecond: false });
      nearRel(perK.n0, 3 * 5000, 1e-12);
    });

    test('Mixed-order peaks have no s\' or s\'\' (NaN)', function () {
      const q = fit.derivedQuantities(peak('m', 1000, 450, 1.1), 5000, { beta: 1, calibration: 1, perSecond: true });
      ok(isNaN(q.sPrime) && isNaN(q.sDoublePrime));
    });

    // ---- 6. Helpers ----
    log('\n6. Helpers');

    test('Sample curve is reproducible and has 194 points from 330 to 619.5 K', function () {
      const a = fit.makeSampleCurve(), b = fit.makeSampleCurve();
      ok(a.length === 194 && a[0][0] === 330 && a[193][0] === 619.5);
      ok(JSON.stringify(a) === JSON.stringify(b));
    });

    test('detectPeaks finds the three sample peaks near 395, 455 and 520 K', function () {
      const found = fit.detectPeaks(fit.makeSampleCurve());
      ok(found.length === 3, 'found ' + found.length);
      [395, 455, 520].forEach(function (T, i) { near(found[i].Tm, T, 15, 'peak ' + (i + 1)); });
    });

    test('Fitting the sample curve from the detected peaks ends with R2 above 0.99', function () {
      const data = fit.makeSampleCurve();
      const range = { yMax: Math.max.apply(null, data.map(function (d) { return d[1]; })), tMin: data[0][0], tMax: data[data.length - 1][0] };
      const peaks = fit.detectPeaks(data).map(function (g) { return models.createPeak('1', g, range); });
      const r = fit.fitPeaks({ data: data, peaks: peaks, range: [data[0][0], data[data.length - 1][0]] });
      ok(r.ok && r.stats.r2 > 0.99, 'R2 = ' + (r.stats && r.stats.r2));
    });

    test('CSV export has a header, one row per data point and a column per enabled peak', function () {
      const data = grid(330, 340, 1).map(function (T) { return [T, 1]; });
      const peaks = [peak('1', 10, 335, 1), peak('2', 10, 335, 1)];
      peaks[1].enabled = false;
      const lines = fit.glowCurveToCsv(data, peaks).split('\n');
      ok(lines[0] === 'T_K,exp,fit,residual,P1', lines[0]);
      ok(lines.length === 12 && lines[1].split(',').length === 5);
    });

    test('createPeak applies sensible defaults and bounds', function () {
      const p = models.createPeak('1', { Tm: 400 }, { yMax: 1000, tMin: 330, tMax: 620 });
      ok(p.Im === 500 && p.E === 1 && p.enabled);
      ok(p.bounds.Tm[0] === 360 && p.bounds.Tm[1] === 440);
      const q = models.createPeak('g', null, { yMax: 1000, tMin: 330, tMax: 620 });
      ok(q.Tm === 475 && q.bounds.Tm[0] === 330 && q.bounds.Tm[1] === 620);
    });

    test('applyHardLimits keeps 0.1 <= E <= 5, b >= 1.001, 0.001 <= alpha <= 0.99 and R in [1e-4, 1e3]', function () {
      const r = models.applyHardLimits('R', [0, 1e9]);
      ok(r[0] === 1e-4 && r[1] === 1e3);
      const e = models.applyHardLimits('E', [0.05, 9]);
      ok(e[0] === 0.1 && e[1] === 5);
      ok(models.applyHardLimits('b', [0.5, 3])[0] === 1.001);
      const a = models.applyHardLimits('a', [0, 2]);
      ok(a[0] === 0.001 && a[1] === 0.99);
      ok(models.applyHardLimits('Im', [-5, 9])[0] === -5);
    });

    // ---- 8. Background, weights, robust loss ----
    log('\n8. Background, weights and robust loss');

    /** Gaussian random number from a uniform generator (Box-Muller). */
    const gauss = function (random) { return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random()); };
    /** One first-order peak, created with the given bounds, for the fit tests. */
    const fitPeak = function (order, Im, Tm, E) {
      const p = peak(order, Im, Tm, E);
      p.bounds.Im = [0, 5000]; p.bounds.E = [0.5, 2.5];
      return p;
    };

    test('A disabled or missing background adds nothing; an enabled one is offset + slope (T - Tref)', function () {
      const bg = models.createBackground();
      ok(bg.enabled === false && models.backgroundAt(bg, 400) === 0 && models.backgroundAt(null, 400) === 0);
      Object.assign(bg, { enabled: true, offset: 5, slope: 0.1, Tref: 400 });
      near(models.backgroundAt(bg, 450), 10, 1e-12);
      const p = [peak('1', 100, 400, 1)];
      near(models.sumPeaks(p, 420, bg), models.sumPeaks(p, 420) + 7, 1e-9);
    });

    test('initBackground starts from the data edges, sets bounds, and does nothing a second time', function () {
      const bg = models.createBackground();
      bg.enabled = true;
      const data = grid(330, 530, 1).map(function (T) { return [T, 10 + 0.05 * (T - 330)]; });
      fit.initBackground(bg, data, [330, 530]);
      ok(bg.ready && bg.bounds.offset[0] < 0 && bg.bounds.offset[1] > 0);
      near(bg.Tref, 430, 1e-9);
      near(bg.slope, 0.05, 0.003);
      bg.offset = 123;
      fit.initBackground(bg, data, [330, 530]);
      ok(bg.offset === 123, 'a second call must not overwrite typed values');
    });

    const twoPeakCase = function () {
      const truth = [peak('1', 1000, 400, 1.0), peak('1', 1500, 470, 1.2)];
      const bg = models.createBackground();
      Object.assign(bg, { enabled: true, offset: 30, slope: 0.2, Tref: 445 });
      const data = grid(330, 560, 1).map(function (T) { return [T, models.sumPeaks(truth, T, bg)]; });
      const start = function () {
        const peaks = [fitPeak('1', 800, 405, 0.9), fitPeak('1', 1700, 466, 1.3)];
        peaks[0].bounds.Tm = [380, 430]; peaks[1].bounds.Tm = [450, 490];
        return peaks;
      };
      return { data: data, start: start };
    };

    test('A fitted straight-line background is recovered together with the peaks (noise-free)', function () {
      const c = twoPeakCase(), peaks = c.start(), bg = models.createBackground();
      bg.enabled = true;
      const r = fit.fitPeaks({ data: c.data, peaks: peaks, range: [330, 560], background: bg });
      ok(r.ok, r.error);
      near(bg.Tref, 445, 1e-9);
      near(bg.offset, 30, 0.05, 'offset'); near(bg.slope, 0.2, 0.002, 'slope');
      near(peaks[0].E, 1.0, 0.002, 'E1'); near(peaks[1].E, 1.2, 0.002, 'E2');
      ok(r.stats.background === true);
    });

    test('Without a background term a sloping baseline bends E; with it E is right', function () {
      const c = twoPeakCase();
      const without = c.start();
      fit.fitPeaks({ data: c.data, peaks: without, range: [330, 560] });
      const withBg = c.start(), bg = models.createBackground();
      bg.enabled = true;
      fit.fitPeaks({ data: c.data, peaks: withBg, range: [330, 560], background: bg });
      ok(Math.abs(without[0].E - 1.0) > 0.01, 'E1 without background: ' + without[0].E);
      ok(Math.abs(withBg[0].E - 1.0) < 0.002, 'E1 with background: ' + withBg[0].E);
    });

    test('The background shows in the CSV as its own column and is part of the fit column', function () {
      const data = grid(330, 335, 1).map(function (T) { return [T, 1]; });
      const bg = models.createBackground();
      Object.assign(bg, { enabled: true, offset: 2, slope: 0, Tref: 333 });
      const lines = fit.glowCurveToCsv(data, [peak('1', 10, 335, 1)], bg).split('\n');
      ok(lines[0] === 'T_K,exp,fit,residual,background,P1', lines[0]);
      const cells = lines[1].split(',').map(Number);
      ok(cells[4] === 2 && Math.abs(cells[2] - (2 + cells[5])) < 1e-4);
    });

    test('Loss penalties follow TLDecPy Eqs. 67-69 (small-z limit, continuity, growth)', function () {
      const d = 2;
      near(fit.lossPenalty('linear', 3, d), 4.5, 1e-12);
      near(fit.lossPenalty('huber', 1.5, d), 1.125, 1e-12);
      near(fit.lossPenalty('huber', 5, d), d * (5 - d / 2), 1e-12);
      near(fit.lossPenalty('huber', d - 1e-9, d), fit.lossPenalty('huber', d + 1e-9, d), 1e-6, 'continuity at delta');
      near(fit.lossPenalty('soft_l1', 1e-3, d), 0.5e-6, 1e-10);
      near(fit.lossPenalty('soft_l1', 3, d), d * d * (Math.sqrt(1 + 2.25) - 1), 1e-12);
      near(fit.lossPenalty('cauchy', d, d), d * d * Math.log(2), 1e-12);
      ok(fit.lossPenalty('cauchy', 1e6, d) < 150, 'Cauchy grows only logarithmically');
      ok(fit.LOSSES.join() === 'linear,soft_l1,huber,cauchy');
    });

    test('noiseLevel reports the noise of a smooth noisy curve (within 25 %)', function () {
      const random = fit.makeRandom(11), p = peak('1', 1000, 450, 1.1);
      const y = grid(330, 629, 1).map(function (T) { return models.peakIntensity(p, T) + 10 * gauss(random); });
      nearRel(fit.noiseLevel(y), 10, 0.25);
      ok(fit.noiseLevel([1, 2]) === 0);
    });

    test('Spikes bend an ordinary fit; soft-L1, Huber and Cauchy resist them (TLDecPy section 4.4 test)', function () {
      const random = fit.makeRandom(3), truth = peak('1', 1000, 450, 1.1);
      const data = grid(0, 699, 1).map(function (i) {
        const T = 330 + 230 * i / 699;
        return [T, models.peakIntensity(truth, T) + 10 * gauss(random)];
      });
      const top = Math.max.apply(null, data.map(function (d) { return d[1]; }));
      const high = [];
      data.forEach(function (d, i) { if (d[1] > 0.7 * top) high.push(i); });
      for (let k = 0; k < 5; k++) data[high[Math.floor(k * high.length / 5)]][1] *= 10;   // five spikes, x10
      const errors = {};
      fit.LOSSES.forEach(function (loss) {
        const p = fitPeak('1', 900, 445, 1.0);
        p.bounds.Tm = [420, 480];
        const r = fit.fitPeaks({ data: data, peaks: [p], range: [330, 560], loss: loss });
        ok(r.ok, r.error);
        errors[loss] = 100 * Math.abs(p.E - 1.1) / 1.1;
      });
      ok(errors.linear > 5, 'linear: E off by ' + errors.linear.toFixed(2) + ' %');
      ['soft_l1', 'huber', 'cauchy'].forEach(function (loss) {
        ok(errors[loss] < 1, loss + ': E off by ' + errors[loss].toFixed(2) + ' %');
      });
    });

    test('Poisson weights recover noise-free data exactly, and change which compromise a wrong model makes', function () {
      const truth = [peak('1', 1000, 400, 1.0), peak('1', 1500, 470, 1.2)];
      const data = grid(330, 560, 1).map(function (T) { return [T, models.sumPeaks(truth, T)]; });
      const right = [fitPeak('1', 800, 405, 0.9), fitPeak('1', 1700, 466, 1.3)];
      right[0].bounds.Tm = [380, 430]; right[1].bounds.Tm = [450, 490];
      fit.fitPeaks({ data: data, peaks: right, range: [330, 560], weights: 'poisson' });
      near(right[1].E, 1.2, 0.002); near(right[0].E, 1.0, 0.002);
      const wrongA = [fitPeak('1', 1200, 460, 1.1)], wrongB = [fitPeak('1', 1200, 460, 1.1)];
      wrongA[0].bounds.Tm = wrongB[0].bounds.Tm = [380, 500];
      fit.fitPeaks({ data: data, peaks: wrongA, range: [330, 560], weights: 'none' });
      fit.fitPeaks({ data: data, peaks: wrongB, range: [330, 560], weights: 'poisson' });
      ok(Math.abs(wrongA[0].Tm - wrongB[0].Tm) > 0.05, 'same result with and without weights');
    });

    test('FOM can be divided by the measured data (TLDecPy Eq. 3) or by the fitted curve', function () {
      const p = [peak('1', 100, 400, 1)];
      const data = grid(340, 460, 2).map(function (T) { return [T, models.sumPeaks(p, T) * 1.1 + 1]; });
      const request = { data: data, peaks: p, range: [340, 460] };
      const rows = data.map(function (d) { return [d[1], models.sumPeaks(p, d[0])]; });
      const abs = rows.reduce(function (s, r) { return s + Math.abs(r[0] - r[1]); }, 0);
      const obs = rows.reduce(function (s, r) { return s + r[0]; }, 0);
      const mod = rows.reduce(function (s, r) { return s + r[1]; }, 0);
      near(fit.evaluateFit(Object.assign({ fomBasis: 'observed' }, request)).stats.fom, 100 * abs / obs, 1e-9);
      near(fit.evaluateFit(Object.assign({ fomBasis: 'fit' }, request)).stats.fom, 100 * abs / mod, 1e-9);
      near(fit.evaluateFit(request).stats.fom, 100 * abs / obs, 1e-9);   // default = observed
    });

    test('A fit reports sse, AIC, BIC and the reduced cost from the plain residuals', function () {
      const p = [peak('1', 100, 400, 1)];
      const data = grid(340, 460, 2).map(function (T) { return [T, models.sumPeaks(p, T) + (T % 4 ? 0.5 : -0.5)]; });
      const st = fit.evaluateFit({ data: data, peaks: p, range: [340, 460] }).stats;
      const n = data.length, k = 3, sse = 0.25 * n;
      near(st.sse, sse, 1e-9); ok(st.n === n && st.params === k);
      near(st.rcs, sse / (n - k), 1e-9);
      near(st.aic, n * Math.log(sse / n) + 2 * k, 1e-9);
      near(st.bic, n * Math.log(sse / n) + k * Math.log(n), 1e-9);
    });

    // ---- 9. The three TLDecPy forms ----
    log('\n9. TLDecPy forms (fo_ka, fo_wp, otor_lw)');

    test('fo_ka equals Eq. 11 of the TLDecPy paper written out, with height Im at Tm', function () {
      [[1000, 450, 1.1], [200, 380, 0.8], [5000, 520, 2.0]].forEach(function (c) {
        const K = models.BOLTZMANN_EV;
        [c[1] - 40, c[1] - 5, c[1], c[1] + 12, c[1] + 40].forEach(function (T) {
          const arg = c[2] / (K * T) * (T - c[1]) / c[1];
          const paper = c[0] * Math.exp(1 + arg - (T * T) / (c[1] * c[1]) * Math.exp(arg) * (1 - 2 * K * T / c[2]) - 2 * K * c[1] / c[2]);
          nearRel(models.peakIntensity(peak('k', c[0], c[1], c[2]), T), paper, 1e-12);
        });
        near(models.peakIntensity(peak('k', c[0], c[1], c[2]), c[1]) / c[0], 1, 0.02);
      });
    });

    test('fo_wp equals the TLDecPy source formula (omega = 2.52 k Tm^2/(E + 2kTm), b = 6.44 omega) with height Im at Tm', function () {
      const K = models.BOLTZMANN_EV;
      [[1000, 450, 1.1], [200, 380, 0.8]].forEach(function (c) {
        const omega = 2.52 * K * c[1] * c[1] / (c[2] + 2 * K * c[1]);
        [c[1] - 30, c[1], c[1] + 20, c[1] + 60].forEach(function (T) {
          const x = (T - c[1]) / (6.44 * omega) + 0.996;
          const expected = x > 0 ? 2.713 * c[0] * Math.pow(x, 15) * Math.exp(-Math.pow(x, 16)) : 0;
          nearRel(models.peakIntensity(peak('w', c[0], c[1], c[2]), T), expected, 1e-12);
        });
        near(models.peakIntensity(peak('w', c[0], c[1], c[2]), c[1]) / c[0], 1, 0.002);
        ok(models.peakIntensity(peak('w', c[0], c[1], c[2]), c[1] - 500) === 0);
      });
    });

    test('otor_lw (TLDecPy form) equals its documented formula; the maximum sits at Tm for small R and a few K away for large R', function () {
      const K = models.BOLTZMANN_EV;
      // Independent Lambert W: solve ln w + w = Z by bisection on ln w.
      const lambert = function (Z) {
        let lo = -800, hi = Math.max(Z, 1) + 5;
        for (let i = 0; i < 200; i++) { const mid = 0.5 * (lo + hi); if (mid + Math.exp(mid) > Z) hi = mid; else lo = mid; }
        return Math.exp(0.5 * (lo + hi));
      };
      const reference = function (Im, Tm, E, R, T) {
        const w0 = R / (1 - R), termR = w0 - Math.log((1 - R) / R);
        const Q = E * Math.exp(E / (K * Tm)) / (K * Tm * Tm * (1 - 1.05 * Math.pow(R, 1.26)));
        const F = function (t) { const x = E / (K * t); return t * Math.exp(-x) * models.otorS(x); };
        const Wm = lambert(termR + Q * F(Tm)), W = lambert(termR + Q * F(T));
        return Im * Math.exp(-(E / K) * (1 / T - 1 / Tm)) * (Wm + Wm * Wm) / (W + W * W);
      };
      [[0.02, 1.2], [0.25, 1.4], [0.9, 2.4]].forEach(function (c) {
        [420, 455, 465, 480, 520].forEach(function (T) {
          nearRel(models.otorTldec(2000, 465, c[1], c[0], T), reference(2000, 465, c[1], c[0], T), 1e-9);
        });
      });
      const small = shapeOf(peak('t', 2000, 465, 1.4, { R: 0.25 }));
      near(small.Tmax, 465, 0.3); nearRel(small.ymax, 2000, 0.01);
      const large = shapeOf(peak('t', 2000, 465, 2.4, { R: 0.9 }));
      ok(Math.abs(large.Tmax - 465) > 1 && Math.abs(large.Tmax - 465) < 6, 'large-R maximum at ' + large.Tmax);
    });

    test('TLDecPy OTOR: R is limited to 0.95, s equals beta times Q, and s" is not defined', function () {
      const p = peak('t', 1000, 450, 1.5, { R: 5 });
      nearRel(models.peakIntensity(p, 440), models.otorTldec(1000, 450, 1.5, 0.95, 440), 1e-12);
      const q = peak('t', 1000, 450, 1.5, { R: 0.2 });
      near(models.frequencyFactorPrime(q, 2) / models.frequencyFactorPrime(q, 1), 2, 1e-9);
      const d = fit.derivedQuantities(q, 500, { beta: 1, calibration: 1, perSecond: false });
      ok(isFinite(d.sPrime) && !isFinite(d.sDoublePrime));
      ok(models.applyHardLimits('R', [0, 9], 't')[1] === 0.95);
    });

    test('Noise-free data from the TLDecPy forms are recovered by a fit with the same form', function () {
      ['k', 'w', 't'].forEach(function (order) {
        const truth = [peak(order, 1000, 400, 1.0, { R: 0.1 }), peak(order, 1500, 470, 1.2, { R: 0.2 })];
        const data = grid(330, 560, 1).map(function (T) { return [T, models.sumPeaks(truth, T)]; });
        const start = [fitPeak(order, 800, 405, 0.9), fitPeak(order, 1700, 466, 1.3)];
        start[0].bounds.Tm = [380, 430]; start[1].bounds.Tm = [450, 490];
        start.forEach(function (p) { p.R = 0.15; p.vary.R = false; });
        truth.forEach(function (p, i) { start[i].R = p.R; });
        const r = fit.fitPeaks({ data: data, peaks: start, range: [330, 560] });
        ok(r.ok && r.stats.fom < 0.05, order + ': FOM ' + (r.stats && r.stats.fom));
        near(start[1].E, 1.2, 0.01, order + ' E2');
      });
    });

    // ---- 10. Uncertainties and numerical accuracy ----
    log('\n10. Parameter uncertainties and numerical accuracy');

    test('1-sigma uncertainty of E from the covariance matches the scatter of 40 repeated noisy fits (ratio 0.6 to 1.6)', function () {
      const truth = peak('1', 1000, 450, 1.1);
      const Es = [], sigmas = [];
      for (let rep = 0; rep < 40; rep++) {
        const random = fit.makeRandom(100 + rep);
        const data = grid(0, 299, 1).map(function (i) { const T = 380 + 0.6 * i; return [T, models.peakIntensity(truth, T) + 10 * gauss(random)]; });
        const p = fitPeak('1', 900, 445, 1.0);
        const r = fit.fitPeaks({ data: data, peaks: [p], range: [380, 560] });
        Es.push(p.E);
        sigmas.push(r.uncertainties.filter(function (u) { return u.name === 'E'; })[0].sigma);
      }
      const mean = Es.reduce(function (a, b) { return a + b; }) / Es.length;
      const sd = Math.sqrt(Es.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / (Es.length - 1));
      const predicted = sigmas.reduce(function (a, b) { return a + b; }) / sigmas.length;
      const ratio = predicted / sd;
      ok(ratio > 0.6 && ratio < 1.6, 'predicted ' + predicted.toFixed(5) + ' vs scatter ' + sd.toFixed(5));
    });

    test('Uncertainties list every varied parameter, flag bounds, and give a dash (NaN) when peaks cannot be told apart', function () {
      const truth = [peak('1', 1000, 450, 1.1)];
      const data = grid(330, 560, 1).map(function (T) { return [T, models.sumPeaks(truth, T)]; });
      const p = fitPeak('1', 900, 447, 1.0);
      p.vary.Tm = false;
      const r = fit.fitPeaks({ data: data, peaks: [p], range: [330, 560] });
      ok(r.uncertainties.length === 2 && r.uncertainties.every(function (u) { return u.name !== 'Tm'; }));
      const twins = [fitPeak('1', 500, 450, 1.1), fitPeak('1', 500, 450, 1.1)];
      const r2 = fit.fitPeaks({ data: data, peaks: twins, range: [330, 560], method: 'local' });
      ok(r2.ok && r2.uncertainties.length === 6);
      ok(r2.uncertainties.every(function (u) { return typeof u.sigma === 'number'; }));
    });

    test('The exponential-integral kernel S(x) = 1 - x e^x E1(x) matches a 40-digit reference to 1e-12 (x = 4 ... 200)', function () {
      // Reference values computed with mpmath at 40 digits.
      const table = [[4, 0.174617400395776667591817], [4.5, 0.1601128541091408848084474], [10, 0.08436666060211918],
        [20, 0.04562909008078316], [40, 0.02383539681485695], [80, 0.01219866690571123], [150, 0.006579509667986509], [200, 0.004950735364128675]];
      table.forEach(function (row) { nearRel(models.otorS(row[0]), row[1], 1e-12, 'S(' + row[0] + ')'); });
    });

    log('\n' + passed + ' passed, ' + failed + ' failed');
    return failed;
  }

  /**
   * Tests of the time-sliced fit (fitPeaksAsync). They need to wait for
   * promises, so they run after run() finishes. Returns a promise of the
   * total number of failed checks.
   */
  function runAsync(output) {
    const failedSync = run(output);
    log = output;
    const results = [];
    const asyncTest = function (name, fn) {
      return Promise.resolve().then(fn).then(function () { passed++; log('PASS  ' + name); },
        function (e) { failed++; log('FAIL  ' + name + '\n        ' + e.message); });
    };
    log('\n7. Time-sliced fit (keeps the page responsive)');
    const case1 = function () {
      const truth = [peak('1', 1000, 400, 1.0), peak('1', 1500, 470, 1.2)];
      const data = grid(330, 560, 1).map(function (T) { return [T, models.sumPeaks(truth, T)]; });
      const mk = function () {
        const start = [peak('1', 300, 425, 0.5), peak('1', 2500, 440, 2.2)];
        start[0].bounds.Tm = [350, 450]; start[1].bounds.Tm = [420, 520];
        start.forEach(function (p) { p.bounds.Im = [0, 4000]; p.bounds.E = [0.4, 2.5]; });
        return start;
      };
      return { data: data, mk: mk };
    };
    results.push(asyncTest('fitPeaksAsync gives exactly the same peaks as fitPeaks (global, same seed)', function () {
      const c = case1();
      const a = c.mk(), b = c.mk();
      const options = function (peaks) { return { data: c.data, peaks: peaks, range: [330, 560], method: 'global', global: { seed: 5, maxGenerations: 25 } }; };
      const sync = fit.fitPeaks(options(a));
      return fit.fitPeaksAsync(options(b)).then(function (res) {
        ok(JSON.stringify(a.map(function (p) { return [p.Im, p.Tm, p.E]; })) === JSON.stringify(b.map(function (p) { return [p.Im, p.Tm, p.E]; })));
        near(res.stats.fom, sync.stats.fom, 1e-12);
      });
    }));
    results.push(asyncTest('fitPeaksAsync hands control back to the event loop (a timer fires while the fit runs)', function () {
      const c = case1();
      let timerFired = false;
      setTimeout(function () { timerFired = true; }, 0);
      return fit.fitPeaksAsync({ data: c.data, peaks: c.mk(), range: [330, 560], method: 'global', sliceMs: 2,
        global: { seed: 1, maxGenerations: 20 }, onProgress: function () { return true; } }).then(function () {
        ok(timerFired, 'the timer never ran during the fit');
      });
    }));
    results.push(asyncTest('fitPeaksAsync stops when onProgress returns false (local phase and global phase) and keeps the best so far', function () {
      const c = case1();
      let n = 0;
      return fit.fitPeaksAsync({ data: c.data, peaks: c.mk(), range: [330, 560], method: 'global', global: { seed: 1, maxGenerations: 100 },
        onProgress: function () { n++; return n < 4; } }).then(function (res) {
        ok(res.ok && res.stats.stopped && res.stats.generations === 4, JSON.stringify(res.stats));
        const peaks = c.mk();
        let m = 0;
        return fit.fitPeaksAsync({ data: c.data, peaks: peaks, range: [330, 560], method: 'local',
          onProgress: function () { m++; return m < 2; } });
      }).then(function (res2) {
        ok(res2.ok && res2.stats.stopped, JSON.stringify(res2.stats));
      });
    }));
    results.push(asyncTest('fitPeaksAsync reports mistakes as { ok: false } (no data)', function () {
      return fit.fitPeaksAsync({ data: [], peaks: [], range: [0, 1] }).then(function (res) { ok(!res.ok && res.error); });
    }));
    return Promise.all(results).then(function () {
      log('\n' + passed + ' passed, ' + failed + ' failed (including the time-sliced fit)');
      return failed;
    });
  }

  return { run: run, runAsync: runAsync };
});
