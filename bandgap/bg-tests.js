/* Run with:  node bg-tests.js   Checks the formulas and recovers known Eg and EU from simulated spectra. */
const c = require('./bg-core.js');
let failed = 0;
function check(name, got, want, tol) {
  const ok = Math.abs(got - want) <= tol;
  if (!ok) failed++;
  console.log((ok ? 'ok    ' : 'FAIL  ') + name + ': ' + (+got.toPrecision(7)) + ' (expected ' + want + ' ± ' + tol + ')');
}
const abs = (rows, o) => c.toAbsorption(rows, Object.assign({ unit: 'nm', percent: true, thickness: 0 }, o));

check('375 nm in eV', c.toEnergy(375, 'nm'), 3.306245, 1e-6);
check('26666.67 1/cm in eV', c.toEnergy(1e7 / 375, 'cm'), 3.306245, 1e-6);
check('alpha from A = 1, 100 nm', abs([[400, 1]], { kind: 'A', thickness: 100 }).points[0].a, 230258.5, 0.1);
check('alpha from T = 10 %, 100 nm', abs([[400, 10]], { kind: 'T', thickness: 100 }).points[0].a, 230258.5, 0.1);
check('F(R) at R = 50 %', abs([[400, 50]], { kind: 'R' }).points[0].a, 0.25, 1e-12);
check('R <= 0 and R > 100 dropped', abs([[400, 0], [401, 101], [402, 50]], { kind: 'R' }).dropped, 2, 0);
[['comma', '400,0.5'], ['comma space', '400, 0.5'], ['tab', '400\t0.5'], ['decimal commas; ', '400,0;0,5'], ['decimal commas, spaces', '400,0 0,5']]
  .forEach(t => { const r = c.parse('nm,Abs\n' + t[1]).rows; check('parse ' + t[0], r.length === 1 && r[0][0] === 400 ? r[0][1] : NaN, 0.5, 0); });
const L = c.fitLine([[1, 2], [2, 4], [3, 6], [4, 8]], 1, 4);
check('line crossing', c.crossing(L, null).value, 0, 1e-12);

const B2 = c.fitLine([[0, 1], [1, 1.1], [2, 1.2]], 0, 2), L2 = c.fitLine([[3, 0], [4, 5], [5, 10]], 3, 5);
check('Tauc line meets baseline', c.crossing(L2, B2).value, 16 / 4.9, 1e-12);

function run(id, level, seed, baseline) {
  const s = c.SAMPLES[id], p = abs(c.simulate(id, level, seed), s).points;
  const t = c.taucPoints(p, c.TRANSITIONS[s.transition].n), r = c.findLinear(t, 0, 99);
  let g = c.bandGap(t, r, null);
  if (baseline) g = c.bandGap(t, r, c.suggestBaseline(t, g.Eg));
  const u = c.urbachPoints(p);
  return { g: g, r: r, u: c.urbach(u, c.findUrbach(u, g.Eg)) };
}
['zno', 'tio2'].forEach(id => {
  const s = c.SAMPLES[id];
  [0, 1].forEach(k => check(id + ' Eg, ' + (k ? 'noise' : 'no noise'), run(id, k, 12345, s.baseline).g.Eg, s.Eg, 0.005));
  const e = [], u = [];
  for (let i = 1; i <= 100; i++) { const q = run(id, 1, 1000 + 77 * i, s.baseline); e.push(q.g.Eg - s.Eg); u.push((q.u.EU - s.EU) * 1000); }
  const m = a => a.reduce((x, y) => x + y) / a.length, w = a => Math.max(...a.map(Math.abs));
  console.log('      ' + id + ', 100 noisy spectra, automatic ranges: Eg mean error ' + (m(e) * 1000).toFixed(1) + ' meV, worst ' + (w(e) * 1000).toFixed(1) +
    ' meV; EU mean error ' + m(u).toFixed(1) + ' meV, worst ' + w(u).toFixed(1) + ' meV');
  const d = run(id, 1, 12345, s.baseline);
  console.log('      ', d.r, 'sigma', d.g.sigma.toFixed(5), 'shift', d.g.shift.toFixed(5), 'EU', d.u.EU.toFixed(4), 'shift', d.u.shift.toFixed(4), [d.u.line.from, d.u.line.to]);
});
check('ZnO EU (eV)', run('zno', 1).u.EU, 0.06, 0.006);
check('TiO2 EU (eV)', run('tio2', 1).u.EU, 0.05, 0.006);
console.log(failed ? failed + ' FAILED' : 'All checks passed');
process.exitCode = failed ? 1 : 0;
