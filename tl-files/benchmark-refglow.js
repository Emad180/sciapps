/**
 * benchmark-refglow.js  -  The four Refglow reference curves against the TLDecPy paper
 * =====================================================================================
 *
 * WHAT IT DOES
 *   Fits Refglow x001, x002, x005 and x009 (the GLOCANIN reference glow curves,
 *   in data/) with this app's own code and prints, for each curve, the figure of
 *   merit and the fitted parameters next to the values in Tables 10 and 12-15 of
 *   Romero-Nunez et al., "TLDecPy", Radiat. Meas. 197 (2026) 107749.
 *
 * HOW TO RUN
 *   node benchmark-refglow.js              all four curves, local fits (about 30 s)
 *   node benchmark-refglow.js 001 009      only these curves
 *   node benchmark-refglow.js --global     also a global search for x001 and x002
 *
 * WHICH MODEL FOR WHICH CURVE (as in the paper)
 *   x001, x002   first order, Kitis form (fo_ka)
 *   x005         first order, Weibull (fo_wp) + linear background
 *   x009         OTOR, TLDecPy's Lambert-W form (otor_lw), 9 peaks
 *   Each line also shows the app's exact first-order model (Randall-Wilkins)
 *   for x001, x002, x005, and the exact OTOR for x009 evaluated at the paper's
 *   parameters, so you can see what the choice of model form changes.
 *
 * Starting values are the reference values of the curves (x001, x002), the
 * paper's fitted values (x005, x009), as TLDecPy's own tutorials do.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const models = require('./tl-models.js');
const fit = require('./tl-fit.js');

const args = process.argv.slice(2);
const useGlobal = args.indexOf('--global') >= 0;
const wanted = args.filter(function (a) { return a[0] !== '-'; });
const load = function (id) { return fit.parseGlowCurve(fs.readFileSync(path.join(__dirname, 'data', 'refglow' + id + '.csv'), 'utf8'), 'K'); };
const makePeak = function (order, guess, data) {
  const yMax = Math.max.apply(null, data.map(function (d) { return d[1]; }));
  return models.createPeak(order, guess, { yMax: yMax, tMin: data[0][0], tMax: data[data.length - 1][0] });
};
const row = function (label, got, paper) { return '  ' + label.padEnd(8) + got + '   [paper ' + paper + ']'; };

/** Table 12 and 13: reference parameters [E, Tm, Im, s] and the paper's fit [E, Tm, Im, s]. */
const SYNTHETIC = {
  '001': { beta: 1.0, paperFom: 0.0045, peaks: [[1.1824, 490.50, 11000.0, 8.057e10, 1.1825, 490.34, 10968.0, 8.137e10]] },
  '002': { beta: 8.4, paperFom: 0.0099, peaks: [
    [1.3834, 417.20, 400.0, 3.981e16, 1.3830, 417.17, 398.2, 3.954e16],
    [1.4883, 456.60, 540.0, 1.640e16, 1.4828, 456.51, 543.3, 1.626e16],
    [1.5832, 484.10, 820.0, 2.005e16, 1.5831, 484.00, 835.9, 2.009e16],
    [2.0038, 511.70, 1620.0, 4.070e19, 2.0023, 511.66, 1623.0, 3.934e19]] },
};
/** Table 14: x005, [ref E, Tm, Im, s, fit E, Tm, Im, s]. */
const X005 = [[1.18, 358.0, 20.0, 1.9e16, 1.2367, 358.19, 20.1, 2.812e16], [1.48, 415.2, 169.0, 4.3e17, 1.4873, 415.27, 169.5, 1.124e17],
  [1.54, 453.8, 154.0, 5.5e16, 1.5759, 453.6, 154.5, 2.871e16], [1.54, 482.0, 237.0, 4.3e15, 1.4986, 482.38, 240.4, 3.39e14],
  [2.15, 509.3, 484.0, 8.7e20, 2.2775, 509.53, 484.7, 3.428e21]];
/** Table 15: x009 OTOR, [Im, E, Tm, R]. */
const X009 = [[9838.4, 1.2169, 387.56, 0.021038], [21209.7, 1.4059, 428.72, 0.252904], [22674.8, 2.3994, 464.98, 0.914876],
  [55571.9, 2.3172, 488.35, 0.072373], [5468.5, 0.7742, 494.41, 0.001350], [2127.9, 1.6775, 528.57, 0.034792],
  [7513.1, 1.6578, 554.66, 0.001443], [2060.9, 2.5849, 583.08, 0.000002], [2315.5, 1.8124, 602.89, 0.432273]];

