/**
 * tl-fit.js  -  Data handling, curve fitting and derived quantities
 * ==================================================================
 *
 * WHAT THIS FILE IS
 *   Everything numerical that is not a peak equation:
 *     1. parseGlowCurve      read pasted / uploaded text into [T, I] rows
 *     2. solveLinearSystem   small linear-equation solver (used by the fit)
 *     3. levenbergMarquardt  local least-squares optimiser (fast, needs a start)
 *     3b. differentialEvolution  global optimiser (searches inside the bounds)
 *     4. fitPeaks            fits TL peaks to data: method 'local' or 'global'
 *                            (global = differential evolution, then LM polish)
 *     5. detectPeaks         first guesses for peak positions and energies
 *     6. integratePeak       area under one fitted peak
 *     7. derivedQuantities   n0 and s'' from the area and the fit
 *     8. glowCurveToCsv      text export of data, fit and residuals
 *     9. makeSampleCurve     reproducible demo data
 *
 *   Like tl-models.js it never touches the page, so it runs in Node too and
 *   can be reused in other projects. It needs tl-models.js loaded first.
 *
 * DATA FORMAT USED THROUGHOUT
 *   A glow curve is an array of rows: [[T1, I1], [T2, I2], ...] with
 *   temperature T in kelvin and measured intensity I, sorted by T.
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;                       // Node / CommonJS
  } else {
    root.TL = root.TL || {};                    // Browser: attach to window.TL
    root.TL.fit = api;
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  // tl-models.js is a required companion file.
  const models = (typeof module === 'object' && module.exports)
    ? require('./tl-models.js')
    : root.TL.models;
  const K = models.BOLTZMANN_EV;

  /* ------------------------------------------------------------------ *
   * 1. Reading data
   * ------------------------------------------------------------------ */

  /** Offset between degrees Celsius and kelvin. */
  const CELSIUS_TO_KELVIN = 273.15;

  /** One number, with optional sign, decimals and exponent (1e3, -2.5E-4). */
  const NUMBER_PATTERN = /-?\d+\.?\d*(?:[eE][-+]?\d+)?|-?\.\d+/g;

  /**
   * Turn text into glow-curve rows. For every line the first two numbers
   * found are taken as temperature and intensity, whatever separates them
   * (space, tab, comma, semicolon). Lines with fewer than two numbers, such
   * as headers or blank lines, are skipped.
   *
   * @param {string} text Pasted or uploaded text
   * @param {'K'|'C'} unit Unit of the temperature column
   * @returns {number[][]} Rows [T in kelvin, intensity], sorted by T
   */
  function parseGlowCurve(text, unit) {
    const rows = [];
    text.split(/\r?\n/).forEach(function (line) {
      const numbers = line.match(NUMBER_PATTERN);
      if (numbers && numbers.length >= 2) {
        let T = +numbers[0];
        if (unit === 'C') T += CELSIUS_TO_KELVIN;
        rows.push([T, +numbers[1]]);
      }
    });
    return rows.sort(function (p, q) { return p[0] - q[0]; });
  }

  /* ------------------------------------------------------------------ *
   * 2. Linear algebra
   * ------------------------------------------------------------------ */

  /**
   * Solve the square linear system A x = g by Gaussian elimination with
   * partial pivoting (always choose the largest available pivot, which keeps
   * rounding errors small).
   *
   * @param {number[][]} A n-by-n matrix (not modified)
   * @param {number[]} g Right-hand side of length n (not modified)
   * @returns {number[]|null} The solution x, or null when the matrix is
   *          singular (a pivot is practically zero)
   */
  function solveLinearSystem(A, g) {
    const n = g.length;
    const M = A.map(function (row, i) { return row.concat(g[i]); }); // augmented copy

    // Forward elimination: make everything below the diagonal zero.
    for (let c = 0; c < n; c++) {
      let pivot = c;
      for (let r = c + 1; r < n; r++) {
        if (Math.abs(M[r][c]) > Math.abs(M[pivot][c])) pivot = r;
      }
      if (Math.abs(M[pivot][c]) < 1e-300) return null;
      const swap = M[c]; M[c] = M[pivot]; M[pivot] = swap;
      for (let r = c + 1; r < n; r++) {
        const factor = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= factor * M[c][k];
      }
    }

    // Back substitution: solve from the last unknown upwards.
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = M[i][n];
      for (let k = i + 1; k < n; k++) s -= M[i][k] * x[k];
      x[i] = s / M[i][i];
    }
    return x;
  }

  /** Sum of squares of an array. */
  function sumOfSquares(values) {
    let s = 0;
    for (let i = 0; i < values.length; i++) s += values[i] * values[i];
    return s;
  }


  /* ------------------------------------------------------------------ *
   * 2b. Stepwise running (how long fits stay responsive)
   *
   * The optimisers below are written as GENERATORS: functions that can pause
   * (yield) and be resumed. They pause often with a "tick" event. A driver
   * decides what to do between ticks:
   *   - runToEnd      keeps going without stopping (used by the plain,
   *                   synchronous functions and by the tests);
   *   - fitPeaksAsync lets the browser draw and handle clicks every few
   *                   milliseconds, so a progress bar can move and a Stop
   *                   button works while a long fit runs on the page itself.
   * The value passed back into a paused generator is false to ask it to stop.
   * ------------------------------------------------------------------ */

  /** The event a generator yields when it only wants to give the driver a chance to pause. */
  const TICK = { type: 'tick' };

  /**
   * Run a generator to its end. `onEvent` sees every event except ticks and
   * may return false to ask the generator to stop.
   *
   * @param {Iterator} generator
   * @param {function(Object):(boolean|undefined)} [onEvent]
   * @returns {*} The generator's return value
   */
  function runToEnd(generator, onEvent) {
    let step = generator.next();
    while (!step.done) {
      const reply = (onEvent && step.value.type !== 'tick') ? onEvent(step.value) !== false : true;
      step = generator.next(reply);
    }
    return step.value;
  }

  /**
   * Pass every event of `inner` through `convert` (which may change it) and
   * hand the driver's replies back to `inner`. Lets one generator reuse another.
   * `onReply` (optional) sees each reply, so the caller can notice a stop request.
   */
  function* relay(inner, convert, onReply) {
    let step = inner.next();
    while (!step.done) {
      const isTick = step.value.type === 'tick';
      const reply = yield (isTick ? step.value : convert(step.value));
      if (onReply && !isTick) onReply(reply);
      step = inner.next(reply);
    }
    return step.value;
  }

  /* ------------------------------------------------------------------ *
   * 3. The optimiser (Levenberg-Marquardt)
   * ------------------------------------------------------------------ */

  /**
   * Levenberg-Marquardt least squares: find the parameter vector x that
   * makes the sum of squared residuals as small as possible.
   *
   * HOW IT WORKS (one iteration)
   *   1. Measure how each residual changes when each parameter is nudged
   *      slightly (finite differences). This gives the Jacobian J.
   *   2. Form A = J J^T and g = J r (r = current residuals).
   *   3. Solve (A + lambda * diag(A)) step = g for the step.
   *      Small lambda: a fast Gauss-Newton step near the minimum.
   *      Large lambda: a short, cautious gradient-like step far from it.
   *   4. If the trial point lowers the sum of squares, accept it and make
   *      lambda smaller (divide by 3). If not, make lambda bigger (times 4)
   *      and try again.
   *   5. Stop when the improvement is below 1e-10 (relative), when no step
   *      helps, or after maxIterations.
   *
   * Bounds are handled by the caller's `clamp` function, which pulls any
   * trial vector back inside the allowed region.
   *
   * @param {Object} options
   * @param {number[]} options.x0 Starting parameter values
   * @param {function(number[]):number[]} options.residuals
   *        Returns the residual vector (measured - model) for a parameter vector
   * @param {function(number[]):number[]} [options.clamp]
   *        Returns a copy of the vector with every entry inside its bounds
   * @param {number} [options.maxIterations=300]
   * @param {number} [options.initialLambda=0.01]
   * @param {function(number,number,number[]):boolean} [options.onIteration]
   *        Called after every iteration with (iteration, sse, x). Return
   *        false to stop early.
   * @returns {{x:number[], sse:number, iterations:number}}
   *          iterations counts the passes of the outer loop, including the
   *          final pass that detects convergence.
   */
  function levenbergMarquardt(options) {
    return runToEnd(levenbergMarquardtSteps(options), function (event) {
      return options.onIteration ? options.onIteration(event.iteration, event.sse, event.x) : true;
    });
  }

  /**
   * The Levenberg-Marquardt loop as a generator (see section 2b). Yields a
   * tick for every parameter measured in the Jacobian and an {type:'lm',
   * iteration, sse, x} event after every iteration; returns the result.
   */
  function* levenbergMarquardtSteps(options) {
    const clamp = options.clamp || function (v) { return v.slice(); };
    const residuals = options.residuals;
    const maxIterations = options.maxIterations || 1000;
    const LAMBDA_MAX = 1e12;
    const LAMBDA_MIN = 1e-9;
    const RELATIVE_TOLERANCE = 1e-10;

    let v = clamp(options.x0);
    let r = residuals(v);
    let S = sumOfSquares(r);
    let lambda = options.initialLambda || 1e-2;
    let iterations = 0;
    let converged = false;

    for (; iterations < maxIterations && !converged; iterations++) {
      const n = v.length;

      // Step 1: Jacobian by forward differences, J[j][i] = d(model_i)/d(param_j).
      const J = [];
      for (let j = 0; j < n; j++) {
        const h = Math.max(Math.abs(v[j]) * 1e-5, 1e-7);
        const nudged = v.slice();
        nudged[j] += h;
        const r2 = residuals(clamp(nudged));
        J.push(r.map(function (ri, i) { return (ri - r2[i]) / h; }));
        yield TICK;
      }

      // Step 2: normal-equation matrix A = J J^T and gradient g = J r.
      const A = J.map(function (a) {
        return J.map(function (b) {
          let s = 0;
          for (let i = 0; i < a.length; i++) s += a[i] * b[i];
          return s;
        });
      });
      const g = J.map(function (a) {
        let s = 0;
        for (let i = 0; i < a.length; i++) s += a[i] * r[i];
        return s;
      });

      // Steps 3 and 4: try steps, adapting lambda, until one lowers the error.
      let accepted = false;
      while (lambda < LAMBDA_MAX) {
        const damped = A.map(function (row, i) {
          return row.map(function (x, j) { return i === j ? x * (1 + lambda) + 1e-12 : x; });
        });
        const step = solveLinearSystem(damped, g);
        if (step) {
          const trial = clamp(v.map(function (x, i) { return x + step[i]; }));
          const trialResiduals = residuals(trial);
          const trialS = sumOfSquares(trialResiduals);
          if (trialS < S) {
            const improvement = (S - trialS) / S;
            v = trial; r = trialResiduals; S = trialS;
            lambda = Math.max(lambda / 3, LAMBDA_MIN);
            accepted = true;
            if (improvement < RELATIVE_TOLERANCE) converged = true;
            break;
          }
        }
        lambda *= 4;
      }
      if (!accepted) converged = true; // no step helps: we are as good as we can get
      const goOn = yield { type: 'lm', iteration: iterations + 1, sse: S, x: v };
      if (goOn === false) { iterations++; break; }
    }

    return { x: v, sse: S, iterations: iterations };
  }


  /* ------------------------------------------------------------------ *
   * 3b. The global optimiser (differential evolution)
   * ------------------------------------------------------------------ */

  /**
   * Small seeded random number generator (mulberry32): the same seed always
   * gives the same sequence, so a global fit can be repeated exactly.
   * @param {number} seed Any integer
   * @returns {function():number} Function returning numbers in [0, 1)
   */
  function makeRandom(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Differential evolution (Storn and Price, 1997), "best/1/bin" strategy:
   * the global search used by TLDecPy before its local refinement.
   *
   * HOW IT WORKS
   *   A population of candidate parameter vectors lives inside the bounds.
   *   Every generation each member i gets a challenger:
   *     mutant = best + F * (member r1 - member r2)     (r1, r2 random, distinct)
   *     trial  = mutant, but each coordinate is taken from the old member with
   *              probability 1 - CR (and at least one from the mutant)
   *   The trial replaces member i only if it has a lower cost. F is drawn
   *   fresh each generation from 0.5 to 1 ("dither"); CR = 0.7. Coordinates
   *   that leave the bounds are pulled half-way back toward the old member.
   *   The search stops when the best cost has hardly changed for `patience`
   *   generations, when the population has collapsed to one point, after
   *   maxGenerations, or when onGeneration returns false.
   *
   * No derivatives and no good starting guess are needed, so it does not get
   * stuck in the nearest local minimum, but it needs thousands of cost
   * evaluations, so it is slow for many peaks. Follow it with levenbergMarquardt.
   *
   * @param {Object} options
   * @param {number[]} options.lower Lower bound of every parameter
   * @param {number[]} options.upper Upper bound of every parameter
   * @param {function(number[]):number} options.cost Number to minimise (sum of squares)
   * @param {number[]} [options.start] One known candidate to put in the population
   * @param {number} [options.populationSize] Default 10 x parameters, between 30 and 200
   * @param {number} [options.maxGenerations=300]
   * @param {number} [options.patience=30] Stop after this many generations without real improvement
   * @param {number} [options.tolerance=1e-8] "Real improvement" = relative change of the best cost
   * @param {number} [options.seed=12345]
   * @param {function(number,number,number,number[]):boolean} [options.onGeneration]
   *        Called after each generation with (generation, maxGenerations, bestCost, bestX).
   *        Return false to stop.
   * @returns {{x:number[], cost:number, generations:number, reason:string}}
   */
  function differentialEvolution(options) {
    return runToEnd(differentialEvolutionSteps(options), function (event) {
      return options.onGeneration ? options.onGeneration(event.generation, event.max, event.cost, event.x) : true;
    });
  }

  /**
   * The differential-evolution loop as a generator (see section 2b). Yields a
   * tick after every candidate and a {type:'de', generation, max, cost, x}
   * event after every generation; returns the result.
   */
  function* differentialEvolutionSteps(options) {
    const lower = options.lower, upper = options.upper, cost = options.cost;
    const n = lower.length;
    const popSize = options.populationSize || Math.max(30, Math.min(200, 10 * n));
    const maxGenerations = options.maxGenerations || 1000;
    const patience = options.patience || 30;
    const tolerance = options.tolerance || 1e-8;
    const CR = 0.7;
    const random = makeRandom(options.seed === undefined ? 12345 : options.seed);

    // Draw one coordinate: log-uniform for strictly positive ranges that
    // span more than two decades (Im, R), uniform otherwise.
    const draw = function (j) {
      const lo = lower[j], hi = upper[j];
      if (lo > 0 && hi / lo > 100) return Math.exp(Math.log(lo) + random() * (Math.log(hi) - Math.log(lo)));
      return lo + random() * (hi - lo);
    };

    const pop = [], fit = [];
    for (let i = 0; i < popSize; i++) {
      const x = [];
      for (let j = 0; j < n; j++) x.push(draw(j));
      if (i === 0 && options.start) {
        for (let j = 0; j < n; j++) x[j] = Math.min(upper[j], Math.max(lower[j], options.start[j]));
      }
      pop.push(x);
      fit.push(cost(x));
    }
    let best = 0;
    for (let i = 1; i < popSize; i++) if (fit[i] < fit[best]) best = i;

    let generation = 0, reason = 'max generations', quiet = 0, reference = fit[best];
    for (; generation < maxGenerations; generation++) {
      const F = 0.5 + 0.5 * random();
      for (let i = 0; i < popSize; i++) {
        let r1, r2;
        do { r1 = Math.floor(random() * popSize); } while (r1 === i);
        do { r2 = Math.floor(random() * popSize); } while (r2 === i || r2 === r1);
        const jrand = Math.floor(random() * n);
        const trial = pop[i].slice();
        for (let j = 0; j < n; j++) {
          if (j === jrand || random() < CR) {
            let v = pop[best][j] + F * (pop[r1][j] - pop[r2][j]);
            if (v < lower[j]) v = (lower[j] + pop[i][j]) / 2;
            else if (v > upper[j]) v = (upper[j] + pop[i][j]) / 2;
            trial[j] = v;
          }
        }
        const c = cost(trial);
        if (c <= fit[i]) {
          pop[i] = trial; fit[i] = c;
          if (c < fit[best]) best = i;
        }
        yield TICK;
      }

      // Stop tests.
      if (reference - fit[best] > tolerance * Math.abs(reference)) { quiet = 0; reference = fit[best]; } else quiet++;
      let spread = 0;
      for (let i = 0; i < popSize; i++) spread = Math.max(spread, Math.abs(fit[i] - fit[best]));
      const goOn = yield { type: 'de', generation: generation + 1, max: maxGenerations, cost: fit[best], x: pop[best] };
      if (goOn === false) {
        generation++; reason = 'stopped'; break;
      }
      if (quiet >= patience) { generation++; reason = 'no further improvement'; break; }
      if (spread <= 1e-12 * Math.abs(fit[best])) { generation++; reason = 'population converged'; break; }
    }
    return { x: pop[best].slice(), cost: fit[best], generations: generation, reason: reason };
  }

  /* ------------------------------------------------------------------ *
   * 4. Fitting peaks to data
   * ------------------------------------------------------------------ */

  /**
   * Fit all enabled peaks to the data between range[0] and range[1].
   * Only the parameters ticked in peak.vary are changed, always inside
   * peak.bounds. THE PEAK OBJECTS ARE UPDATED IN PLACE with the result.
   *
   * METHODS
   *   'local'   Levenberg-Marquardt from the current values (fast; the result
   *             depends on the start).
   *   'global'  Differential evolution inside the bounds, then Levenberg-
   *             Marquardt from its best point (slow; far less dependent on the
   *             start; needs sensible bounds).
   *
   * Reported statistics
   *   fom  Figure of merit in percent: 100 * sum|y - fit| / sum(fit)
   *        (the Balian-Eddy style FOM used in TL literature).
   *   r2   Coefficient of determination: 1 - SSE / SST.
   *
   * @param {Object} options
   * @param {number[][]} options.data Glow-curve rows
   * @param {models.Peak[]} options.peaks All peaks (disabled ones are ignored)
   * @param {number[]} options.range [lowest T, highest T] of the fit window (K)
   * @param {'local'|'global'} [options.method='local']
   * @param {Object} [options.global] Settings for the global step:
   *        {populationSize, maxGenerations, patience, seed}
   * @param {function(Object):boolean} [options.onProgress] Called often with
   *        {phase:'global'|'local', step, steps, sse, fom}; the peaks already hold the
   *        best values so far. Return false to stop (the best so far is kept).
   * @returns {{ok:true, stats:{fom:number,r2:number,iterations:number,lo:number,hi:number,
   *            method:string,generations:number,stopped:boolean}, atBound:string[]}
   *          | {ok:false, error:string}}
   *          atBound lists parameters that ended on a bound, like "P2 E".
   */
  function fitPeaks(options) {
    return runToEnd(fitPeaksSteps(options), function (event) {
      return options.onProgress ? options.onProgress(event) : true;
    });
  }

  /**
   * Same as fitPeaks but WITHOUT freezing the page: the fit runs in short
   * time slices and hands control back to the browser between them, so
   * a progress bar can move and a Stop button can be clicked. Resolves with
   * the same result object as fitPeaks. onProgress may return false to stop
   * (the best fit so far is kept).
   *
   * @param {Object} options Same as fitPeaks, plus
   * @param {number} [options.sliceMs=30] Longest time to work before letting the browser run
   * @returns {Promise<Object>}
   */
  function fitPeaksAsync(options) {
    return new Promise(function (resolve, reject) {
      const generator = fitPeaksSteps(options);
      const sliceMs = options.sliceMs || 30;
      let reply;
      const pump = function () {
        try {
          const started = Date.now();
          for (;;) {
            const step = generator.next(reply);
            if (step.done) { resolve(step.value); return; }
            reply = true;
            if (step.value.type === 'progress' && options.onProgress) {
              reply = options.onProgress(step.value) !== false;
            }
            if (Date.now() - started > sliceMs) break;
          }
          setTimeout(pump, 0);
        } catch (error) {
          reject(error);
        }
      };
      pump();
    });
  }

  /**
   * The fit as a generator (see section 2b). Yields ticks and
   * {type:'progress', phase, step, steps, sse, fom} events, and returns the
   * result object that fitPeaks returns.
   */
  function* fitPeaksSteps(options) {
    const prep = prepareFit(options);
    if (prep.error) return { ok: false, error: prep.error };

    const method = options.method === 'global' ? 'global' : 'local';
    let stopped = false;
    let generations = 0;
    let x0 = prep.free.map(function (f) { return f.owner[f.name]; });

    if (method === 'global') {
      const g = options.global || {};
      const lower = [], upper = [];
      for (let i = 0; i < prep.free.length; i++) {
        const f = prep.free[i];
        const b = models.applyHardLimits(f.name, f.owner.bounds[f.name], f.peak ? f.peak.order : undefined);
        if (!(isFinite(b[0]) && isFinite(b[1]) && b[1] > b[0])) {
          return { ok: false, error: 'Global fit needs a finite range (min < max) for every varied parameter: ' +
            f.label + '.' };
        }
        lower.push(b[0]); upper.push(b[1]);
      }
      const de = yield* relay(differentialEvolutionSteps({
        lower: lower, upper: upper, start: x0,
        cost: function (v) { return sumOfSquares(prep.residuals(v)); },
        populationSize: g.populationSize, maxGenerations: g.maxGenerations,
        patience: g.patience, seed: g.seed,
      }), function (event) {
        prep.write(event.x);
        return { type: 'progress', phase: 'global', step: event.generation, steps: event.max, sse: event.cost, fom: prep.fom() };
      });
      generations = de.generations;
      x0 = de.x;
      if (de.reason === 'stopped') stopped = true;
    }

    let result;
    if (stopped) {
      prep.write(x0);
      result = { x: x0, sse: sumOfSquares(prep.residuals(x0)), iterations: 0 };
    } else {
      result = yield* relay(levenbergMarquardtSteps({ x0: x0, residuals: prep.residuals, clamp: prep.clamp }), function (event) {
        prep.write(event.x);
        return { type: 'progress', phase: 'local', step: event.iteration, steps: 1000, sse: event.sse, fom: prep.fom() };
      }, function (reply) { if (reply === false) stopped = true; });
      prep.write(result.x);
    }

    const stats = prep.statistics();
    stats.iterations = result.iterations;
    stats.method = method;
    stats.generations = generations;
    stats.stopped = stopped;
    return { ok: true, stats: stats, atBound: prep.atBound(), uncertainties: prep.uncertainties() };
  }

  /* ------------------------------------------------------------------ *
   * 4b. Weights, robust loss and background (TLDecPy section 2.1 and 2.5)
   * ------------------------------------------------------------------ */

  /** Loss functions offered. 'linear' is ordinary least squares. */
  const LOSSES = ['linear', 'soft_l1', 'huber', 'cauchy'];

  /**
   * Penalty rho(z) of a weighted residual z (TLDecPy Eqs. 67-69).
   * `delta` is the scale where the penalty stops growing like z squared.
   *   linear   z^2 / 2
   *   huber    z^2 / 2 for |z| <= delta, otherwise delta (|z| - delta / 2)
   *   soft_l1  delta^2 (sqrt(1 + (z / delta)^2) - 1)
   *   cauchy   delta^2 ln(1 + (z / delta)^2)
   *
   * @param {string} loss One of LOSSES
   * @param {number} z Weighted residual
   * @param {number} delta Loss scale (ignored for 'linear')
   */
  function lossPenalty(loss, z, delta) {
    const a = Math.abs(z);
    switch (loss) {
      case 'huber':   return a <= delta ? 0.5 * z * z : delta * (a - 0.5 * delta);
      case 'soft_l1': return delta * delta * (Math.sqrt(1 + (z / delta) * (z / delta)) - 1);
      case 'cauchy':  return delta * delta * Math.log(1 + (z / delta) * (z / delta));
      default:        return 0.5 * z * z;
    }
  }

  /** Multiplier of the noise level used for the loss scale when the user gives none. */
  const AUTO_LOSS_SCALE = { huber: 1.345, soft_l1: 1.5, cauchy: 2.385 };

  /** Median of a list of numbers (does not change the list). */
  function median(values) {
    const v = values.slice().sort(function (a, b) { return a - b; });
    const n = v.length;
    return n % 2 ? v[(n - 1) / 2] : 0.5 * (v[n / 2 - 1] + v[n / 2]);
  }

  /**
   * Noise level of a smooth curve, from its second differences:
   * sigma = 1.4826 * MAD(y[i-1] - 2 y[i] + y[i+1]) / sqrt(6).
   * Smooth peak shapes hardly move the median, so the result follows the
   * noise, not the peaks. 0 for fewer than 3 points.
   *
   * @param {number[]} y Values in temperature order
   */
  function noiseLevel(y) {
    if (y.length < 3) return 0;
    const d = [];
    for (let i = 1; i < y.length - 1; i++) d.push(y[i - 1] - 2 * y[i] + y[i + 1]);
    const m = median(d);
    return 1.4826 * median(d.map(function (x) { return Math.abs(x - m); })) / Math.sqrt(6);
  }

  /**
   * Set the start values and bounds of a background from the data (only if
   * it has not been done: background.ready). The start is the straight line
   * through the median of the lowest 10 % of points at each end of the window.
   * Bounds: offset within +/- the data maximum, slope within +/- twice the
   * data maximum per window width.
   *
   * @param {models.Background} background Changed in place
   * @param {number[][]} data Glow-curve rows
   * @param {number[]} range [lowest T, highest T] of the fit window
   */
  function initBackground(background, data, range) {
    if (!background || background.ready) return;
    const rows = data.filter(function (d) { return d[0] >= range[0] && d[0] <= range[1]; });
    if (rows.length < 8) return;
    const k = Math.max(2, Math.round(rows.length / 10));
    const lowRows = rows.slice(0, k), highRows = rows.slice(-k);
    const lowEnd = median(lowRows.map(function (d) { return d[1]; }));
    const highEnd = median(highRows.map(function (d) { return d[1]; }));
    const lowT = median(lowRows.map(function (d) { return d[0]; }));      // where each median sits
    const highT = median(highRows.map(function (d) { return d[0]; }));
    const t0 = rows[0][0], t1 = rows[rows.length - 1][0];
    let yMax = 0;
    rows.forEach(function (d) { yMax = Math.max(yMax, Math.abs(d[1])); });
    background.Tref = 0.5 * (t0 + t1);
    background.slope = highT > lowT ? (highEnd - lowEnd) / (highT - lowT) : 0;
    background.offset = lowEnd + background.slope * (background.Tref - lowT);
    background.bounds = {
      offset: [-yMax, yMax],
      slope: [-2 * yMax / Math.max(t1 - t0, 1), 2 * yMax / Math.max(t1 - t0, 1)],
    };
    background.ready = true;
  }

  /**
   * Shared setup for a fit: the free parameters, the data inside the fit
   * range and the helper functions that connect the optimiser's flat vector
   * with the peak (and background) objects.
   *
   * Options used here, besides data / peaks / range:
   *   background  Background object; fitted too when enabled
   *   weights     'none' (default) or 'poisson': weight 1 / sqrt(max(y, 1))
   *   loss        one of LOSSES (default 'linear')
   *   lossScale   delta of the robust loss in weighted-residual units;
   *               default: a multiple of the noise level of the data
   *   fomBasis    'observed' (default, TLDecPy Eq. 3) or 'fit'
   *
   * HOW THE ROBUST LOSS REACHES THE OPTIMISER
   *   The optimiser minimises a sum of squares. For a weighted residual z the
   *   function sign(z) sqrt(2 rho(z)) squares to 2 rho(z), so minimising the
   *   sum of squares of these "transformed residuals" minimises exactly the
   *   robust objective sum rho(z) of TLDecPy Eq. 66. For the linear loss the
   *   transformed residual is z itself. (TLDecPy reaches the same minimum by
   *   iteratively reweighted least squares.)
   *
   * @returns {{error:string}|Object}
   */
  function prepareFit(options) {
    const data = options.data;
    const peaks = options.peaks;
    const lo = options.range[0];
    const hi = options.range[1];
    const active = peaks.filter(function (p) { return p.enabled; });
    const background = options.background && options.background.enabled ? options.background : null;

    if (!data.length || !active.length) return { error: 'Load data and add at least one peak.' };
    const inRange = data.filter(function (d) { return d[0] >= lo && d[0] <= hi; });
    if (inRange.length < 8) return { error: 'Fit range holds too few points.' };

    // Background start values and bounds come from the data the first time.
    if (background) initBackground(background, data, options.range);

    // The list of free parameters: owner object (a peak or the background) and name.
    const free = [];
    active.forEach(function (peak) {
      models.fitParameterNames(peak.order).forEach(function (name) {
        if (peak.vary[name]) free.push({ peak: peak, owner: peak, name: name, label: 'P' + (peaks.indexOf(peak) + 1) + ' ' + name });
      });
    });
    if (background) {
      ['offset', 'slope'].forEach(function (name) {
        if (background.vary[name]) free.push({ peak: null, owner: background, name: name, label: 'Background ' + name });
      });
    }
    if (!free.length) return { error: 'Tick at least one parameter to vary.' };

    // Weights, loss and loss scale.
    const poisson = options.weights === 'poisson';
    const loss = LOSSES.indexOf(options.loss) >= 0 ? options.loss : 'linear';
    const weight = inRange.map(function (d) { return poisson ? 1 / Math.sqrt(Math.max(d[1], 1)) : 1; });
    let delta = options.lossScale > 0 ? options.lossScale : 0;
    if (loss !== 'linear' && !delta) {
      const weighted = inRange.map(function (d, i) { return weight[i] * d[1]; });
      let top = 0;
      weighted.forEach(function (v) { top = Math.max(top, Math.abs(v)); });
      // Floor: on noise-free data the scale must not collapse to zero.
      delta = AUTO_LOSS_SCALE[loss] * Math.max(noiseLevel(weighted), 1e-3 * top);
    }
    const fomBasis = options.fomBasis === 'fit' ? 'fit' : 'observed';

    const modelAt = function (T) { return models.sumPeaks(active, T, background); };
    const write = function (vec) {
      vec.forEach(function (x, i) { free[i].owner[free[i].name] = x; });
    };
    const clampVec = function (vec) {
      return vec.map(function (x, i) {
        const b = free[i].owner.bounds[free[i].name];
        return Math.min(b[1], Math.max(b[0], x));
      });
    };
    /** Plain residuals (measured - model) for the parameters as they are now. */
    const plainResiduals = function () {
      return inRange.map(function (d) { return d[1] - modelAt(d[0]); });
    };
    /** Transformed residuals the optimiser works on (see above). */
    const residuals = function (vec) {
      write(vec);
      return inRange.map(function (d, i) {
        const z = weight[i] * (d[1] - modelAt(d[0]));
        if (loss === 'linear') return z;
        const r = Math.sqrt(2 * lossPenalty(loss, z, delta));
        return z < 0 ? -r : r;
      });
    };
    const currentVector = function () { return free.map(function (f) { return f.owner[f.name]; }); };

    return {
      free: free,
      write: write,
      clamp: clampVec,
      residuals: residuals,
      settings: { weights: poisson ? 'poisson' : 'none', loss: loss, lossScale: loss === 'linear' ? 0 : delta,
                  fomBasis: fomBasis, background: !!background },
      /** FOM (%) of the peaks as they are now. */
      fom: function () {
        let sumBasis = 0, sumAbs = 0;
        inRange.forEach(function (d) {
          const f = modelAt(d[0]);
          sumBasis += fomBasis === 'observed' ? d[1] : f;
          sumAbs += Math.abs(d[1] - f);
        });
        return 100 * sumAbs / sumBasis;
      },
      /**
       * FOM, R2, AIC, BIC, reduced cost and the fit window for the peaks as
       * they are now. All of them use the plain (unweighted) residuals, as in
       * TLDecPy Table 1.
       */
      statistics: function () {
        const e = plainResiduals();
        const sse = sumOfSquares(e);
        const n = inRange.length, p = free.length;
        const mean = inRange.reduce(function (s, d) { return s + d[1]; }, 0) / n;
        const sst = inRange.reduce(function (s, d) { return s + Math.pow(d[1] - mean, 2); }, 0);
        const logTerm = n * Math.log(Math.max(sse, 1e-300) / n);
        return {
          fom: this.fom(), r2: 1 - sse / sst, lo: lo, hi: hi,
          sse: sse, n: n, params: p,
          rcs: n > p ? sse / (n - p) : NaN,
          aic: logTerm + 2 * p, bic: logTerm + p * Math.log(n),
          weights: this.settings.weights, loss: loss, lossScale: this.settings.lossScale,
          fomBasis: fomBasis, background: !!background,
        };
      },
      /**
       * Standard uncertainty (1 sigma) of every free parameter, from the
       * Jacobian of the optimiser's residuals at the solution (TLDecPy
       * Eqs. 75-77):  V = (J^T J)^-1 * sigma^2,  sigma^2 = sum(e^2) / (n - p),
       * with e the plain residuals. Gives NaN for a parameter when J^T J is
       * singular (parameters that cannot be told apart).
       *
       * @returns {{label:string, name:string, value:number, sigma:number, atBound:boolean, peak:number}[]}
       */
      uncertainties: function () {
        const x = currentVector();
        const n = inRange.length, p = free.length;
        const r0 = residuals(x);
        const J = [];
        for (let j = 0; j < p; j++) {
          const h = Math.max(Math.abs(x[j]) * 1e-5, 1e-7);
          const moved = x.slice();
          moved[j] += h;
          const r2 = residuals(moved);
          J.push(r0.map(function (ri, i) { return (r2[i] - ri) / h; }));
        }
        write(x);   // put the exact solution back
        const A = J.map(function (a) {
          return J.map(function (b) {
            let s = 0;
            for (let i = 0; i < a.length; i++) s += a[i] * b[i];
            return s;
          });
        });
        const sigma2 = n > p ? sumOfSquares(plainResiduals()) / (n - p) : NaN;
        const variance = new Array(p).fill(NaN);
        for (let j = 0; j < p; j++) {
          const unit = new Array(p).fill(0);
          unit[j] = 1;
          const column = solveLinearSystem(A, unit);
          if (column && column[j] > 0) variance[j] = column[j] * sigma2;
        }
        return free.map(function (f, j) {
          const b = f.owner.bounds[f.name];
          const width = b[1] - b[0];
          return {
            label: f.label, name: f.name, value: x[j],
            peak: f.peak ? peaks.indexOf(f.peak) : -1,
            sigma: Math.sqrt(variance[j]),
            atBound: x[j] - b[0] < 1e-4 * width || b[1] - x[j] < 1e-4 * width,
          };
        });
      },
      /** Parameters that ended on a bound, like "P2 E". */
      atBound: function () {
        return free.filter(function (f) {
          const b = f.owner.bounds[f.name];
          const width = b[1] - b[0];
          return f.owner[f.name] - b[0] < 1e-4 * width || b[1] - f.owner[f.name] < 1e-4 * width;
        }).map(function (f) { return f.label; });
      },
    };
  }

  /**
   * Statistics of the peaks exactly as they are (no fitting). Used when a
   * fit is stopped from outside and the best values so far are applied.
   *
   * @param {Object} options Same data / peaks / range as fitPeaks
   * @returns {{ok:true, stats:Object, atBound:string[]}|{ok:false,error:string}}
   */
  function evaluateFit(options) {
    const prep = prepareFit(options);
    if (prep.error) return { ok: false, error: prep.error };
    const stats = prep.statistics();
    stats.iterations = 0; stats.method = 'stopped'; stats.generations = 0; stats.stopped = true;
    return { ok: true, stats: stats, atBound: prep.atBound() };
  }

  /* ------------------------------------------------------------------ *
   * 5. Starting guesses
   * ------------------------------------------------------------------ */

  /**
   * Find peaks in a glow curve and give starting values for each.
   *
   * METHOD
   *   1. Smooth with a moving average (window about n/60 points either side).
   *   2. A point is a peak if it is the highest within +/- n/25 points and
   *      above 6 % of the highest value.
   *   3. For each peak measure the full width at half maximum, omega, and
   *      estimate the activation energy with Chen's width relation
   *      E = 2.52 k Tm^2 / omega - 2 k Tm, limited to 0.3 to 3 eV.
   *
   * @param {number[][]} data Glow-curve rows
   * @param {number} [maxPeaks=6] Keep at most this many peaks (lowest T first)
   * @returns {{Tm:number, Im:number, E:number}[]}
   */
  function detectPeaks(data, maxPeaks) {
    const limit = maxPeaks || 6;
    const n = data.length;
    if (!n) return [];

    // 1. Moving-average smoothing of the intensity column.
    const halfWindow = Math.max(2, Math.round(n / 60));
    const smooth = data.map(function (_, i) {
      let sum = 0, count = 0;
      for (let j = Math.max(0, i - halfWindow); j <= Math.min(n - 1, i + halfWindow); j++) {
        sum += data[j][1];
        count++;
      }
      return sum / count;
    });

    // 2. Local maxima that are tall enough.
    const top = Math.max.apply(null, smooth);
    const reach = Math.max(3, Math.round(n / 25));
    const found = [];
    for (let i = reach; i < n - reach; i++) {
      let isMax = true;
      for (let j = i - reach; j <= i + reach; j++) {
        if (smooth[j] > smooth[i]) { isMax = false; break; }
      }
      if (isMax && smooth[i] > 0.06 * top) found.push(i);
    }

    // 3. Width at half maximum, then the energy estimate.
    return found.slice(0, limit).map(function (i) {
      const half = smooth[i] / 2;
      const Tm = data[i][0];
      let left = i, right = i;
      while (left > 0 && smooth[left] > half) left--;
      while (right < n - 1 && smooth[right] > half) right++;
      const omega = Math.max(data[right][0] - data[left][0], 4);
      const E = Math.min(3, Math.max(0.3, 2.52 * K * Tm * Tm / omega - 2 * K * Tm));
      return { Tm: Tm, Im: smooth[i], E: E };
    });
  }

  /* ------------------------------------------------------------------ *
   * 6. Area under a peak
   * ------------------------------------------------------------------ */

  /**
   * Area under one fitted peak (intensity x kelvin), found by the trapezoid
   * rule on the model curve. The integration window is wider than the data
   * (100 K lower, 150 K higher, never below 100 K) so that a peak cut off by
   * the edge of the measurement is extended by the model.
   *
   * @param {models.Peak} peak
   * @param {number} tMin Lowest measured temperature (K)
   * @param {number} tMax Highest measured temperature (K)
   * @param {number} [steps=2000] Number of trapezoids
   */
  function integratePeak(peak, tMin, tMax, steps) {
    const N = steps || 2000;
    const lo = Math.max(100, tMin - 100);
    const hi = tMax + 150;
    const dT = (hi - lo) / N;
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const T = lo + i * dT;
      sum += (models.peakIntensity(peak, T) + models.peakIntensity(peak, T + dT)) / 2 * dT;
    }
    return sum;
  }

  /* ------------------------------------------------------------------ *
   * 7. Derived quantities
   * ------------------------------------------------------------------ */

  /**
   * Trap population n0, effective frequency factor s' and the "true"
   * frequency factor s'' of one peak.
   *
   *   n0   = calibration * area            (divided by beta when the
   *                                          intensity is per second)
   *   s'   from the peak-maximum condition (models.frequencyFactorPrime)
   *   s''  = s' / n0^(b - 1)
   *
   * With calibration = 1, n0 and s'' are RELATIVE: for b not equal to 1,
   * s'' depends on the scale of the intensity axis, so such values must
   * not be compared between samples. s' and s'' are not defined for mixed
   * order (NaN). For OTOR, s' is the model's own s (full traps) and s'' is NaN.
   *
   * @param {models.Peak} peak
   * @param {number} area Result of integratePeak
   * @param {{beta:number, calibration:number, perSecond:boolean}} setup
   *        beta: heating rate (K/s); calibration: carriers per unit area
   *        (1 = relative values); perSecond: true when intensity is per
   *        second, false when it is per kelvin.
   * @returns {{order:number, sPrime:number, n0:number, sDoublePrime:number}}
   */
  function derivedQuantities(peak, area, setup) {
    const order = models.kineticOrder(peak);
    const sPrime = models.frequencyFactorPrime(peak, setup.beta);
    const n0 = setup.calibration * area / (setup.perSecond ? setup.beta : 1);
    const noSecond = peak.order === models.ORDERS.MIXED || peak.order === models.ORDERS.OTOR || peak.order === models.ORDERS.OTOR_TLDEC;
    const sDoublePrime = (n0 > 0 && !noSecond) ? sPrime / Math.pow(n0, order - 1) : NaN;
    return { order: order, sPrime: sPrime, n0: n0, sDoublePrime: sDoublePrime };
  }

  /* ------------------------------------------------------------------ *
   * 8. Export
   * ------------------------------------------------------------------ */

  /**
   * Text table (CSV) of the data, the total fit, the residuals and every
   * enabled peak. Columns: T_K, exp, fit, residual, [background,] P1, P2, ...
   * The fit column includes the background when one is enabled.
   *
   * @param {number[][]} data Glow-curve rows
   * @param {models.Peak[]} peaks All peaks (disabled ones are left out)
   * @param {models.Background} [background] Optional straight-line background
   */
  function glowCurveToCsv(data, peaks, background) {
    const active = peaks.filter(function (p) { return p.enabled; });
    const withBackground = !!(background && background.enabled);
    const header = 'T_K,exp,fit,residual' + (withBackground ? ',background' : '') + active.map(function (p) {
      return ',P' + (peaks.indexOf(p) + 1);
    }).join('');
    const rows = data.map(function (d) {
      const fit = models.sumPeaks(active, d[0], background);
      const head = [d[0], d[1], fit, d[1] - fit];
      if (withBackground) head.push(models.backgroundAt(background, d[0]));
      return head
        .concat(active.map(function (p) { return models.peakIntensity(p, d[0]); }))
        .map(function (x) { return +(+x).toPrecision(6); })
        .join(',');
    });
    return [header].concat(rows).join('\n');
  }

  /* ------------------------------------------------------------------ *
   * 9. Demo data
   * ------------------------------------------------------------------ */

  /**
   * A three-peak demo glow curve (first, second and general order) with a
   * little noise. The noise comes from a fixed-seed generator, so every call
   * returns exactly the same numbers; that makes it a reliable test case.
   *
   * @returns {number[][]} Rows [T in K, intensity], 330 to 620 K in 1.5 K steps
   */
  function makeSampleCurve() {
    const peaks = [
      { order: '1', Im: 900,  Tm: 395, E: 0.95, b: 1 },
      { order: '2', Im: 1500, Tm: 455, E: 1.25, b: 2 },
      { order: 'g', Im: 700,  Tm: 520, E: 1.5,  b: 1.6 },
    ];
    let seed = 7;
    // Park-Miller generator: returns numbers between 0 and 1, always in the same order.
    const random = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const rows = [];
    for (let T = 330; T <= 620; T += 1.5) {
      const y = models.sumPeaks(peaks, T);
      rows.push([T, Math.max(0, y * (1 + 0.03 * (random() - 0.5) * 2) + 8 * (random() - 0.5))]);
    }
    return rows;
  }

  return {
    parseGlowCurve: parseGlowCurve,
    solveLinearSystem: solveLinearSystem,
    levenbergMarquardt: levenbergMarquardt,
    differentialEvolution: differentialEvolution,
    makeRandom: makeRandom,
    fitPeaks: fitPeaks,
    fitPeaksAsync: fitPeaksAsync,
    evaluateFit: evaluateFit,
    detectPeaks: detectPeaks,
    integratePeak: integratePeak,
    derivedQuantities: derivedQuantities,
    glowCurveToCsv: glowCurveToCsv,
    LOSSES: LOSSES,
    lossPenalty: lossPenalty,
    noiseLevel: noiseLevel,
    initBackground: initBackground,
    makeSampleCurve: makeSampleCurve,
  };
});
