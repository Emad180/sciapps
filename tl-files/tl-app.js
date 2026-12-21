/**
 * tl-app.js  -  The page: buttons, peak cards, results table
 * ==========================================================
 *
 * WHAT THIS FILE IS
 *   The "glue" between the web page (TLGlowFitting.html) and the three
 *   calculation files. It holds the app's state, reacts to clicks and
 *   typing, and redraws the screen. It contains NO physics and NO fitting
 *   maths - those live in tl-models.js and tl-fit.js, which is what makes
 *   them easy to validate separately.
 *
 * LOAD ORDER (see the <script> tags in the HTML)
 *   tl-models.js, tl-fit.js, tl-plot.js, then this file.
 *
 * DATA FLOW
 *   user input -> state (data, peaks, fitStats) -> render functions -> screen
 *
 *   1. Data arrives (paste, upload, sample)        -> loadRows()
 *   2. Peaks are added or detected                 -> addPeak(), detectAndAddPeaks()
 *   3. The user edits a peak                       -> onPeakListChange / Input / Click
 *   4. "Fit peaks"                                 -> runFit()  (calls TL.fit.fitPeaks)
 *   5. Anything that changes the curve             -> redraw()  (calls TL.plot.draw)
 *   6. After a fit, or a units change              -> renderResults()
 *
 * SECTIONS IN THIS FILE
 *   A. Settings            B. State and small helpers   C. Peak cards
 *   D. Fitting             E. Results table             F. CSV and plot
 *   G. Data loading        H. Wiring up the page
 */
