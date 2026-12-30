/**
 * bg-app.js  -  The page itself: reads the controls, runs the fits, shows the results
 */
(function () {
  'use strict';

  /** Top-bar addresses. An empty one leaves the button in place but inactive. */
  const LINKS = {
    youtube: 'https://youtu.be/nBFDWEgZQtQ',   // <- paste the tutorial address here when the video is ready
    analysis: 'https://analysis.sci-sim.com/',
    software: 'https://sciapps.sci-sim.com/CIE1931.html',
  };

  const C = BG.core;
  const $ = function (id) { return document.getElementById(id); };
  const canvas = $('plot');

  let points = [];      // absorption points { E, a, x, y }
  let sample = null;    // the simulated sample on show, or null
  let warnings = [];
  const OUT = 1.5, FARTHEST = 20;   // zoom-out step, and its limit as a multiple of the data's own span
  let view = 'raw';
  let calculated = false;                     // true once Calculate has been pressed for this data
  let pins = {};                              // clicked position { x, y } per plot, in plot units
  let zooms = { raw: [], tauc: [], urbach: [] }; // zoom steps per plot: { x: [a, b], y: [a, b] or null, fitted } or { edge: true }
  let result = {};      // { gap, urbach, tauc, ln }
  let axes = null;      // returned by the plot, for dragging

  document.querySelectorAll('[data-link]').forEach(function (a) {
    const url = LINKS[a.dataset.link];
    if (url) a.href = url; else a.addEventListener('click', function (e) { e.preventDefault(); });
  });

  /* ------------------------------ Small helpers ------------------------------ */

  const num = function (id) { const v = $(id).value; return v === '' ? NaN : Number(v); };
  const css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };
  function message(id, text, isError) { $(id).textContent = text; $(id).classList.toggle('err', !!isError); }
  function setRange(name, r) {
    $(name + '-from').value = r ? (Math.floor(r[0] * 1000) / 1000).toFixed(3) : '';
    $(name + '-to').value = r ? (Math.ceil(r[1] * 1000) / 1000).toFixed(3) : '';
  }
  function getRange(name) {
    const a = num(name + '-from'), b = num(name + '-to');
    return isFinite(a) && isFinite(b) && b > a ? [a, b] : null;
  }
  /** Decimals that reach the first uncertain digit, within limits. */
  function decimals(error, min, max) {
    return error > 0 ? Math.min(max, Math.max(min, -Math.floor(Math.log10(error)))) : max;
  }
  function table(head, rows) {
    const wrap = document.createElement('div'), t = document.createElement('table');
    wrap.className = 'table-wrap';
    [head].concat(rows).forEach(function (r, i) {
      const tr = t.insertRow();
      if (r.current) tr.className = 'current';
      (r.cells || r).forEach(function (v) {
        const cell = document.createElement(i ? 'td' : 'th');
        cell.textContent = v; tr.appendChild(cell);
      });
    });
    wrap.appendChild(t);
    return wrap;
  }
  function hint(text) {
    const p = document.createElement('p');
    p.className = 'hint'; p.style.margin = '8px 0 0'; p.textContent = text;
    return p;
  }

  /* ------------------------------ Loading data ------------------------------ */

  function showDataFields() {
    const k = $('y-kind').value;
    $('scale-label').hidden = k !== 'T' && k !== 'R';
    $('thickness-label').hidden = k !== 'A' && k !== 'T';
  }

  function setView(v) {
    view = v;
    document.querySelectorAll('[data-view]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.view === v);
      b.disabled = b.dataset.view !== 'raw' && !calculated;
    });
    $('btn-edge').hidden = v === 'raw';
  }

  /** Turn the text box into absorption points. fresh = new data: show the spectrum and wait for Calculate. */
  function load(fresh) {
    if (fresh) {
      calculated = false;
      zooms = { raw: [], tauc: [], urbach: [] };
      pins = {};
      ['tauc', 'base', 'urb'].forEach(function (n) { setRange(n, null); });
      setView('raw');
    }
    const kind = $('y-kind').value, percent = $('y-scale').value === 'pct', thickness = num('thickness');
    const parsed = C.parse($('data-text').value);
    const d = C.toAbsorption(parsed.rows, { unit: $('x-unit').value, kind: kind, percent: percent, thickness: thickness });
    points = d.points;
    warnings = [];
    if (points.length < 10) {
      points = []; result = {};
      message('data-status', 'Found ' + d.points.length + ' usable points; at least 10 are needed. Check the columns and the x and y settings.', true);
      render();
      return;
    }
    const isRatio = kind === 'T' || kind === 'R';
    const top = Math.max.apply(null, points.map(function (p) { return p.y; }));
    const E0 = points[0].E, E1 = points[points.length - 1].E;
    if (d.dropped) warnings.push(d.dropped + ' point(s) left out: ' + (isRatio ? 'values at or below 0, or above 100 %, are not physical.' : 'not usable.'));
    if (isRatio && percent && top <= 1.2) warnings.push('All values are below 1.2 %. If your data runs from 0 to 1, change the scale.');
    if (kind === 'T' && top > (percent ? 100 : 1)) warnings.push('Some transmittance values are above 100 %. Check the reference measurement.');
    if (d.saturated) warnings.push(d.saturated + ' point(s) have absorbance above 3, where many instruments saturate. Keep them out of the Tauc range.');
    if (E1 > 13 || E0 < 0.05) warnings.push('The energies run from ' + E0.toPrecision(3) + ' to ' + E1.toPrecision(3) + ' eV. Check the x setting.');
    message('data-status', points.length + ' points, ' + E0.toFixed(2) + '–' + E1.toFixed(2) + ' eV' +
      (sample ? '. Simulated data: ' + sample.name + '.' : '.') + (parsed.skipped ? ' ' + parsed.skipped + ' text line(s) skipped.' : ''));
    update();
  }

  function loadSample(id) {
    sample = C.SAMPLES[id];
    $('x-unit').value = sample.unit; $('y-kind').value = sample.kind; $('y-scale').value = 'pct';
    $('thickness').value = sample.thickness || '';
    $('transition').value = sample.transition;
    $('use-baseline').checked = false;
    $('data-text').value = C.simulate(id).map(function (r) { return r[0] + ', ' + r[1].toFixed(4); }).join('\n');
    showDataFields();
    load(true);
  }

  /* ------------------------------ Fitting ------------------------------ */

  /** Calculate button: keep ranges typed by hand, find the others, then show the Tauc plot. */
  function calculate() {
    if (!points.length) { message('fit-status', 'Load a spectrum first.', true); return; }
    const typed = { tauc: getRange('tauc'), base: getRange('base'), urb: getRange('urb') };
    calculated = true;
    setView('tauc');
    autoRanges(typed);
  }

  function autoRanges(keep) {
    if (!points.length) return;
    const typed = keep || {};
    zooms.tauc = [];
    delete pins.tauc;   // the y scale changes with the transition
    const xy = C.taucPoints(points, C.TRANSITIONS[$('transition').value].n);
    const r = typed.tauc || C.findLinear(xy, -Infinity, Infinity);
    setRange('tauc', r); setRange('base', typed.base); setRange('urb', typed.urb);
    const first = r && C.bandGap(xy, r, null);
    if (first) {
      if ($('use-baseline').checked && !typed.base) setRange('base', C.suggestBaseline(xy, first.Eg));
      if (!typed.urb) setRange('urb', C.findUrbach(C.urbachPoints(points), first.Eg));
    }
    update();
  }

  /** Refit with the ranges on the page. */
  function update() {
    $('base-range').hidden = !$('use-baseline').checked;
    result = {};
    message('fit-status', '');
    if (points.length && calculated) {
      const useBase = $('use-baseline').checked, base = getRange('base');
      const tr = getRange('tauc'), ur = getRange('urb');
      result.tauc = C.taucPoints(points, C.TRANSITIONS[$('transition').value].n);
      result.ln = C.urbachPoints(points);
      result.gap = tr && !(useBase && !base) ? C.bandGap(result.tauc, tr, useBase ? base : null) : null;
      result.urbach = ur ? C.urbach(result.ln, ur) : null;
      if (result.gap) message('fit-status', '');
      else if (isFinite(num('tauc-from')) && isFinite(num('tauc-to')) && !tr) message('fit-status', 'The start of the Tauc range must be below its end.', true);
      else if (!tr) message('fit-status', 'No straight region found. Set the Tauc range by hand.', true);
      else if (useBase && !base) message('fit-status', 'Set a baseline range below the edge.', true);
      else message('fit-status', 'This range gives no band gap. It needs at least 3 points on a rising part of the curve.', true);
    }
    render();
  }

  /** Automatic Eg for every transition type, for the comparison table. */
  function compareTransitions() {
    return Object.keys(C.TRANSITIONS).map(function (k) {
      const t = C.TRANSITIONS[k], xy = C.taucPoints(points, t.n), r = C.findLinear(xy, -Infinity, Infinity);
      return { key: k, name: t.name, label: t.label, range: r, gap: r && C.bandGap(xy, r, null) };
    });
  }

  /* ------------------------------ Results ------------------------------ */

  function fitWarnings() {
    const w = [], g = result.gap;
    if (!g) return w;
    if (g.line.n < 8) w.push('Only ' + g.line.n + ' points in the Tauc range. Measure with a smaller step for a safer value.');
    if (g.Eg < points[0].E) w.push('Eg lies outside the measured range, so it is an extrapolation.');
    if (g.line.r2 < 0.99) w.push('The Tauc range is not very straight (R² = ' + g.line.r2.toFixed(3) + ').');
    if (g.baseline && g.baseline.to > g.line.from) w.push('The baseline range overlaps the Tauc range.');
    return w;
  }

  function render() {
    $('warnings').replaceChildren.apply($('warnings'), warnings.concat(fitWarnings()).map(function (t) {
      const li = document.createElement('li'); li.textContent = t; return li;
    }));
    const box = $('results'), g = result.gap, u = result.urbach;
    box.replaceChildren();
    if (!g && !u) box.appendChild(hint(points.length ? (calculated ? 'No fit yet. Adjust the ranges.' : 'Press “Calculate band gap” to analyse this spectrum.') : 'Load a spectrum to see the band gap.'));
    if (g) {
      const d = decimals(Math.max(g.sigma, g.shift / 2), 2, 4);
      box.appendChild(table(['Band gap', 'Eg (eV)', '1σ (fit)', 'range ±15 %', 'Edge (nm)', 'Slope', 'R²', 'Points'], [[
        C.TRANSITIONS[$('transition').value].name, g.Eg.toFixed(d), '±' + g.sigma.toPrecision(2), '±' + g.shift.toPrecision(2),
        (C.HC / g.Eg).toFixed(1), g.line.b >= 0.01 && g.line.b < 1e4 ? g.line.b.toPrecision(4) : g.line.b.toExponential(3), g.line.r2.toFixed(5), g.line.n]]));
    }
    if (u) {
      const e = 1000, d = decimals(Math.max(u.sigma, u.shift / 2) * e, 0, 1);
      box.appendChild(table(['Urbach tail', 'E_U (meV)', '1σ (fit)', 'range ±15 %', 'R²', 'Points'], [[
        'ln α vs E', (u.EU * e).toFixed(d), '±' + (u.sigma * e).toPrecision(2), '±' + (u.shift * e).toPrecision(2), u.line.r2.toFixed(5), u.line.n]]));
    }
    if (points.length && calculated) {
      box.appendChild(table(['All transitions, automatic range', 'Eg (eV)', 'R²', 'Range (eV)'], compareTransitions().map(function (c) {
        return { current: c.key === $('transition').value, cells: [c.name + ' ' + c.label].concat(
          c.gap ? [c.gap.Eg.toFixed(3), c.gap.line.r2.toFixed(5), c.range[0].toFixed(2) + '–' + c.range[1].toFixed(2)] : ['no fit', '', '']) };
      })));
      if (sample) box.appendChild(hint('Simulated sample, made with Eg = ' + sample.Eg.toFixed(3) + ' eV and E_U = ' + (sample.EU * 1000) + ' meV.'));
      const kind = $('y-kind').value;
      box.appendChild(hint('“1σ (fit)” is the scatter of the points around the line. “range ±15 %” is the largest change when the ends of the range move by 15 % of its width; it is usually the more realistic error. ' +
        'The best R² does not show whether a gap is direct or indirect; decide that from the material. The comparison table uses no baseline.' +
        (kind === 'R' || kind === 'F' ? ' For powders α is replaced by F(R), which assumes that scattering does not change across the edge and the tail.' : '') +
        ((kind === 'A' || kind === 'T') && !(num('thickness') > 0) ? ' Without a thickness α is relative: Eg and E_U are unaffected, the slope is not comparable between films.' : '') +
        ' A weak background below the edge raises E_U.'));
    }
    if (!calculated) { $('output-box').hidden = true; $('btn-csv').textContent = 'Show output data'; }
    $('btn-csv').disabled = !calculated;
    if (!$('output-box').hidden) $('csv-output').value = outputData();
    drawPlot();
  }

  /**
   * Output data, tab-separated so it pastes into columns. Everything shares the first column (energy).
   * One extra row is added at E = Eg, so the slope line starts exactly where it meets the axis.
   */
  function outputData() {
    const g = result.gap, u = result.urbach, base = g && g.baseline;
    const value = function (line, E, from, to) {
      return line && E >= from - 1e-9 && E <= to + 1e-9 ? line.at(E).toPrecision(6) : '';
    };
    const w = u ? 0.25 * (u.line.to - u.line.from) : 0;
    const rows = points.map(function (p, i) { return { E: p.E, a: p.a, y: result.tauc[i][1] }; });
    if (g) rows.push({ E: g.Eg, isEg: true });
    rows.sort(function (p, q) { return p.E - q.E; });
    const side = [];
    if (g) side.push(['Eg (eV)', g.Eg.toFixed(5)], ['Eg 1 sigma (eV)', g.sigma.toPrecision(3)], ['Eg range shift (eV)', g.shift.toPrecision(3)],
      ['Tauc slope', g.line.b.toPrecision(6)], ['Tauc R2', g.line.r2.toFixed(6)], ['Tauc range (eV)', g.line.from + ' to ' + g.line.to]);
    if (u) side.push(['EU (meV)', (u.EU * 1000).toFixed(3)], ['EU 1 sigma (meV)', (u.sigma * 1000).toPrecision(3)], ['EU range shift (meV)', (u.shift * 1000).toPrecision(3)],
      ['Urbach R2', u.line.r2.toFixed(6)], ['Urbach range (eV)', u.line.from + ' to ' + u.line.to]);
    const head = ['E_eV', 'Tauc_y', 'Slope_line'].concat(base ? ['Baseline'] : [], ['alpha_or_FR', 'ln_alpha', 'Urbach_line', 'Result', 'Value']);
    return [head].concat(rows.map(function (r, i) {
      const line = !g ? '' : r.isEg && !base ? '0' : value(g.line, r.E, g.Eg, g.line.to);
      return [r.E.toFixed(5), r.isEg ? '' : r.y.toPrecision(6), line]
        .concat(base ? [value(base, r.E, base.from, g.Eg)] : [],
          [r.isEg ? '' : r.a.toPrecision(6), r.a > 0 ? Math.log(r.a).toFixed(5) : '', u ? value(u.line, r.E, u.line.from - w, u.line.to + w) : ''],
          side[i] || ['', '']);
    })).map(function (r) {
      const line = r.join('\t');
      return $('decimal').value === 'comma' ? line.replace(/(\d)\.(\d)/g, '$1,$2') : line;
    }).join('\n');
  }

  /* ------------------------------ Plot ------------------------------ */

  function residuals(xy, line) {
    return xy.filter(function (p) { return p[0] >= line.from && p[0] <= line.to; })
      .map(function (p) { return [p[0], p[1] - line.at(p[0])]; });
  }

  function drawPlot() {
    if (!points.length) { axes = BG.plot.draw(canvas, null); return; }
    const g = result.gap, u = result.urbach, kind = $('y-kind').value;
    const powder = kind === 'R' || kind === 'F', t = C.TRANSITIONS[$('transition').value];
    const E0 = points[0].E, E1 = points[points.length - 1].E;
    const margin = 0.02 * (E1 - E0);   // keeps range edges at the ends of the data easy to grab
    const s = { ranges: [], lines: [], residuals: [], marker: null, view: [E0 - margin, E1 + margin], xLabel: 'Photon energy (eV)' };
    if (view === 'raw') {
      s.points = points.map(function (p) { return [p.x, p.y]; });
      const xs = s.points.map(function (p) { return p[0]; });
      s.view = [Math.min.apply(null, xs), Math.max.apply(null, xs)];
      s.xLabel = { nm: 'Wavelength (nm)', eV: 'Photon energy (eV)', cm: 'Wavenumber (1/cm)' }[$('x-unit').value];
      const unit = $('y-scale').value === 'pct' ? ' (%)' : '';
      s.yLabel = { A: 'Absorbance', T: 'Transmittance' + unit, R: 'Reflectance' + unit, a: 'α (1/cm)', F: 'F(R)' }[kind];
      if (g) {
        const near = points.reduce(function (a, b) { return Math.abs(b.E - g.Eg) < Math.abs(a.E - g.Eg) ? b : a; });
        s.marker = { x: near.x, y: near.y, text: 'Eg at ' + (C.HC / g.Eg).toFixed(1) + ' nm' };
      }
    } else if (view === 'urbach') {
      s.points = result.ln;
      s.yLabel = powder ? 'ln F(R)' : 'ln α';
      const r = getRange('urb');
      if (r) s.ranges.push({ from: r[0], to: r[1], color: css('--range-urbach'), name: 'urb' });
      if (u) {
        const w = 0.25 * (u.line.to - u.line.from);
        s.lines.push({ at: u.line.at, from: u.line.from - w, to: u.line.to + w, color: css('--line-urbach') });        s.residuals = residuals(result.ln, u.line);
        s.marker = { x: u.line.xm, y: u.line.ym, text: 'E_U = ' + (u.EU * 1000).toFixed(1) + ' meV' };
      }
    } else {
      s.points = result.tauc;
      s.yLabel = powder ? t.label.replace('α', 'F(R)·') : t.label;
      const r = getRange('tauc'), b = $('use-baseline').checked && getRange('base');
      if (b) s.ranges.push({ from: b[0], to: b[1], color: css('--range-base'), name: 'base' });
      if (r) s.ranges.push({ from: r[0], to: r[1], color: css('--range-tauc'), name: 'tauc' });
      if (g) {
        if (g.baseline) s.lines.push({ at: g.baseline.at, from: g.baseline.from, to: g.Eg, color: css('--range-base'), dash: true });
        s.lines.push({ at: g.line.at, from: g.Eg, to: g.line.to });
        s.lines.push({ at: g.line.at, from: g.Eg, to: g.line.to, color: css('--line-tauc') });
        s.marker = { x: g.Eg, y: g.line.at(g.Eg), text: 'Eg = ' + g.Eg.toFixed(3) + ' eV' };
      }
    }
    s.full = s.view;
    if (g && view !== 'raw') {
      const rs = s.ranges.reduce(function (a, r) { return a.concat(r.from, r.to); }, [g.Eg]);
      const lo = Math.min.apply(null, rs), hi = Math.max.apply(null, rs), pad = 0.35 * Math.max(0.2, hi - lo);
      s.view = [Math.max(s.full[0], lo - pad), Math.min(s.full[1], hi + pad)];
      if (!(s.view[1] > s.view[0])) s.view = s.full;
    }
    const z = zooms[view][zooms[view].length - 1];
    if (z && !z.edge) { s.view = z.x; s.yView = z.y; }
    $('btn-unzoom').disabled = !z;
    $('btn-edge').disabled = !z || !!z.edge;
    $('btn-whole').disabled = !s.yView && s.view[0] === s.full[0] && s.view[1] === s.full[1];
    // While an edge is being dragged the axes stay still.
    if (drag) s.view = drag.view;
    const pin = pins[view];
    $('btn-hide').disabled = !pin;
    if (pin) {
      const raw = view === 'raw', ratio = raw && (kind === 'T' || kind === 'R') && $('y-scale').value === 'pct';
      s.pin = { x: pin.x, y: pin.y, xUnit: raw ? { nm: ' nm', eV: ' eV', cm: ' 1/cm' }[$('x-unit').value] : ' eV', yUnit: ratio ? ' %' : '' };
    }
    s.points = s.points.slice();
    axes = BG.plot.draw(canvas, s);
    axes.ranges = s.ranges; axes.view = s.view; axes.full = s.full; axes.points = s.points;
    const farX = s.view[1] - s.view[0] > FARTHEST * (s.full[1] - s.full[0]);
    const farY = axes.y[1] - axes.y[0] > FARTHEST * (axes.yFit[1] - axes.yFit[0]);
    $('btn-out-x').disabled = farX; $('btn-out-y').disabled = farY; $('btn-out').disabled = farX || farY;
  }

  /* ------------------------------ Zooming ------------------------------ */

  let zoomStart = null;   // where the drag began, in canvas pixels
  function place(e) {
    const r = canvas.getBoundingClientRect(), b = axes.box;
    return { x: Math.min(b.r, Math.max(b.l, e.clientX - r.left)), y: Math.min(b.b, Math.max(b.t, e.clientY - r.top)) };
  }
  function showZoomBox(p) {
    const q = zoomStart, st = $('zoom-box').style;
    st.left = Math.min(p.x, q.x) + 'px'; st.top = Math.min(p.y, q.y) + 'px';
    st.width = Math.abs(p.x - q.x) + 'px'; st.height = Math.abs(p.y - q.y) + 'px';
    $('zoom-box').hidden = false;
  }
  /** Zoom to the dragged area. A flat drag zooms the x axis only; a tiny one is ignored. */
  function finishZoom(p) {
    const q = zoomStart, wide = Math.abs(p.x - q.x) > 8, tall = Math.abs(p.y - q.y) > 8;
    cancelZoom();
    if (!wide && !tall) { setPin(p); return; }
    if (!wide) return;
    const x = [axes.toX(Math.min(p.x, q.x)), axes.toX(Math.max(p.x, q.x))];
    if ((x[1] - x[0]) / Math.abs(x[1]) < 1e-5) return;
    zooms[view].push({ x: x, y: tall ? [axes.toY(Math.max(p.y, q.y)), axes.toY(Math.min(p.y, q.y))] : null });
    drawPlot();
  }
  /** A click without dragging shows the values there; a click on the marked point or its label hides them. */
  function setPin(p) {
    const old = pins[view], b = axes.label;
    const onPoint = old && b && Math.hypot(axes.X(old.x) - p.x, axes.Y(old.y) - p.y) < 10;
    const onLabel = b && p.x >= b.l && p.x <= b.r && p.y >= b.t && p.y <= b.b;
    if (onPoint || onLabel) { clearPin(); return; }
    pins[view] = { x: axes.toX(p.x), y: axes.toY(p.y) };
    drawPlot();
  }
  function clearPin() { if (pins[view]) { delete pins[view]; drawPlot(); } }
  function cancelZoom() { zoomStart = null; $('zoom-box').hidden = true; }
  function undoZoom() { zooms[view].pop(); drawPlot(); }
  function addZoom(z) { zooms[view].push(z); drawPlot(); }
  function wholeSpectrum() { if (axes && !$('btn-whole').disabled) addZoom({ x: axes.full, y: null }); }
  /**
   * Show 1.5 times as much of an axis, also past the ends of the data. x stops at 0, because
   * energies and wavelengths cannot be negative. Zooming out from a fitted view never hides points.
   */
  function wider(v) { const d = (v[1] - v[0]) * (OUT - 1) / 2; return [v[0] - d, v[1] + d]; }
  function zoomOut(doX, doY) {
    if (!axes) return;
    const top = zooms[view][zooms[view].length - 1], fitted = !top || !top.y || !!top.fitted;
    let x = axes.view, y = doY ? wider(axes.y) : axes.y;
    if (doX) { x = wider(x); x[0] = Math.max(x[0], Math.min(0, axes.full[0])); }
    if (fitted) {
      axes.points.forEach(function (p) {
        if (p[0] >= x[0] && p[0] <= x[1]) y = [Math.min(y[0], p[1]), Math.max(y[1], p[1])];
      });
    }
    addZoom({ x: x, y: y, fitted: fitted });
  }
  $('btn-hide').onclick = clearPin;
  $('btn-unzoom').onclick = undoZoom;
  $('btn-out').onclick = function () { zoomOut(true, true); };
  $('btn-out-x').onclick = function () { zoomOut(true, false); };
  $('btn-out-y').onclick = function () { zoomOut(false, true); };
  $('btn-whole').onclick = wholeSpectrum;
  $('btn-edge').onclick = function () { addZoom({ edge: true }); };
  addEventListener('keydown', function (e) { if (e.key === 'Escape') { cancelZoom(); clearPin(); } });

  /* ------------------------------ Dragging range edges ------------------------------ */

  let drag = null;
  function edgeAt(e) {
    if (!axes || !axes.ranges) return null;
    const x = e.clientX - canvas.getBoundingClientRect().left;
    let best = null, reach = e.pointerType === 'touch' ? 22 : 9;
    axes.ranges.forEach(function (r) {
      ['from', 'to'].forEach(function (end) {
        const d = Math.abs(axes.X(r[end]) - x);
        if (d < reach) { reach = d; best = { id: r.name + '-' + end, view: axes.view }; }
      });
    });
    return best;
  }
  canvas.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || !axes) return;
    canvas.focus({ preventScroll: true });   // so that Esc reaches the page
    drag = edgeAt(e);
    if (drag) drag.start = { x: e.clientX, y: e.clientY };
    if (!drag) {
      const p = place(e), r = canvas.getBoundingClientRect();
      // Start only inside the plot area, not on the axis labels.
      if (Math.abs(p.x - (e.clientX - r.left)) > 1 || Math.abs(p.y - (e.clientY - r.top)) > 1) return;
      zoomStart = p;
    }
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', function (e) {
    if (zoomStart) { showZoomBox(place(e)); return; }
    if (!drag) { canvas.style.cursor = edgeAt(e) ? 'ew-resize' : ''; return; }
    if (!drag.moved && Math.abs(e.clientX - drag.start.x) < 3) return;   // still a click
    drag.moved = true;
    const v = axes.toX(e.clientX - canvas.getBoundingClientRect().left);
    const name = drag.id.split('-')[0], isFrom = /from$/.test(drag.id), r = getRange(name);
    if (!r) return;
    // Not past the view, and not past the data: there is nothing to fit out there.
    const x = Math.min(drag.view[1], points[points.length - 1].E, Math.max(drag.view[0], points[0].E, v));
    $(drag.id).value = (isFrom ? Math.min(x, r[1] - 0.02) : Math.max(x, r[0] + 0.02)).toFixed(3);
    update();
  });
  ['pointerup', 'pointercancel'].forEach(function (n) {
    canvas.addEventListener(n, function (e) {
      if (zoomStart) { if (n === 'pointerup') finishZoom(place(e)); else cancelZoom(); }
      if (drag) {
        const click = !drag.moved && n === 'pointerup';
        drag = null;
        if (click) setPin(place(e)); else drawPlot();
      }
    });
  });

  /** A typed range cannot leave the data, and the plot moves so that the range stays in view. */
  function rangeTyped() {
    let note = '';
    const v = Number(this.value);
    if (points.length && this.value !== '') {
      const E0 = Math.floor(points[0].E * 1000) / 1000, E1 = Math.ceil(points[points.length - 1].E * 1000) / 1000;
      if (v > E1 || v < E0) {
        const end = v > E1 ? E1 : E0;
        this.value = end.toFixed(3);
        note = 'Your data ' + (v > E1 ? 'end' : 'start') + ' at ' + end.toFixed(3) + ' eV (' + (C.HC / end).toFixed(0) + ' nm), so the range stops there.' +
          (v > E1 ? ' To fit up to ' + v + ' eV, measure down to ' + Math.floor(C.HC / v) + ' nm.' : '');
      }
    }
    update();
    if (note && !$('fit-status').classList.contains('err')) message('fit-status', note);
    if (axes && axes.ranges && axes.ranges.some(function (r) { return r.from < axes.view[0] || r.to > axes.view[1]; })) addZoom({ edge: true });
  }

  /* ------------------------------ Controls ------------------------------ */

  $('btn-zno').onclick = function () { loadSample('zno'); };
  $('btn-tio2').onclick = function () { loadSample('tio2'); };
  $('btn-load').onclick = function () { load(true); };
  $('data-text').addEventListener('input', function () { sample = null; });
  $('data-text').addEventListener('change', function () { load(true); });
  $('data-file').addEventListener('change', function () {
    const file = this.files[0];
    if (!file) return;
    file.text().then(function (text) { sample = null; $('data-text').value = text; load(true); },
      function () { message('data-status', 'That file could not be read.', true); });
  });
  ['x-unit', 'y-kind', 'y-scale'].forEach(function (id) {
    $(id).addEventListener('change', function () { sample = null; showDataFields(); if ($('data-text').value.trim()) load(true); });
  });
  $('thickness').addEventListener('change', function () { if (points.length) load(false); });
  $('transition').addEventListener('change', function () { if (calculated) autoRanges(); });
  $('use-baseline').addEventListener('change', function () {
    const g = result.gap;
    if (this.checked && !getRange('base') && g) setRange('base', C.suggestBaseline(result.tauc, g.Eg));
    update();
  });
  ['tauc', 'base', 'urb'].forEach(function (n) {
    ['-from', '-to'].forEach(function (e) { $(n + e).addEventListener('change', rangeTyped); });
  });
  $('btn-calc').onclick = calculate;
  $('btn-auto').onclick = function () {
    ['tauc', 'base', 'urb'].forEach(function (n) { setRange(n, null); });
    calculate();
  };
  $('btn-csv').onclick = function () {
    const box = $('output-box');
    if (!calculated) return;
    box.hidden = !box.hidden;
    this.textContent = box.hidden ? 'Show output data' : 'Hide output data';
    $('copy-status').textContent = '';
    if (!box.hidden) { $('csv-output').value = outputData(); box.scrollIntoView({ block: 'nearest' }); }
  };
  /** Any copy from the output box, by button or Ctrl+C, also carries an HTML table: Excel always splits that into columns. */
  $('csv-output').addEventListener('copy', function (e) {
    const text = this.value.slice(this.selectionStart, this.selectionEnd);
    if (!text || !e.clipboardData) return;
    const safe = function (v) { return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
    e.clipboardData.setData('text/plain', text.replace(/\n/g, '\r\n'));
    e.clipboardData.setData('text/html', '<table>' + text.split('\n').map(function (row) {
      return '<tr>' + row.split('\t').map(function (v) { return '<td>' + safe(v) + '</td>'; }).join('') + '</tr>';
    }).join('') + '</table>');
    e.preventDefault();
  });
  $('btn-copy').onclick = function () {
    const t = $('csv-output'), top = t.scrollTop;
    t.focus({ preventScroll: true }); t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* message below */ }
    t.scrollTop = top;
    $('copy-status').textContent = ok ? 'Copied. Click one cell in Excel and paste.' : 'Selected: press Ctrl+C to copy.';
  };
  $('decimal').addEventListener('change', function () { if (calculated) $('csv-output').value = outputData(); $('copy-status').textContent = ''; });
  document.querySelectorAll('[data-view]').forEach(function (b) {
    b.onclick = function () {
      setView(b.dataset.view);
      drawPlot();
    };
  });
  [['conv-nm', 'conv-ev', 4], ['conv-ev', 'conv-nm', 2]].forEach(function (c) {
    $(c[0]).addEventListener('input', function () { const v = num(c[0]); $(c[1]).value = v > 0 ? (C.HC / v).toFixed(c[2]) : ''; });
  });

  const resize = new ResizeObserver(drawPlot);
  resize.observe(canvas);
  if (document.fonts) document.fonts.ready.then(drawPlot);
  loadSample('zno');
})();
