/**
 * tl-plot.js  -  Glow-curve plot drawn on an HTML canvas
 * ======================================================
 *
 * WHAT THIS FILE IS
 *   One public function, TL.plot.draw(canvas, scene). It draws:
 *     - the measured points,
 *     - each fitted peak as a coloured, shaded curve,
 *     - the background line, when a background is fitted (dashed),
 *     - the total fit as a black line,
 *     - a residual strip underneath (measured minus fit),
 *     - axes, tick numbers and grid lines.
 *   There is no charting library: everything is plain canvas drawing.
 *
 * WHAT IT DOES NOT DO
 *   It does not know about peaks or fitting. The caller passes in functions
 *   that return an intensity for a temperature, so this file can plot any
 *   data and curves.
 *
 * COLOURS
 *   Text and line colours are read from the page's CSS custom properties
 *   (--muted, --border, --ink, --brand) so the plot follows the theme in
 *   tl-fitter.css. Change them there, not here.
 *
 * HOW TO USE IT
 *   TL.plot.draw(document.getElementById('plot'), {
 *     data:   [[T, I], ...],
 *     peaks:  [{ color: '#d1495b', intensityAt: function (T) { ... } }],
 *     total:  function (T) { ... },     // sum of the peaks (plus the background)
 *     background: function (T) { ... }, // optional: straight-line background
 *     showFit: true,                     // draw total line and residuals
 *   });
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TL = root.TL || {};
    root.TL.plot = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Space around the main plot area in CSS pixels: left, right, top, bottom. */
  const MARGIN = { l: 56, r: 12, t: 10, b: 44 };
  /** Height of the residual strip and the gap between it and the main plot. */
  const RESIDUAL_HEIGHT = 64;
  const RESIDUAL_GAP = 14;
  /** Number of points used to draw smooth curves. */
  const CURVE_POINTS = 400;
  /** Candidate spacing between temperature ticks; the first that gives fewer than 9 ticks wins. */
  const TICK_STEPS = [10, 20, 25, 50, 100];

  /**
   * Format a tick label on the intensity axis: scientific notation for very
   * large or very small values, otherwise 3 significant digits.
   */
  function formatTick(v) {
    return (v >= 1e4 || (v < 0.1 && v > 0)) ? v.toExponential(1) : +v.toPrecision(3);
  }

  /** Read one CSS custom property (colour) from an element's computed style. */
  function colorReader(element) {
    const style = getComputedStyle(element);
    return function (name) { return style.getPropertyValue(name).trim(); };
  }

  /**
   * Work out where everything goes. Returns the pixel sizes plus two
   * conversion functions: X(T) for temperature and Y(v) for intensity.
   */
  function computeLayout(width, height, tMin, tMax, yMax) {
    const plotWidth = width - MARGIN.l - MARGIN.r;
    const plotHeight = height - MARGIN.t - MARGIN.b - RESIDUAL_HEIGHT - RESIDUAL_GAP;
    return {
      plotWidth: plotWidth,
      plotHeight: plotHeight,
      residualCenter: MARGIN.t + plotHeight + RESIDUAL_GAP + RESIDUAL_HEIGHT / 2,
      X: function (T) { return MARGIN.l + (T - tMin) / (tMax - tMin) * plotWidth; },
      Y: function (v) { return MARGIN.t + plotHeight - v / yMax * plotHeight; },
    };
  }

  /** Vertical grid lines with temperature labels, horizontal grid lines with intensity labels, axis titles. */
  function drawGridAndAxes(g, color, L, size, tMin, tMax, yMax) {
    g.strokeStyle = color('--border');
    g.fillStyle = color('--muted');
    g.lineWidth = 1;
    g.textAlign = 'center';

    const step = TICK_STEPS.find(function (s) { return (tMax - tMin) / s < 9; }) || 100;
    for (let T = Math.ceil(tMin / step) * step; T <= tMax; T += step) {
      g.beginPath();
      g.moveTo(L.X(T), MARGIN.t);
      g.lineTo(L.X(T), MARGIN.t + L.plotHeight + RESIDUAL_GAP + RESIDUAL_HEIGHT);
      g.globalAlpha = 0.4; g.stroke(); g.globalAlpha = 1;
      g.fillText(T, L.X(T), size.height - 26);
    }

    g.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const v = yMax * i / 4;
      g.beginPath();
      g.moveTo(MARGIN.l, L.Y(v));
      g.lineTo(MARGIN.l + L.plotWidth, L.Y(v));
      g.globalAlpha = 0.4; g.stroke(); g.globalAlpha = 1;
      g.fillText(formatTick(v), MARGIN.l - 6, L.Y(v));
    }

    g.textAlign = 'center';
    g.fillText('Temperature (K)', MARGIN.l + L.plotWidth / 2, size.height - 9);
    g.save();
    g.translate(11, MARGIN.t + L.plotHeight / 2);
    g.rotate(-Math.PI / 2);
    g.fillText('TL intensity', 0, 0);
    g.restore();
  }

  /** Each peak as a filled area with an outline in the peak's colour. */
  function drawPeakAreas(g, L, peaks, grid, tMin, tMax, base) {
    peaks.forEach(function (peak) {
      // Each peak sits on the background line (the straight line y = 0 without a background).
      g.beginPath();
      g.moveTo(L.X(tMin), L.Y(base(tMin)));
      grid.forEach(function (T) { g.lineTo(L.X(T), L.Y(base(T) + peak.intensityAt(T))); });
      g.lineTo(L.X(tMax), L.Y(base(tMax)));
      g.closePath();
      g.fillStyle = peak.color;
      g.globalAlpha = 0.22; g.fill(); g.globalAlpha = 1;
      g.strokeStyle = peak.color;
      g.lineWidth = 1.5;
      g.stroke();
    });
  }

  /** The background as a dashed line. */
  function drawBackground(g, L, color, tMin, tMax, base) {
    g.beginPath();
    g.moveTo(L.X(tMin), L.Y(base(tMin)));
    g.lineTo(L.X(tMax), L.Y(base(tMax)));
    g.strokeStyle = color('--muted');
    g.lineWidth = 1.5;
    g.setLineDash([5, 4]);
    g.stroke();
    g.setLineDash([]);
  }

  /** The measured points as small semi-transparent dots. */
  function drawMeasuredPoints(g, L, color, data) {
    g.fillStyle = color('--ink');
    g.globalAlpha = 0.55;
    data.forEach(function (d) {
      g.beginPath();
      g.arc(L.X(d[0]), L.Y(d[1]), 2, 0, 7);
      g.fill();
    });
    g.globalAlpha = 1;
  }

  /** The total fit as one thick line. */
  function drawTotalFit(g, L, color, grid, totalValues) {
    g.beginPath();
    grid.forEach(function (T, i) {
      if (i) g.lineTo(L.X(T), L.Y(totalValues[i])); else g.moveTo(L.X(T), L.Y(totalValues[i]));
    });
    g.strokeStyle = color('--ink');
    g.lineWidth = 2;
    g.stroke();
  }

  /** Residual strip: a zero line with one dot per data point (measured minus fit). */
  function drawResiduals(g, L, color, data, residuals) {
    const scale = Math.max.apply(null, [1e-9].concat(residuals.map(Math.abs))) * 1.1;
    g.strokeStyle = color('--muted');
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(MARGIN.l, L.residualCenter);
    g.lineTo(MARGIN.l + L.plotWidth, L.residualCenter);
    g.stroke();
    g.fillStyle = color('--brand');
    data.forEach(function (d, i) {
      g.fillRect(L.X(d[0]) - 1, L.residualCenter - residuals[i] / scale * RESIDUAL_HEIGHT / 2 - 1, 2, 2);
    });
  }

  /**
   * Draw the whole plot. Call again whenever the data, the peaks or the
   * window size change; it clears and redraws everything.
   *
   * @param {HTMLCanvasElement} canvas Target canvas (its CSS size is used)
   * @param {Object} scene
   * @param {number[][]} scene.data Measured rows [T, I]
   * @param {{color:string, intensityAt:function(number):number}[]} scene.peaks
   *        One entry per peak to draw
   * @param {function(number):number} scene.total Total model intensity at T
   * @param {function(number):number} [scene.background] Background intensity at T
   * @param {boolean} scene.showFit Draw the total line and residual dots
   *        (false when there are no peaks yet)
   */
  function draw(canvas, scene) {
    // Match the canvas bitmap to its CSS size times the screen's pixel ratio, so lines stay sharp.
    const ratio = window.devicePixelRatio || 1;
    const size = { width: canvas.clientWidth, height: canvas.clientHeight };
    canvas.width = size.width * ratio;
    canvas.height = size.height * ratio;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    const color = colorReader(canvas);
    g.font = '11px "IBM Plex Mono",monospace';
    g.textBaseline = 'middle';

    const data = scene.data;
    if (!data.length) {
      g.fillStyle = color('--muted');
      g.font = '14px "IBM Plex Sans",sans-serif';
      g.fillText('Paste data or load the sample to begin.', 20, 30);
      return;
    }

    const tMin = data[0][0];
    const tMax = data[data.length - 1][0];
    const grid = [];
    for (let i = 0; i <= CURVE_POINTS; i++) grid.push(tMin + (tMax - tMin) * i / CURVE_POINTS);
    const totalValues = grid.map(scene.total);
    const base = scene.background || function () { return 0; };
    const yMax = Math.max.apply(null, data.map(function (d) { return d[1]; }).concat(totalValues)) * 1.06;
    const L = computeLayout(size.width, size.height, tMin, tMax, yMax);
    const residuals = data.map(function (d) { return d[1] - scene.total(d[0]); });

    drawGridAndAxes(g, color, L, size, tMin, tMax, yMax);
    drawPeakAreas(g, L, scene.peaks, grid, tMin, tMax, base);
    if (scene.background && scene.showFit) drawBackground(g, L, color, tMin, tMax, base);
    drawMeasuredPoints(g, L, color, data);
    if (scene.showFit) drawTotalFit(g, L, color, grid, totalValues);
    // The residual axis is always drawn; the dots only when there is a fit.
    drawResiduals(g, L, color, scene.showFit ? data : [], residuals);
    g.fillStyle = color('--muted');
    g.textAlign = 'right';
    g.fillText('residual', MARGIN.l - 6, L.residualCenter);
  }

  return { draw: draw };
});