function synthetic(id) {
  const spec = SYNTHETIC[id], data = load(id), full = [data[0][0], data[data.length - 1][0]];
  console.log('\nRefglow x' + id + ' (synthetic, beta = ' + spec.beta + ' K/s)');
  [['k', 'Kitis form (fo_ka)'], ['1', 'exact Randall-Wilkins']].forEach(function (variant) {
    const peaks = spec.peaks.map(function (r) {
      const p = makePeak(variant[0], { Tm: r[1], Im: r[2], E: r[0] }, data);
      p.bounds.E = [0.8, 2.6]; p.bounds.Im = [0, 3 * Math.max.apply(null, data.map(function (d) { return d[1]; }))];
      return p;
    });
    const res = fit.fitPeaks({ data: data, peaks: peaks, range: full, method: useGlobal ? 'global' : 'local', global: { seed: 7, maxGenerations: 200 } });
    console.log(' ' + variant[1] + ': FOM ' + res.stats.fom.toFixed(4) + ' %' + (variant[0] === 'k' ? '   [paper ' + spec.paperFom + ' %]' : ''));
    peaks.sort(function (a, b) { return a.Tm - b.Tm; }).forEach(function (p, i) {
      const r = spec.peaks[i], s = models.frequencyFactorPrime(p, spec.beta);
      console.log(row('P' + (i + 1), 'E ' + p.E.toFixed(4) + '  Tm ' + p.Tm.toFixed(2) + '  Im ' + p.Im.toFixed(1) + '  s ' + s.toExponential(3),
        'E ' + r[4] + '  Tm ' + r[5] + '  Im ' + r[6] + '  s ' + r[7].toExponential(3)));
    });
  });
}

function x005() {
  const data = load('005'), full = [data[0][0], data[data.length - 1][0]];
  console.log('\nRefglow x005 (experimental, beta = 1.0 K/s)');
  [['w', true, 'Weibull (fo_wp) + linear background (the paper\'s setting)'], ['1', true, 'exact Randall-Wilkins + linear background'], ['1', false, 'exact Randall-Wilkins, no background']].forEach(function (v) {
    const peaks = X005.map(function (r) {
      const p = makePeak(v[0], { Tm: r[1], Im: r[2], E: r[0] }, data);
      p.bounds.E = [0.5, 3]; p.bounds.Im = [0, 2000]; p.bounds.Tm = [r[1] - 15, r[1] + 15];
      return p;
    });
    const bg = models.createBackground();
    bg.enabled = v[1];
    const res = fit.fitPeaks({ data: data, peaks: peaks, range: full, background: bg });
    console.log(' ' + v[2] + ': FOM ' + res.stats.fom.toFixed(4) + ' %' + (v[0] === 'w' ? '   [paper 0.9924 %]' : ''));
    peaks.forEach(function (p, i) {
      const r = X005[i], s = models.frequencyFactorPrime(p, 1.0);
      console.log(row('P' + (i + 1), 'E ' + p.E.toFixed(4) + '  Tm ' + p.Tm.toFixed(2) + '  Im ' + p.Im.toFixed(1) + '  s ' + s.toExponential(3),
        'E ' + r[4] + '  Tm ' + r[5] + '  Im ' + r[6] + '  s ' + r[7].toExponential(3)));
    });
  });
}

function x009() {
  const data = load('009'), full = [data[0][0], data[data.length - 1][0]];
  console.log('\nRefglow x009 (measured TLD-700, 9 OTOR peaks)');
  const fomOf = function (order) {
    const peaks = X009.map(function (r) { return { order: order, Im: r[0], E: r[1], Tm: r[2], R: r[3] }; });
    let abs = 0, sum = 0;
    data.forEach(function (d) { abs += Math.abs(d[1] - models.sumPeaks(peaks, d[0])); sum += d[1]; });
    return 100 * abs / sum;
  };
  console.log(' paper Table 15 parameters, evaluated (no fit):');
  console.log('   TLDecPy form (otor_lw): FOM ' + fomOf('t').toFixed(4) + ' %   [paper 0.7861 %]');
  console.log('   exact OTOR:             FOM ' + fomOf('o').toFixed(4) + ' %   (the exact model is a different curve for the same numbers)');
  const peaks = X009.map(function (r) {
    const p = makePeak('t', { Tm: r[2], Im: r[0], E: r[1] }, data);
    p.R = r[3]; p.bounds.E = [0.5, 3]; p.bounds.R = [1e-6, 0.9]; p.bounds.Im = [0, 80000]; p.bounds.Tm = [r[2] - 20, r[2] + 20];
    return p;
  });
  const res = fit.fitPeaks({ data: data, peaks: peaks, range: full, method: 'local' });
  console.log(' local fit from the paper values, TLDecPy form: FOM ' + res.stats.fom.toFixed(4) + ' %   [paper 0.7861 %]');
  peaks.forEach(function (p, i) {
    const r = X009[i];
    console.log(row('P' + (i + 1), 'Im ' + p.Im.toFixed(1) + '  E ' + p.E.toFixed(4) + '  Tm ' + p.Tm.toFixed(2) + '  R ' + p.R.toFixed(6),
      'Im ' + r[0] + '  E ' + r[1] + '  Tm ' + r[2] + '  R ' + r[3]));
  });
}

const pick = function (id) { return !wanted.length || wanted.indexOf(id) >= 0; };
if (pick('001')) synthetic('001');
if (pick('002')) synthetic('002');
if (pick('005')) x005();
if (pick('009')) x009();