(function () {
  'use strict';

  const models = TL.models;
  const fit = TL.fit;
  const plot = TL.plot;

  /* ================================================================== *
   * A. Settings  -  the things you are most likely to want to change
   * ================================================================== */

  /**
   * Addresses for the three buttons in the top bar. Fill in a URL to override
   * the link written in the HTML; leave '' to keep the HTML's own link.
   * A button with no link shows a message instead of doing nothing.
   */
  const LINKS = { youtube: '', analysis: '', software: '' };

  /** One colour per peak (repeats after six peaks). */
  const PEAK_COLORS = ['#d1495b', '#2e86ab', '#e09f3e', '#6a994e', '#8e5ea2', '#c4572a'];

  /**
   * What the peak cards show for each parameter: label, and step used by the
   * number boxes. (Im and Tm in steps of 1, E of 0.01, and so on.)
   */
  const PARAMETERS = {
    Im: { label: 'Im',     step: 1 },
    Tm: { label: 'Tm (K)', step: 1 },
    E:  { label: 'E (eV)', step: 0.01 },
    b:  { label: 'b',      step: 0.05 },
    a:  { label: 'α',      step: 0.01 },
    R:  { label: 'R',      step: 0.01 },
  };

  /* ================================================================== *
   * B. State and small helpers
   * ================================================================== */

  /**
   * Everything the app remembers.
   *   data      glow-curve rows [[T in K, intensity], ...]
   *   peaks     list of models.Peak objects
   *   background  straight-line background (fitted when enabled)
   *   fitStats  result of the last fit (null until a fit has run, or after a reset);
   *             fitStats.uncertainties holds the 1-sigma parameter uncertainties
   */
  const state = { data: [], peaks: [], background: models.createBackground(), fitStats: null };

  /** Shorthand for document.getElementById. */
  function $(id) { return document.getElementById(id); }

  /** Show a message under the Fit button; isError turns it red. */
  function setStatus(text, isError) {
    const box = $('status');
    box.textContent = text;
    box.className = isError ? 'err' : '';
  }

  /** The peaks whose "Include" box is ticked. */
  function enabledPeaks() {
    return state.peaks.filter(function (p) { return p.enabled; });
  }

  /** Total model intensity (all enabled peaks plus the background) at temperature T. */
  function totalIntensity(T) {
    return models.sumPeaks(enabledPeaks(), T, state.background);
  }

  /** Colour of a peak, from its position in the list. */
  function colorOf(peak) {
    return PEAK_COLORS[state.peaks.indexOf(peak) % PEAK_COLORS.length];
  }

  /** Highest intensity and temperature range of the loaded data. */
  function dataRange() {
    return {
      yMax: Math.max.apply(null, state.data.map(function (d) { return d[1]; })),
      tMin: state.data[0][0],
      tMax: state.data[state.data.length - 1][0],
    };
  }

  /* ================================================================== *
   * C. Peak cards  -  one card per peak, with value, slider and bounds
   * ================================================================== */

  /** Add a peak of the given order and show it. */
  function addPeak(order, guess) {
    state.peaks.push(models.createPeak(order, guess, dataRange()));
  }

  /**
   * HTML for one parameter row of a peak card:
   * label, number box, "vary in fit" tick box, min-max boxes, slider.
   * data-peak / data-param / data-role are how the event handlers below
   * find out which box was touched.
   */
  function parameterRowHtml(peak, index, name) {
    const spec = PARAMETERS[name];
    const bounds = peak.bounds[name];
    // 'b' only applies to general order; its row stays visible but locked otherwise.
    const locked = name === 'b' && peak.order !== models.ORDERS.GENERAL;
    const id = 'data-peak="' + index + '" data-param="' + name + '"';
    return '<div class="param-row">' +
      '<label>' + spec.label + '</label>' +
      '<span><input type="number" ' + id + ' data-role="value" value="' + +peak[name].toPrecision(5) +
        '" step="' + spec.step + '"' + (locked ? ' disabled' : '') + '> ' +
      '<input type="checkbox" ' + id + ' data-role="vary"' + (peak.vary[name] ? ' checked' : '') +
        (locked ? ' disabled' : '') + ' title="Vary in fit"></span>' +
      '<input type="range" ' + id + ' data-role="slider" min="' + bounds[0] + '" max="' + bounds[1] +
        '" step="' + (bounds[1] - bounds[0]) / 2000 + '" value="' + peak[name] + '" aria-label="' +
        spec.label + ' slider"' + (locked || !peak.vary[name] ? ' disabled' : '') + '>' +
      '<span class="bounds">' +
        '<input type="number" ' + id + ' data-role="bound-min" value="' + +bounds[0].toPrecision(5) +
          '" step="' + spec.step + '" aria-label="' + spec.label + ' lower bound" title="min">' +
        '<span>–</span>' +
        '<input type="number" ' + id + ' data-role="bound-max" value="' + +bounds[1].toPrecision(5) +
          '" step="' + spec.step + '" aria-label="' + spec.label + ' upper bound" title="max">' +
      '</span></div>';
  }

  /** HTML for one whole peak card. */
  function peakCardHtml(peak, index) {
    const orderOptions = ['1', '2', 'g', 'm', 'o', 'k', 'w', 't'].map(function (o) {
      // The plain orders read "First order"; the TLDecPy forms already say what they are.
      const name = '12gmo'.indexOf(o) >= 0 ? models.ORDER_NAMES[o] + ' order' : models.ORDER_NAMES[o];
      return '<option value="' + o + '"' + (peak.order === o ? ' selected' : '') + '>' + name + '</option>';
    }).join('');
    // Mixed order shows alpha (a), the OTOR forms show R, every other order shows b.
    const fourth = peak.order === models.ORDERS.MIXED ? 'a'
      : (peak.order === models.ORDERS.OTOR || peak.order === models.ORDERS.OTOR_TLDEC) ? 'R' : 'b';
    return '<div class="peak-card" style="border-left-color:' + PEAK_COLORS[index % PEAK_COLORS.length] + '">' +
      '<div class="row">' +
        '<input type="checkbox" data-peak="' + index + '" data-role="enabled"' + (peak.enabled ? ' checked' : '') + ' title="Include">' +
        '<b>P' + (index + 1) + '</b>' +
        '<select data-peak="' + index + '" data-role="order">' + orderOptions + '</select>' +
        '<button data-peak="' + index + '" data-role="remove">Remove</button>' +
      '</div>' +
      '<div class="param-grid">' +
        parameterRowHtml(peak, index, 'Im') + parameterRowHtml(peak, index, 'Tm') +
        parameterRowHtml(peak, index, 'E') + parameterRowHtml(peak, index, fourth) +
      '</div></div>';
  }

  /** Rebuild all peak cards from state.peaks. */
  function renderPeakList() {
    $('peak-list').innerHTML = state.peaks.map(peakCardHtml).join('') ||
      '<div class="hint">No peaks yet. Add one or detect them from the data.</div>';
  }

  /**
   * Change the min or max bound of a parameter.
   * The new bound is cut back to the hard limits of the equations, must stay
   * below/above its partner, and the current value is pulled inside it.
   */
  function updateBound(peak, name, which, value) {
    const bounds = peak.bounds[name].slice();
    bounds[which] = value;
    const limited = models.applyHardLimits(name, bounds, peak.order);
    if (!(limited[0] < limited[1])) {
      setStatus('Lower bound must be below upper bound.', true);
      renderPeakList();
      return;
    }
    peak.bounds[name] = limited;
    peak[name] = Math.min(limited[1], Math.max(limited[0], peak[name]));
    renderPeakList();
    redraw();
  }

  /**
   * Switch a peak to another order. The TLDecPy OTOR form only allows R up to
   * 0.95, so R and its bounds are moved into that range (and back out again
   * when switching away from it).
   */
  function changeOrder(peak, order) {
    const was = peak.order;
    peak.order = order;
    if (order === models.ORDERS.OTOR_TLDEC) {
      peak.bounds.R = [1e-6, 0.9];
      peak.R = Math.min(Math.max(peak.R, 1e-6), 0.9);
    } else if (was === models.ORDERS.OTOR_TLDEC) {
      peak.bounds.R = [0.001, 10];
      peak.R = Math.min(Math.max(peak.R, 0.001), 10);
    }
  }

  /** A box in a peak card was edited and the edit is finished ("change" event). */
  function onPeakListChange(event) {
    const el = event.target;
    const peak = state.peaks[+el.dataset.peak];
    if (!peak) return;
    const name = el.dataset.param;

    switch (el.dataset.role) {
      case 'bound-min': updateBound(peak, name, 0, +el.value); return;
      case 'bound-max': updateBound(peak, name, 1, +el.value); return;
      case 'value': {
        peak[name] = +el.value;
        // keep the slider in step with the typed value
        const slider = $('peak-list').querySelector(
          'input[data-peak="' + el.dataset.peak + '"][data-param="' + name + '"][data-role="slider"]');
        if (slider) slider.value = el.value;
        break;
      }
      case 'vary':    peak.vary[name] = el.checked; renderPeakList(); break;
      case 'enabled': peak.enabled = el.checked; break;
      case 'order':   changeOrder(peak, el.value); renderPeakList(); break;
      default: break; // sliders also fire "change" when released; their "input" events did the work
    }
    redraw();
  }

  /** A slider is being dragged ("input" event): update live and drop old results. */
  function onPeakListInput(event) {
    const el = event.target;
    if (el.dataset.role !== 'slider') return;
    const peak = state.peaks[+el.dataset.peak];
    const name = el.dataset.param;
    peak[name] = +el.value;
    $('peak-list').querySelector(
      'input[data-peak="' + el.dataset.peak + '"][data-param="' + name + '"][data-role="value"]'
    ).value = +(+el.value).toPrecision(5);
    state.fitStats = null;   // the results table no longer matches the curve
    renderResults();
    redraw();
  }

  /** Click on a peak card: only the Remove button does anything. */
  function onPeakListClick(event) {
    if (event.target.dataset.role !== 'remove') return;
    state.peaks.splice(+event.target.dataset.peak, 1);
    renderPeakList();
    redraw();
  }

  /** Replace all peaks by automatically detected first-order starting peaks. */
  function detectAndAddPeaks() {
    if (!state.data.length) return;
    state.peaks = [];
    fit.detectPeaks(state.data).forEach(function (guess) { addPeak('1', guess); });
    if (!state.peaks.length) {
      setStatus('No clear peaks found. Add peaks by hand.', true);
    } else {
      setStatus('Detected ' + state.peaks.length + ' peak(s). Adjust if needed, then fit.');
    }
    state.fitStats = null;
    renderPeakList();
    renderResults();
    redraw();
  }

  /* ================================================================== *
   * D. Fitting
   * ================================================================== */

  /**
   * Fit run state: null when idle, otherwise { worker, stop } while a fit is
   * running: worker is the background worker (null when the fit runs in time
   * slices on the page) and stop is set by "Stop" for that second case.
   */
  let activeRun = null;

  /** Buttons that must not be used while a fit is running. */
  const LOCKED_WHILE_FITTING = ['btn-fit', 'btn-add-peak', 'btn-detect', 'btn-clear', 'btn-load', 'btn-sample', 'fit-method',
    'bg-enabled', 'fit-weights', 'fit-loss', 'fit-loss-scale', 'fom-basis'];

  /** Show or hide the progress bar and Stop button, and lock the other controls. */
  function setFitting(on) {
    $('fit-progress').hidden = !on;
    $('btn-stop').hidden = !on;
    LOCKED_WHILE_FITTING.forEach(function (id) { $(id).disabled = on; });
    syncBackgroundControls(on);
    if (on) { $('fit-progress-bar').style.width = '0'; $('fit-progress-text').textContent = 'Starting…'; }
  }

  /**
   * Update the bar from a progress message {phase, step, steps, fom}.
   * In a global fit the search takes the first 80 % of the bar and the
   * local refinement the last 20 %; a local-only fit uses the whole bar.
   */
  function showProgress(info, method) {
    let fraction, label;
    if (info.phase === 'global') {
      fraction = 0.8 * info.step / info.steps;
      label = 'Global search: generation ' + info.step + ' of up to ' + info.steps;
    } else {
      const part = Math.min(1, info.step / info.steps);
      fraction = method === 'global' ? 0.8 + 0.2 * part : part;
      label = (method === 'global' ? 'Refining (local): ' : 'Fitting: ') + 'iteration ' + info.step;
    }
    $('fit-progress-bar').style.width = (100 * Math.min(1, fraction)).toFixed(1) + '%';
    $('fit-progress-text').textContent = label + ' · best FOM ' + info.fom.toFixed(2) + ' %';
  }

  /** Copy the parameter values of fitted peak copies back into state.peaks. */
  function applyPeakValues(copies) {
    copies.forEach(function (c, i) {
      const peak = state.peaks[i];
      if (!peak) return;
      ['Im', 'Tm', 'E', 'b', 'a', 'R'].forEach(function (name) { peak[name] = c[name]; });
    });
  }

  /** Copy the fitted background values of a worker's copy back into state.background. */
  function applyBackground(copy) {
    if (!copy) return;
    ['offset', 'slope', 'Tref', 'ready'].forEach(function (name) { state.background[name] = copy[name]; });
    showBackgroundValues();
  }

  /** Put the background offset and slope into their boxes. */
  function showBackgroundValues() {
    $('bg-offset').value = +state.background.offset.toPrecision(5);
    $('bg-slope').value = +state.background.slope.toPrecision(5);
  }

  /** The background boxes can be edited only when the background is on and no fit is running. */
  function syncBackgroundControls(fitting) {
    $('bg-offset').disabled = fitting || !state.background.enabled;
    $('bg-slope').disabled = fitting || !state.background.enabled;
  }

  /** Weights, loss and FOM settings from the "Fit options" box. */
  function fitSettings() {
    const scale = parseFloat($('fit-loss-scale').value);
    return {
      weights: $('fit-weights').value,
      loss: $('fit-loss').value,
      lossScale: scale > 0 ? scale : undefined,
      fomBasis: $('fom-basis').value,
    };
  }

  /** Everything fit.fitPeaks needs, read from the page. */
  function fitRequest(method) {
    const request = {
      data: state.data, peaks: state.peaks, background: state.background,
      range: [+$('fit-from').value, +$('fit-to').value], method: method,
    };
    const settings = fitSettings();
    Object.keys(settings).forEach(function (key) { request[key] = settings[key]; });
    return request;
  }

  /** Show the outcome of a finished (or stopped) fit. */
  function finishFit(result, method) {
    setFitting(false);
    activeRun = null;
    if (!result.ok) { setStatus(result.error, true); redraw(); return; }

    state.fitStats = result.stats;
    state.fitStats.uncertainties = result.uncertainties || null;
    const st = result.stats;
    let text;
    if (st.stopped) {
      text = 'Stopped. The best fit so far was kept (FOM ' + st.fom.toFixed(2) + ' %).';
    } else if (method === 'global') {
      text = 'Global search: ' + st.generations + ' generations, then ' + st.iterations + ' refinement iterations.';
    } else {
      text = 'Fit finished in ' + st.iterations + ' iterations.';
    }
    if (result.atBound.length) {
      text += ' At a bound: ' + result.atBound.join(', ') + '. Widen the bounds or check the start.';
    }
    setStatus(text);
    showBackgroundValues();
    renderPeakList();   // show the fitted parameter values
    renderResults();
    redraw();
  }

  /**
   * Run the fit on the page itself, in short time slices (fit.fitPeaksAsync),
   * so the progress bar still moves and Stop still works. Used when the
   * browser cannot start a background worker, for example for a page opened
   * straight from disk or inside an editor preview. A little slower than the
   * worker, but the page stays usable.
   */
  function runFitInPage(request, method) {
    setStatus('No background worker here (page opened from disk?). Fitting on the page itself: it works, but is a little slower. Serve the folder over http to use the worker.');
    const run = activeRun;
    let lastDraw = 0;
    request.onProgress = function (info) {
      showProgress(info, method);
      const now = Date.now();
      if (now - lastDraw > 100) { lastDraw = now; redraw(); }   // live curve, at most 10 times a second
      return !run.stop;
    };
    fit.fitPeaksAsync(request).then(function (result) {
      finishFit(result, method);
    }, function (error) {
      setFitting(false);
      activeRun = null;
      setStatus('Fit failed: ' + (error && error.message || error), true);
    });
  }

  /**
   * "Fit peaks": runs the fit in a background worker so the progress bar can
   * move and the Stop button works. Falls back to time slices on the page
   * itself when workers are unavailable (for example some browsers block
   * them for files opened straight from disk).
   */
  function runFit() {
    if (activeRun) return;
    const method = $('fit-method').value;
    const request = fitRequest(method);

    // Cheap check first, so mistakes (no data, nothing to vary) are reported at once.
    // It also sets the background's start values from the data the first time.
    const check = fit.evaluateFit(request);
    if (!check.ok) { setStatus(check.error, true); return; }
    showBackgroundValues();

    setStatus('');
    setFitting(true);
    activeRun = { worker: null, stop: false };

    let worker = null;
    try {
      if (typeof Worker === 'undefined') throw new Error('no worker');
      worker = new Worker('tl-worker.js');
    } catch (e) {
      worker = null;
    }
    if (!worker) { runFitInPage(request, method); return; }

    activeRun.worker = worker;
    let heardFromWorker = false;
    worker.onmessage = function (event) {
      heardFromWorker = true;
      const msg = event.data;
      if (msg.type === 'progress') {
        applyPeakValues(msg.peaks);
        applyBackground(msg.background);
        showProgress(msg, method);
        redraw();
      } else if (msg.type === 'done') {
        worker.terminate();
        applyPeakValues(msg.peaks);
        applyBackground(msg.background);
        finishFit(msg.result, method);
      } else if (msg.type === 'error') {
        worker.terminate();
        setFitting(false); activeRun = null;
        setStatus('Fit failed: ' + msg.message, true);
      }
    };
    worker.onerror = function () {
      worker.terminate();
      if (!heardFromWorker) { activeRun.worker = null; runFitInPage(request, method); }   // worker could not start: use time slices
      else { setFitting(false); activeRun = null; setStatus('The background fit stopped unexpectedly.', true); }
    };
    worker.postMessage({
      data: state.data, peaks: state.peaks, range: request.range, method: method,
      background: state.background, weights: request.weights, loss: request.loss,
      lossScale: request.lossScale, fomBasis: request.fomBasis,
    });
  }

  /** "Stop": end the fit and keep the best values received so far. */
  function stopFit() {
    if (!activeRun) return;
    if (!activeRun.worker) { activeRun.stop = true; return; }   // time-sliced fit: it stops at its next report
    activeRun.worker.terminate();
    const result = fit.evaluateFit(fitRequest($('fit-method').value));
    finishFit(result, $('fit-method').value);
  }

  /* ================================================================== *
   * E. Results table
   * ================================================================== */

  /** Scientific notation with 2 digits, or a dash for undefined values. */
  function expOrDash(x) {
    return isFinite(x) ? x.toExponential(2) : '—';
  }

  /** Build the results table for the last fit, or a hint when there is none. */
  function renderResults() {
    const box = $('results');
    const peaks = enabledPeaks();
    if (!state.fitStats || !peaks.length) {
      box.innerHTML = '<span class="hint">Run a fit to see peak parameters.</span>';
      return;
    }

    const beta = +$('heating-rate').value || 1;
    const calibration = +$('calibration').value > 0 ? +$('calibration').value : 1;
    const relative = calibration === 1;
    const perSecond = $('intensity-basis').value === 's';
    const lo = state.fitStats.lo;
    const hi = state.fitStats.hi;

    const rows = peaks.map(function (peak) {
      const area = fit.integratePeak(peak, lo, hi);
      const q = fit.derivedQuantities(peak, area, { beta: beta, calibration: calibration, perSecond: perSecond });
      const mixed = peak.order === models.ORDERS.MIXED;
      const otor = peak.order === models.ORDERS.OTOR || peak.order === models.ORDERS.OTOR_TLDEC;
      const number = state.peaks.indexOf(peak) + 1;
      return '<tr>' +
        '<td style="color:' + colorOf(peak) + '">P' + number + ' ' + models.ORDER_NAMES[peak.order] + '</td>' +
        '<td>' + peak.Tm.toFixed(1) + '</td>' +
        '<td>' + (peak.Tm - 273.15).toFixed(1) + '</td>' +
        '<td>' + peak.Im.toPrecision(4) + '</td>' +
        '<td>' + peak.E.toFixed(3) + '</td>' +
        '<td>' + (mixed ? 'α=' + peak.a.toFixed(3) : otor ? 'R=' + peak.R.toFixed(3) : q.order.toFixed(3)) + '</td>' +
        '<td>' + (mixed ? '—' : q.sPrime.toExponential(2)) + '</td>' +
        '<td>' + area.toExponential(3) + '</td>' +
        '<td>' + expOrDash(q.n0) + '</td>' +
        '<td>' + expOrDash(q.sDoublePrime) + '</td></tr>';
    }).join('');

    const tag = relative ? ' (rel.)' : '';
    const st = state.fitStats;
    const lossText = st.loss === 'linear' ? 'linear loss' : st.loss + ' loss (δ = ' + (+st.lossScale.toPrecision(3)) + ')';
    const settingsText = (st.background ? 'linear background · ' : 'no background · ') +
      (st.weights === 'poisson' ? 'Poisson weights' : 'no weights') + ' · ' + lossText;
    box.innerHTML =
      '<table><tr><th>Peak</th><th>Tm (K)</th><th>Tm (°C)</th><th>Im</th><th>E (eV)</th><th>b / α / R</th>' +
      '<th>s′ (1/s)</th><th>Area</th><th>n₀' + tag + '</th><th>s″' + tag + '</th></tr>' + rows + '</table>' +
      uncertaintyTableHtml(st) +
      '<p class="hint">FOM = ' + st.fom.toFixed(2) + '% (divided by the ' + (st.fomBasis === 'observed' ? 'measured data' : 'fitted curve') +
      ') · R² = ' + st.r2.toFixed(5) + ' · AIC = ' + st.aic.toFixed(1) + ' · BIC = ' + st.bic.toFixed(1) +
      ' · fit range ' + lo.toFixed(0) + '–' + hi.toFixed(0) + ' K · ' + settingsText + '. ' +
      's′ comes from Chen\'s peak-maximum relation at the heating rate entered (equal to s for first order). ' +
      'For mixed order s′ and s″ are not defined (α is reported); for OTOR s′ is the model\'s own s with full traps (R is reported) and s″ is not defined. For mixed order the fitted Im is a scale factor close to, not exactly, the peak height (the paper\'s l = 2/(2−α) shortcut). ' +
      'Area is the fitted peak (without the background) integrated over a wider temperature window, so a peak cut off by the data edge is extrapolated. ' +
      'n₀ = calibration × area' + (perSecond ? ' / β' : '') + '; s″ = s′ / n₀^(b−1). ' +
      (relative
        ? 'Calibration is 1, so n₀ and s″ are relative: for b ≠ 1, s″ depends on your intensity scale and is not comparable between samples.'
        : 'Units: n₀ in cm⁻³, s″ in cm^(3(b−1))·s⁻¹.') +
      '</p>';
  }

  /** Number with 2 significant digits for an uncertainty, or a dash when it could not be computed. */
  function sigmaText(u) {
    if (!u || !isFinite(u.sigma)) return '—';
    return '±' + u.sigma.toPrecision(2) + (u.atBound ? '*' : '');
  }

  /**
   * Table of the 1-sigma parameter uncertainties of the last fit (covariance
   * from the Jacobian at the solution). A dash means the parameter was held
   * fixed or its uncertainty could not be computed; * marks a parameter that
   * ended on a bound, whose uncertainty is not meaningful.
   */
  function uncertaintyTableHtml(st) {
    if (!st.uncertainties || !st.uncertainties.length) return '';
    const find = function (peakIndex, name) {
      return st.uncertainties.filter(function (u) { return u.peak === peakIndex && u.name === name; })[0];
    };
    const rows = enabledPeaks().map(function (peak) {
      const index = state.peaks.indexOf(peak);
      const fourth = peak.order === models.ORDERS.MIXED ? 'a'
        : (peak.order === models.ORDERS.OTOR || peak.order === models.ORDERS.OTOR_TLDEC) ? 'R'
        : peak.order === models.ORDERS.GENERAL ? 'b' : null;
      return '<tr><td style="color:' + colorOf(peak) + '">P' + (index + 1) + '</td>' +
        '<td>' + sigmaText(find(index, 'Tm')) + '</td><td>' + sigmaText(find(index, 'Im')) + '</td>' +
        '<td>' + sigmaText(find(index, 'E')) + '</td><td>' + (fourth ? sigmaText(find(index, fourth)) : '') + '</td></tr>';
    });
    const bgRow = state.fitStats.background
      ? '<tr><td>Background</td><td colspan="2">offset ' + (+state.background.offset.toPrecision(4)) + ' ' +
        sigmaText(find(-1, 'offset')) + '</td><td colspan="2">slope ' + (+state.background.slope.toPrecision(3)) + ' ' +
        sigmaText(find(-1, 'slope')) + '</td></tr>'
      : '';
    return '<table class="unc-table"><tr><th>Uncertainty (1σ)</th><th>Tm (K)</th><th>Im</th><th>E (eV)</th><th>b / α / R</th></tr>' +
      rows.join('') + bgRow + '</table>';
  }

  /* ================================================================== *
   * F. CSV export and plot
   * ================================================================== */

  /** "Show CSV": put the data, fit, residuals and peaks as text in the box, selected for copying. */
  function showCsv() {
    if (!state.data.length) return;
    const box = $('csv-output');
    box.value = fit.glowCurveToCsv(state.data, state.peaks, state.background);
    box.style.display = 'block';
    box.select();
  }

  /** Redraw the plot from the current state. */
  function redraw() {
    const peaks = enabledPeaks();
    plot.draw($('plot'), {
      data: state.data,
      peaks: peaks.map(function (p) {
        return { color: colorOf(p), intensityAt: function (T) { return models.peakIntensity(p, T); } };
      }),
      total: totalIntensity,
      background: state.background.enabled ? function (T) { return models.backgroundAt(state.background, T); } : null,
      showFit: peaks.length > 0,
    });
  }

  /* ================================================================== *
   * G. Loading data
   * ================================================================== */

  /**
   * Make a set of rows the current data. Needs at least 5 rows. Clears the
   * peaks and results, and sets the fit range to the whole data range.
   */
  function loadRows(rows) {
    if (rows.length < 5) {
      setStatus('Need at least 5 rows with two numeric columns.', true);
      return;
    }
    state.data = rows;
    state.peaks = [];
    state.fitStats = null;
    $('fit-from').value = Math.round(rows[0][0]);
    $('fit-to').value = Math.round(rows[rows.length - 1][0]);
    state.background.ready = false;      // start values come from the new data
    prepareBackground();
    setStatus('Loaded ' + rows.length + ' points.');
    renderPeakList();
    renderResults();
    redraw();
  }

  /** Read the pasted text using the chosen temperature unit. */
  function loadPastedText() {
    loadRows(fit.parseGlowCurve($('data-text').value, $('temperature-unit').value));
  }

  /** Read a chosen file into the text box, then load it. */
  function loadFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      $('data-text').value = reader.result;
      loadRows(fit.parseGlowCurve(reader.result, $('temperature-unit').value));
    };
    reader.readAsText(file);
  }

  /** "Sample data": load the built-in demo curve and detect its peaks. */
  function loadSample() {
    const rows = fit.makeSampleCurve();
    $('temperature-unit').value = 'K';
    $('data-text').value = rows.map(function (r) { return r[0].toFixed(1) + ', ' + r[1].toFixed(2); }).join('\n');
    loadRows(rows);
    detectAndAddPeaks();
  }

  /* ================================================================== *
   * H. Wiring up the page
   * ================================================================== */

  /**
   * Give the top-bar buttons their addresses. A button gets its link from
   * LINKS (above) or, if that is empty, from the href in the HTML. With
   * neither, a click shows a "not set yet" message.
   */
  function setupNavLinks() {
    document.querySelectorAll('nav a').forEach(function (a) {
      const written = a.getAttribute('href');
      const url = LINKS[a.dataset.link] || (written && written !== '#' ? written : '');
      if (url) {
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener';
      } else {
        a.addEventListener('click', function (e) {
          e.preventDefault();
          setStatus('The "' + a.textContent + '" link has not been set yet.', true);
        });
      }
    });
  }

  /** Set the background's start values from the data (when it is on) and show them. */
  function prepareBackground() {
    if (state.background.enabled && state.data.length) {
      fit.initBackground(state.background, state.data, [+$('fit-from').value, +$('fit-to').value]);
      showBackgroundValues();
    }
  }

  /** The background box was ticked or a value in it was typed. */
  function onBackgroundChange(event) {
    if (event.target.id === 'bg-enabled') {
      if (event.target.checked && !state.data.length) {
        event.target.checked = false;
        setStatus('Load data first.', true);
        return;
      }
      state.background.enabled = event.target.checked;
      prepareBackground();
      syncBackgroundControls(false);
    } else {
      state.background[event.target.id === 'bg-offset' ? 'offset' : 'slope'] = +event.target.value;
      state.background.ready = true;
    }
    state.fitStats = null;     // the results no longer match the curve
    renderResults();
    redraw();
  }

  /** Connect every button and box to its function. */
  function bindEvents() {
    $('btn-load').onclick = loadPastedText;
    $('data-file').onchange = loadFile;
    $('btn-sample').onclick = loadSample;

    $('btn-add-peak').onclick = function () {
      if (!state.data.length) { setStatus('Load data first.', true); return; }
      addPeak($('new-peak-order').value);
      renderPeakList();
      redraw();
    };
    $('btn-detect').onclick = detectAndAddPeaks;
    $('btn-clear').onclick = function () {
      state.peaks = [];
      state.fitStats = null;
      renderPeakList();
      renderResults();
      redraw();
    };

    $('peak-list').addEventListener('change', onPeakListChange);
    $('peak-list').addEventListener('input', onPeakListInput);
    $('peak-list').addEventListener('click', onPeakListClick);

    ['bg-enabled', 'bg-offset', 'bg-slope'].forEach(function (id) { $(id).addEventListener('change', onBackgroundChange); });
    $('btn-fit').onclick = runFit;
    $('btn-stop').onclick = stopFit;
    $('btn-csv').onclick = showCsv;

    // Changing these only changes how the results are calculated, so refresh the table.
    ['heating-rate', 'intensity-basis', 'calibration'].forEach(function (id) {
      $(id).addEventListener('input', function () { if (state.fitStats) renderResults(); });
    });

    window.addEventListener('resize', redraw);
  }

  bindEvents();
  setupNavLinks();
  renderPeakList();
  redraw();
})();
