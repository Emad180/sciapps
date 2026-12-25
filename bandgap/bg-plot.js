/**
 * bg-plot.js  -  Plot drawn on an HTML canvas (same look as the TL app)
 * =====================================================================
 * BG.plot.draw(canvas, scene) draws points, shaded fit ranges, straight lines,
 * a marker for the result, a residual strip and axes. It knows nothing about band gaps.
 * It returns { X, toX, toY, y, yFit, box } so bg-app.js can drag range edges and zoom.
 *
 * scene = {
 *   points: [[x, y], ...], xLabel, yLabel, view: [xMin, xMax],
 *   yView: [yMin, yMax] or null (null = fit the visible points),
 *   ranges: [{ from, to, color }],
 *   lines:  [{ at: function (x), from, to, color, dash }],
 *   marker: { x, y, text } or null,
 *   residuals: [[x, r], ...],
 *   pin: { x, y, xUnit, yUnit } or null   (the clicked position: cross lines and its values)
 * }
 * Text and line colours come from bandgap.css (--muted, --border, --ink, --brand).
 */
(function () {
  'use strict';
  const M = { l: 62, r: 14, t: 12, b: 44 };
  const RESIDUAL = 60, GAP = 14;

  function niceStep(span, count) {
    const raw = span / count, p = Math.pow(10, Math.floor(Math.log10(raw)));
    return [1, 2, 2.5, 5, 10].map(function (k) { return k * p; }).find(function (s) { return s >= raw; });
  }
  function tick(v) {
    if (Math.abs(v) < 1e-12) return '0';
    const a = Math.abs(v);
    return a >= 1e4 || a < 0.001 ? v.toExponential(1).replace('e+', 'e') : String(+v.toPrecision(4));
  }

  function draw(canvas, scene) {
    const ratio = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    canvas.width = W * ratio; canvas.height = H * ratio;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    const css = getComputedStyle(canvas);
    const color = function (name) { return css.getPropertyValue(name).trim(); };
    g.textBaseline = 'middle';
    if (!scene) {
      g.fillStyle = color('--muted');
      g.font = '14px "IBM Plex Sans",sans-serif';
      g.fillText('Paste data or load a sample to begin.', 20, 30);
      return null;
    }
    g.font = '11px "IBM Plex Mono",monospace';

    const x0 = scene.view[0], x1 = scene.view[1];
    const pts = scene.points.filter(function (p) { return p[0] >= x0 && p[0] <= x1; });
    let lo = Infinity, hi = -Infinity;
    pts.forEach(function (p) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); });
    if (scene.marker) { lo = Math.min(lo, scene.marker.y); hi = Math.max(hi, scene.marker.y); }
    if (!(hi > lo)) { lo = isFinite(lo) ? lo - 1 : 0; hi = lo + 2; }
    const pad = (hi - lo) * 0.05;
    lo -= pad; hi += pad;
    const yFit = [lo, hi];
    if (scene.yView) { lo = scene.yView[0]; hi = scene.yView[1]; }
    const pw = W - M.l - M.r, ph = H - M.t - M.b - RESIDUAL - GAP, bottom = M.t + ph;
    const X = function (x) { return M.l + (x - x0) / (x1 - x0) * pw; };
    const Y = function (y) { return bottom - (y - lo) / (hi - lo) * ph; };

    // Grid and axes
    g.strokeStyle = color('--border'); g.fillStyle = color('--muted'); g.lineWidth = 1;
    const line = function (a, b, c, d) { g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke(); };
    g.textAlign = 'center';
    const sx = niceStep(x1 - x0, Math.max(3, pw / 75));
    for (let x = Math.ceil(x0 / sx - 1e-9) * sx; x <= x1 + 1e-9; x += sx) {
      g.globalAlpha = 0.4; line(X(x), M.t, X(x), bottom + GAP + RESIDUAL); g.globalAlpha = 1;
      g.fillText(String(+x.toPrecision(6)), X(x), H - 26);
    }
    g.textAlign = 'right';
    const sy = niceStep(hi - lo, Math.max(3, ph / 60));
    for (let y = Math.ceil(lo / sy) * sy; y <= hi; y += sy) {
      g.globalAlpha = 0.4; line(M.l, Y(y), M.l + pw, Y(y)); g.globalAlpha = 1;
      g.fillText(tick(Math.abs(y) < sy / 1e6 ? 0 : y), M.l - 6, Y(y));
    }
    g.textAlign = 'center';
    g.fillText(scene.xLabel, M.l + pw / 2, H - 9);
    g.save(); g.translate(9, M.t + ph / 2); g.rotate(-Math.PI / 2); g.fillText(scene.yLabel, 0, 0); g.restore();

    // Everything below stays inside the plot area
    g.save();
    g.beginPath(); g.rect(M.l, M.t, pw, ph); g.clip();
    scene.ranges.forEach(function (r) {
      g.fillStyle = r.color; g.globalAlpha = 0.14;
      g.fillRect(X(r.from), M.t, X(r.to) - X(r.from), ph);
      g.globalAlpha = 1; g.strokeStyle = r.color; g.lineWidth = 1.5;
      line(X(r.from), M.t, X(r.from), bottom); line(X(r.to), M.t, X(r.to), bottom);
      [r.from, r.to].forEach(function (x) { g.fillRect(X(x) - 4, M.t + ph / 2 - 13, 8, 26); });
    });
    g.fillStyle = color('--ink'); g.globalAlpha = 0.55;
    pts.forEach(function (p) { g.beginPath(); g.arc(X(p[0]), Y(p[1]), 2, 0, 7); g.fill(); });
    g.globalAlpha = 1;
    scene.lines.forEach(function (l) {
      g.strokeStyle = l.color || color('--ink'); g.lineWidth = 2; g.setLineDash(l.dash ? [5, 4] : []);
      line(X(l.from), Y(l.at(l.from)), X(l.to), Y(l.at(l.to)));
    });
    g.setLineDash([]);
    if (scene.marker) {
      const m = scene.marker, mx = X(m.x), my = Y(m.y);
      g.strokeStyle = color('--brand'); g.lineWidth = 1.5; g.setLineDash([3, 3]);
      line(mx, my, mx, M.t); g.setLineDash([]);
      g.fillStyle = color('--brand');
      g.beginPath(); g.arc(mx, my, 5, 0, 7); g.fill();
      g.font = '600 14px "IBM Plex Sans",sans-serif';
      const tw = g.measureText(m.text).width, left = mx - tw - 12 > M.l;
      const tx = left ? mx - tw - 10 : mx + 10;
      g.fillStyle = color('--panel-bg'); g.globalAlpha = 0.85; g.fillRect(tx - 4, M.t + 8, tw + 8, 22); g.globalAlpha = 1;
      g.fillStyle = color('--brand'); g.textAlign = 'left'; g.fillText(m.text, tx, M.t + 19);
    }
    g.restore();

    // Clicked position
    const pin = scene.pin;
    let label = null;   // where the value label is drawn, so a click on it can hide it
    if (pin && pin.x >= x0 && pin.x <= x1 && pin.y >= lo && pin.y <= hi) {
      const px = X(pin.x), py = Y(pin.y);
      g.strokeStyle = color('--ink'); g.lineWidth = 1; g.setLineDash([2, 3]);
      line(px, M.t, px, bottom); line(M.l, py, M.l + pw, py); g.setLineDash([]);
      g.beginPath(); g.arc(px, py, 4, 0, 7); g.stroke();
      // As many decimals as one screen pixel can tell apart
      const places = Math.min(6, Math.max(0, Math.ceil(-Math.log10((x1 - x0) / pw))));
      const a = Math.abs(pin.y), small = (hi - lo) / ph;
      const yText = a >= 1e4 || (a > 0 && a < 0.001 && a > small) ? pin.y.toExponential(3).replace('e+', 'e')
        : pin.y.toFixed(Math.min(6, Math.max(0, Math.ceil(-Math.log10(small)))));
      const text = ['x = ' + pin.x.toFixed(places) + pin.xUnit, 'y = ' + yText + pin.yUnit];
      g.font = '12px "IBM Plex Mono",monospace';
      const bw = Math.max(g.measureText(text[0]).width, g.measureText(text[1]).width) + 14, bh = 40;
      const bx = px + 10 + bw > M.l + pw ? px - 10 - bw : px + 10;
      const by = py - 10 - bh < M.t ? py + 10 : py - 10 - bh;
      label = { l: bx, t: by, r: bx + bw, b: by + bh };
      g.fillStyle = color('--ink'); g.fillRect(bx, by, bw, bh);
      g.fillStyle = color('--panel-bg'); g.textAlign = 'left';
      g.fillText(text[0], bx + 7, by + 13); g.fillText(text[1], bx + 7, by + 28);
    }

    // Residual strip
    const rc = bottom + GAP + RESIDUAL / 2;
    g.font = '11px "IBM Plex Mono",monospace';
    g.strokeStyle = color('--muted'); g.lineWidth = 1; line(M.l, rc, M.l + pw, rc);
    g.fillStyle = color('--muted'); g.textAlign = 'right'; g.fillText('residual', M.l - 5, rc);
    let big = 1e-300;
    scene.residuals.forEach(function (r) { big = Math.max(big, Math.abs(r[1])); });
    g.fillStyle = color('--brand');
    scene.residuals.forEach(function (r) {
      if (r[0] >= x0 && r[0] <= x1) g.fillRect(X(r[0]) - 1, rc - r[1] / big * RESIDUAL * 0.45 - 1, 2, 2);
    });
    return { X: X, Y: Y, toX: function (px) { return x0 + (px - M.l) / pw * (x1 - x0); },
      toY: function (py) { return lo + (bottom - py) / ph * (hi - lo); },
      y: [lo, hi], yFit: yFit,   // y axis on show, and the one that fits the visible points
      label: label,
      box: { l: M.l, t: M.t, r: M.l + pw, b: bottom } };
  }

  window.BG = window.BG || {};
  window.BG.plot = { draw: draw };
})();
