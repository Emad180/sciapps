/**
 * tl-models.js  -  Thermoluminescence (TL) glow-peak models
 * =========================================================
 *
 * WHAT THIS FILE IS
 *   The physics of the app. It contains the equations that give the glow
 *   intensity I(T) of one peak, for first, second, general, mixed order and
 *   OTOR kinetics, three empirical shapes taken from TLDecPy (first order
 *   Kitis fo_ka, first order Weibull fo_wp, OTOR otor_lw), a straight-line
 *   background, plus small helpers that describe a "peak" object.
 *   Activation energy is limited to 0.1-5 eV. See README.md for the formulas.
 *
 * WHAT IT IS NOT
 *   It never touches the page (no DOM, no canvas, no input boxes). That is
 *   why it can be tested on its own (see tl-tests.js) and reused in any
 *   other project: load this one file and call TL.models.peakIntensity().
 *
 * HOW TO USE IT (browser)
 *   <script src="tl-models.js"></script>
 *   const peak = { order: 'g', Im: 1000, Tm: 450, E: 1.1, b: 1.5 };
 *   const y = TL.models.peakIntensity(peak, 440);   // intensity at 440 K
 *
 * HOW TO USE IT (Node)
 *   const models = require('./tl-models.js');
 *
 * UNITS
 *   Temperatures in kelvin (K), activation energy E in electron-volt (eV),
 *   intensity in whatever unit the user's data has (the models are scaled
 *   by the peak height Im, so the unit never matters).
 *
 * EQUATIONS (T = temperature, Tm = peak maximum temperature, k = Boltzmann)
 *   Shared shorthand used below and in the code:
 *     x      = (E / kT) * (T - Tm) / Tm
 *     Delta  = 2kT / E          (the code calls it "c = 1 - Delta")
 *     DeltaM = 2kTm / E         (the code calls it "z")
 *     q      = T^2 / Tm^2
 *
 *   First order    Randall-Wilkins (1945), written in peak-normalised form
 *                  (TLDecPy keys fo_rq / fo_rb; here the exact temperature
 *                  integral is used):
 *                  I = Im * exp(xm - x) * exp( xm S(xm) - xm (T/Tm) exp(xm - x) S(x) )
 *                  with x = E/kT, xm = E/kTm and S(x) = 1 - x e^x E1(x), so that
 *                  the integral of exp(-E/kT') from 0 to T is T e^-x S(x).
 *                  The Kitis-type first-order form is kept only as
 *                  firstOrderKitis() (needed for general order with b -> 1).
 *   Second order   I = 4 Im exp(x) / [ q (1 - Delta) exp(x) + 1 + DeltaM ]^2     (Kitis, so_ks)
 *   General order  I = Im * b^(b/(b-1)) * exp(x)                                 (Kitis, go_kg)
 *                       * [ (b-1) (1 - Delta) q exp(x) + 1 + (b-1) DeltaM ]^(-b/(b-1))
 *   Mixed order    Vejnovic et al. (2008), TLDecPy key mo_vej, Eq. 33:
 *                  I = Im * alpha (2-l)^2 / (l-1) * exp(u - Z) / (1 - alpha exp(-Z))^2
 *                  with  u = (E/k)(1/Tm - 1/T),  Z = q (2/l - 1) exp(u) (1 - Delta)
 *                  and   l = 2 / (2 - alpha)   (Eq. 35, the relation TLDecPy uses).
 *   OTOR           Kitis and Vlachos (2013), Radiat. Meas. 48, 47-54, Eq. 31 and 37
 *                  (TLDecPy key otor_lw), with traps initially full (n0 = N):
 *                  I = s exp(-x) N R / [ (1-R)^2 (W^2 + W) ],     R = An/Am
 *                  W = W[exp(z)], z = 1/c - ln c + (s/beta)/(1-R) * J(T),  c = (1-R)/R,
 *                  J(T) = integral of exp(-E/kT') dT'  (Eq. 21).
 *                  Principal branch W0 for R < 1, second real branch W-1 for R > 1.
 *                  The curve is scaled to height Im at Tm; s/beta is fixed by the
 *                  maximum condition (see otorShape).
 *
 * SOURCES AND DIFFERENCES
 *   First, second and general order: "Kitis-type" forms (Kitis et al., 1998),
 *   Eq. 11, 16 and 22 of Romero-Nunez et al., "TLDecPy", Radiation
 *   Measurements 197 (2026) 107749; first order uses Randall-Wilkins instead.
 *   Mixed order: Vejnovic et al. (2008), Eq. 33 and 35 of the same paper.
 *   Because l = 2/(2-alpha) is an approximation, I(Tm) is only APPROXIMATELY
 *   Im for mixed order (as in TLDecPy). The fitted Im is then a scale factor
 *   that is close to, not exactly, the peak height.
 *   OTOR: the Lambert-W function is evaluated in logarithmic form (solving
 *   ln w + w = z), which is the same function without the overflow that
 *   exp(z) causes at high temperature (the reason TLDecPy also offers a
 *   Wright-omega variant). tl-tests.js cross-checks it against a direct
 *   solution of the OTOR rate equation (otorCrossCheck).
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;                       // Node / CommonJS
  } else {
    root.TL = root.TL || {};                    // Browser: attach to window.TL
    root.TL.models = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 1. Constants and settings
   * ------------------------------------------------------------------ */

  /** Boltzmann constant in eV per kelvin. */
  const BOLTZMANN_EV = 8.617333e-5;
  const K = BOLTZMANN_EV; // short alias used inside the equations

  /** The kinetic models. The one-character codes are used everywhere. */
  const ORDERS = {
    FIRST: '1', SECOND: '2', GENERAL: 'g', MIXED: 'm', OTOR: 'o',
    // Forms used by TLDecPy, kept so that results can be compared with the paper:
    FIRST_KITIS: 'k',    // first order, Kitis closed form (TLDecPy fo_ka)
    FIRST_WEIBULL: 'w',  // first order, Weibull surrogate (TLDecPy fo_wp)
    OTOR_TLDEC: 't',     // OTOR, TLDecPy's empirical Lambert-W form (otor_lw)
  };

  /** Display names for each order code. */
  const ORDER_NAMES = {
    '1': 'First', '2': 'Second', g: 'General', m: 'Mixed', o: 'OTOR',
    k: 'First (Kitis)', w: 'First (Weibull)', t: 'OTOR (TLDecPy)',
  };

  /** Longer menu texts for the order codes. */
  const ORDER_LABELS = {
    '1': 'First order (Randall-Wilkins)', '2': 'Second order', g: 'General order',
    m: 'Mixed order', o: 'OTOR (one trap, one recombination)',
    k: 'First order, Kitis form (TLDecPy fo_ka)',
    w: 'First order, Weibull surrogate (TLDecPy fo_wp)',
    t: 'OTOR, TLDecPy empirical form (otor_lw, R up to 0.95)',
  };

  /**
   * Above this value of x the exponential exp(x) overflows or the peak is
   * long over, so the intensity is returned as 0 instead of Infinity/NaN.
   */
  const MAX_EXPONENT = 300;

  /** A general-order peak with |b - 1| below this is treated as first order
   *  (the general-order formula divides by b - 1). */
  const B_EQUALS_ONE_TOLERANCE = 1e-4;

  /**
   * Hard limits that the equations need to stay valid. The user's own fit
   * bounds are always cut back to these. [min, max]; Infinity = no limit.
   *   0.1 <= E <= 5 eV   the range TLDecPy allows (Romero-Nunez et al. 2026,
   *                      section 2.4). Near the lower end (1 - 2kT/E) can turn
   *                      negative at high T; the peak functions then return 0
   *                      instead of NaN.
   *   b >= 1.001    keeps clear of the b = 1 singularity.
   *   0.001 <= alpha <= 0.99  keeps the mixed-order solver well defined.
   */
  const HARD_LIMITS = {
    E: [0.1, 5],
    b: [1.001, Infinity],
    a: [0.001, 0.99],
    R: [1e-4, 1e3],
  };

  /** Largest number of remembered OTOR shapes before the memory is emptied. */
  const L_MEMORY_LIMIT = 5000;

  /** Bisection steps and search floor (ln y) for the OTOR solver. */
  const OTOR_STEPS = 55;
  const OTOR_LN_Y_FLOOR = -600;

  /* ------------------------------------------------------------------ *
   * 2. Shared building blocks
   * ------------------------------------------------------------------ */

  /**
   * Compute the dimensionless terms that first, second and general order
   * all share (see the shorthand in the header comment).
   *
   * @param {number} Tm Peak temperature (K)
   * @param {number} E  Activation energy (eV)
   * @param {number} T  Temperature to evaluate (K)
   * @returns {{x:number, ex:number, q:number, c:number, z:number}|null}
   *          ex = exp(x), q = T^2/Tm^2, c = 1 - Delta, z = DeltaM.
   *          null when x is so large that the peak is effectively zero.
   */
  function sharedTerms(Tm, E, T) {
    const kT = K * T;
    const x = E / kT * (T - Tm) / Tm;
    if (x > MAX_EXPONENT) return null;
    return {
      x: x,
      ex: Math.exp(x),
      q: T * T / (Tm * Tm),
      c: 1 - 2 * kT / E,
      z: 2 * K * Tm / E,
    };
  }

  /** Return v when it is a finite number, otherwise 0. */
  function finiteOrZero(v) {
    return isFinite(v) ? v : 0;
  }

  /* ------------------------------------------------------------------ *
   * 3. The four peak equations
   *    Each takes plain numbers and returns the intensity at temperature T.
   * ------------------------------------------------------------------ */

  /**
   * First-order peak, Randall-Wilkins form. Parameters: Im, Tm, E.
   * s is eliminated with the maximum condition beta E/(k Tm^2) = s exp(-E/kTm),
   * and the temperature integral is exact: J(T) = T e^-x S(x) (see otorS).
   */
  function firstOrder(Im, Tm, E, T) {
    const xm = E / (K * Tm);
    const x = E / (K * T);
    const d = xm - x;
    if (d > MAX_EXPONENT) return 0;
    const integral = xm * (T / Tm) * Math.exp(d) * otorS(x);   // (s/beta) J(T)
    return finiteOrZero(Im * Math.exp(d + xm * otorS(xm) - integral));
  }

  /**
   * First-order peak, Kitis-type approximation (TLDecPy fo_ka, Eq. 11).
   * Not used for first-order peaks any more; kept because general order
   * falls back to it when b is almost 1, so that general order stays
   * self-consistent.
   */
  function firstOrderKitis(Im, Tm, E, T) {
    const t = sharedTerms(Tm, E, T);
    if (!t) return 0;
    return finiteOrZero(Im * Math.exp(1 + t.x - t.q * t.ex * t.c - t.z));
  }

  /** Second-order peak. Parameters: Im, Tm, E. */
  function secondOrder(Im, Tm, E, T) {
    const t = sharedTerms(Tm, E, T);
    if (!t) return 0;
    const d = t.q * t.c * t.ex + 1 + t.z;
    return finiteOrZero(4 * Im * t.ex / (d * d));
  }

  /**
   * General-order peak. Parameters: Im, Tm, E and the kinetic order b
   * (b = 1 is first order, b = 2 is second order, anything between is allowed).
   */
  function generalOrder(Im, Tm, E, b, T) {
    const t = sharedTerms(Tm, E, T);
    if (!t) return 0;
    if (Math.abs(b - 1) < B_EQUALS_ONE_TOLERANCE) {
      // b is (almost) 1: use the Kitis first-order form to avoid dividing by ~0.
      return finiteOrZero(Im * Math.exp(1 + t.x - t.q * t.ex * t.c - t.z));
    }
    const d = (b - 1) * t.c * t.q * t.ex + 1 + (b - 1) * t.z;
    return finiteOrZero(
      Im * Math.pow(b, b / (b - 1)) * t.ex * Math.pow(d, -b / (b - 1))
    );
  }

  /**
   * The auxiliary order l of the Vejnovic mixed-order form. TLDecPy (Eq. 35)
   * and this app use the approximation  l = 2 / (2 - alpha),  which depends
   * on alpha only. (The exact relation, Eq. 34, would also need Tm and E.)
   *
   * @param {number} alpha Competition parameter, 0 < alpha < 1
   * @returns {number} l, between 1 and 2
   */
  function mixedOrderL(alpha) {
    return 2 / (2 - alpha);
  }

  /**
   * Mixed-order peak (Vejnovic form, TLDecPy mo_vej). Parameters: Im, Tm, E
   * and alpha, where alpha near 0 behaves like first order and alpha near 1
   * like second order. Because l is approximate, the height at Tm is only
   * approximately Im.
   */
  function mixedOrder(Im, Tm, E, alpha, T) {
    const l = mixedOrderL(alpha);
    const u = E / K * (1 / Tm - 1 / T);
    const delta = 2 * K * T / E;
    const Z = T * T / (Tm * Tm) * (2 / l - 1) * Math.exp(u) * (1 - delta);
    if (!isFinite(Z)) return 0;
    const d = 1 - alpha * Math.exp(-Z);
    return finiteOrZero(
      Im * alpha * (2 - l) * (2 - l) / (l - 1) * Math.exp(u - Z) / (d * d)
    );
  }


  /* ------------------------------------------------------------------ *
   * 3b. OTOR (one trap, one recombination centre)
   * ------------------------------------------------------------------ */

  /**
   * g(y) = y^2 / (R + (1 - R) y): the glow intensity is proportional to
   * p(T) * g(y), with y the fraction of the initial trapped charge left.
   */
  function otorG(y, R) { return y * y / (R + (1 - R) * y); }

  /** Derivative g'(y) = y (2R + (1-R) y) / (R + (1-R) y)^2. */
  function otorGPrime(y, R) {
    const d = R + (1 - R) * y;
    return y * (2 * R + (1 - R) * y) / (d * d);
  }

  /**
   * F(y) = (1 - R) ln y - R (1/y - 1), written with L = ln y.
   * It rises steadily with y and is 0 at y = 1, which is what makes the
   * implicit OTOR equation  F(y) = -(s/beta) J(T)  safe to solve by bisection.
   */
  function otorF(L, R) { return (1 - R) * L - R * (Math.exp(-L) - 1); }

  /**
   * S(x) = 1 - x e^x E1(x), with x = E/kT. It is the factor in the exact
   * temperature integral  J(T) = T e^-x S(x).  e^x E1(x) is computed by a
   * series (x < 1) or a continued fraction (x >= 1), so nothing overflows.
   */
  function otorS(x) {
    let ex1;                                     // e^x * E1(x)
    if (x < 1) {
      let sum = 0, term = 1;
      for (let n = 1; n < 60; n++) {
        term *= -x / n;                          // (-x)^n / n!
        sum -= term / n;                         // adds (-1)^(n+1) x^n / (n n!)
        if (Math.abs(term) < 1e-17) break;
      }
      ex1 = Math.exp(x) * (-0.5772156649015329 - Math.log(x) + sum);
    } else {
      // Continued fraction (modified Lentz): E1(x) e^x = 1/(x+1-1/(x+3-4/(x+5-...)))
      let b = x + 1, c = 1e300, d = 1 / b, h = d;
      for (let i = 1; i < 200; i++) {
        const an = -i * i;
        b += 2;
        d = 1 / (an * d + b);
        c = b + an / c;
        const del = c * d;
        h *= del;
        if (Math.abs(del - 1) < 1e-15) break;
      }
      ex1 = h;
    }
    return 1 - x * ex1;
  }

  /**
   * Solve F(ln y) = -phi for y in (0, 1] by bisection on ln y.
   * Returns 0 when y would be smaller than exp(-600) (peak long over).
   */
  function otorSolveY(phi, R) {
    if (!(phi > 0)) return 1;
    let lo = OTOR_LN_Y_FLOOR, hi = 0;
    if (otorF(lo, R) > -phi) return 0;
    for (let i = 0; i < OTOR_STEPS; i++) {
      const mid = (lo + hi) / 2;
      if (otorF(mid, R) > -phi) hi = mid; else lo = mid;
    }
    return Math.exp((lo + hi) / 2);
  }

  const otorMemory = new Map();

  /**
   * Fix the hidden constant s/beta so the peak maximum is at Tm.
   * At the maximum:  (s/beta) e^(-E/kTm) g'(ym) = E/(k Tm^2)  and
   *                  F(ym) = -(s/beta) J(Tm).
   * Eliminating s/beta leaves one equation in ym, solved by bisection.
   *
   * @returns {{ym:number, gm:number, gpm:number, xm:number, sOverBeta:number}}
   */
  function otorShape(E, Tm, R) {
    const key = E + '|' + Tm + '|' + R;
    const known = otorMemory.get(key);
    if (known) return known;
    const xm = E / (K * Tm);
    const sm = otorS(xm);
    // h(L) = F + phi_m, with phi_m = xm S(xm) / g'(y): positive at y=1, negative for tiny y.
    const h = function (L) {
      const y = Math.exp(L);
      return otorF(L, R) + xm * sm / otorGPrime(y, R);
    };
    let lo = OTOR_LN_Y_FLOOR, hi = 0;
    for (let i = 0; i < 70; i++) {
      const mid = (lo + hi) / 2;
      if (h(mid) > 0) hi = mid; else lo = mid;
    }
    const ym = Math.exp((lo + hi) / 2);
    const out = {
      ym: ym,
      gm: otorG(ym, R),
      gpm: otorGPrime(ym, R),
      xm: xm,
      // s/beta = E e^xm / (k Tm^2 g'(ym)); can exceed double range only for absurd E, Tm.
      sOverBeta: E * Math.exp(xm) / (K * Tm * Tm * otorGPrime(ym, R)),
    };
    if (otorMemory.size > L_MEMORY_LIMIT) otorMemory.clear();
    otorMemory.set(key, out);
    return out;
  }

  /**
   * Principal branch of the Lambert function, W0(e^Z), for any real Z
   * (Z may be huge, where e^Z itself would overflow). With w = e^t it
   * solves  t + e^t = Z  by Newton's method started to the right of the
   * root, where this convex, rising function converges steadily.
   */
  function lambertW0OfExp(Z) {
    let t = Z > 1 ? Math.log(Z) : Z;
    for (let i = 0; i < 100; i++) {
      const et = Math.exp(t);
      const next = t - (t + et - Z) / (1 + et);
      if (Math.abs(next - t) <= 1e-15 * Math.max(1, Math.abs(next))) { t = next; break; }
      t = next;
    }
    return Math.exp(t);
  }

  /**
   * Second real branch, W-1(-e^L), for L <= -1 (the argument -e^L lies in
   * [-1/e, 0)). It solves  ln(-w) + w = L,  w <= -1,  by bisection.
   */
  function lambertWm1OfNegExp(L) {
    // Root lies near L - ln|L| for very negative L, so this bracket always holds it.
    let lo = L - Math.log(1 + Math.abs(L)) - 5, hi = -1;
    for (let i = 0; i < 100; i++) {
      const mid = (lo + hi) / 2;
      if (Math.log(-mid) + mid - L < 0) lo = mid; else hi = mid;   // the function rises with w
    }
    return (lo + hi) / 2;
  }

  /** Distance from R = 1 inside which the OTOR curve is interpolated (the formula divides by 1 - R). */
  const OTOR_R_GAP = 1e-3;

  /**
   * OTOR peak, Kitis-Vlachos Lambert-W form (TLDecPy otor_lw). Parameters:
   * Im, Tm, E and R = An/Am (retrapping over recombination). R near 0
   * behaves like first order, R = 1 like second order. Height Im at Tm.
   *
   * With n0 = N, w = W[e^z] and p = s exp(-E/kT):
   *     I = p N R / ((1-R)^2 (w^2 + w))
   * R < 1 uses W0, R > 1 uses W-1 (paper Eq. 31 and 37). Exactly at R = 1
   * the formula is 0/0, so the curve is interpolated between R = 1 -/+ 1e-3.
   */
  function otorOrder(Im, Tm, E, R, T) {
    if (Math.abs(R - 1) < OTOR_R_GAP) {
      const lo = 1 - OTOR_R_GAP, hi = 1 + OTOR_R_GAP;
      const t = (R - lo) / (hi - lo);
      return (1 - t) * otorLambert(Im, Tm, E, lo, T) + t * otorLambert(Im, Tm, E, hi, T);
    }
    return otorLambert(Im, Tm, E, R, T);
  }

  /** The Lambert-W evaluation itself (R not too close to 1). */
  function otorLambert(Im, Tm, E, R, T) {
    const sh = otorShape(E, Tm, R);
    const x = E / (K * T);
    // phi = (s/beta) J(T), computed without huge intermediate numbers.
    const phi = E / (K * Tm * Tm) * T * otorS(x) * Math.exp(sh.xm - x) / sh.gpm;
    const w0 = R / (1 - R);                       // = 1/c
    let w;
    if (R < 1) {
      w = lambertW0OfExp(Math.log(w0) + w0 + phi / (1 - R));
    } else {
      w = lambertWm1OfNegExp(Math.log(-w0) + w0 - phi / (R - 1));
      if (!isFinite(w)) return 0;
    }
    const raw = R / ((1 - R) * (1 - R) * (w * w + w));   // I / (p N)
    // Same quantity at Tm, with w taken from the solved ym:  w(Tm) = w0 / ym.
    const wm = w0 / sh.ym;
    const rawM = R / ((1 - R) * (1 - R) * (wm * wm + wm));
    return finiteOrZero(Im * Math.exp(sh.xm - x) * raw / rawM);
  }

  /**
   * Cross-check only (not used by the app): the same OTOR curve found
   * without the Lambert function, by solving the implicit equation for the
   * remaining trapped fraction y by bisection (valid for every R > 0).
   * tl-tests.js compares it with otorOrder and with a numerical integration
   * of the rate equation.
   */
  function otorCrossCheck(Im, Tm, E, R, T) {
    const sh = otorShape(E, Tm, R);
    const x = E / (K * T);
    const phi = E / (K * Tm * Tm) * T * otorS(x) * Math.exp(sh.xm - x) / sh.gpm;
    const y = otorSolveY(phi, R);
    if (y === 0) return 0;
    return finiteOrZero(Im * Math.exp(sh.xm - x) * otorG(y, R) / sh.gm);
  }

  /* ------------------------------------------------------------------ *
   * 4. Working with "peak" objects
   * ------------------------------------------------------------------ */

  /**
   * A peak, as used by the whole app.
   *
   * @typedef {Object} Peak
   * @property {boolean} enabled  Include this peak in the model and fit?
   * @property {'1'|'2'|'g'|'m'|'o'} order  Kinetic order code (see ORDERS)
   * @property {number} Im   Peak height (intensity units)
   * @property {number} Tm   Peak temperature (K)
   * @property {number} E    Activation energy (eV)
   * @property {number} b    General-order kinetic order (used when order = 'g')
   * @property {number} a    Mixed-order alpha (used when order = 'm')
   * @property {number} R    OTOR retrapping ratio An/Ar (used when order = 'o')
   * @property {Object<string,boolean>} vary    Which parameters the fit may change
   * @property {Object<string,number[]>} bounds [min, max] allowed for each parameter
   */

  /* ------------------------------------------------------------------ *
   * 4b. TLDecPy forms (for comparison with the paper)
   *
   * These three are NOT the exact physics. They reproduce what TLDecPy
   * (Romero-Nunez et al. 2026) evaluates, using its published documentation
   * (hideonparadise.github.io/TLDecPy, "reference/models"), so that the same
   * parameters give the same curve:
   *   fo_ka  Kitis closed form (also Eq. 11 of the paper).
   *   fo_wp  Weibull surrogate with a width tied to E and Tm.
   *   otor_lw  Lambert-W OTOR whose frequency factor carries an empirical
   *            correction, so the maximum sits only NEAR Tm (and for large R
   *            a few kelvin away), and R is limited to 0.95.
   * ------------------------------------------------------------------ */

  /**
   * Weibull first-order surrogate (TLDecPy fo_wp, Pagonis et al. 2001):
   *   width  omega = 2.52 k Tm^2 / (E + 2 k Tm),  scale b = 6.44 omega,
   *   x = (T - Tm)/b + 0.996,   I = 2.713 Im x^15 exp(-x^16)  for x > 0.
   * The constants are those of the TLDecPy source. I(Tm) = Im to 4 digits.
   */
  function firstOrderWeibull(Im, Tm, E, T) {
    const omega = 2.52 * K * Tm * Tm / (E + 2 * K * Tm);
    const x = (T - Tm) / (6.44 * omega) + 0.996;
    if (!(x > 0)) return 0;
    return finiteOrZero(2.713 * Im * Math.pow(x, 15) * Math.exp(-Math.pow(x, 16)));
  }

  /** Largest R of the TLDecPy OTOR form (it clamps R to this value). */
  const TLDEC_R_MAX = 0.95;

  /** The correction factor C_R = 1 - 1.05 R^1.26 of the TLDecPy OTOR form. */
  function tldecOtorCorrection(R) {
    return 1 - 1.05 * Math.pow(Math.min(Math.max(R, 1e-12), TLDEC_R_MAX), 1.26);
  }

  /**
   * s / beta of the TLDecPy OTOR form: Q = (E/(k Tm^2)) exp(E/kTm) / C_R.
   * (Its frequency factor is s = beta * Q, with beta in K/s.)
   */
  function tldecOtorQ(Tm, E, R) {
    return E * Math.exp(E / (K * Tm)) / (K * Tm * Tm * tldecOtorCorrection(R));
  }

  /**
   * OTOR peak in the form TLDecPy evaluates (otor_lw, branch R < 1):
   *   w0 = R/(1-R),  termR = w0 + ln(w0),  C_R = 1 - 1.05 R^1.26,
   *   Q = E e^(E/kTm) / (k Tm^2 C_R),   F(T) = T e^-x S(x)   (x = E/kT),
   *   Z(T) = termR + Q F(T),   W(T) = Lambert W of e^Z(T),
   *   I = Im exp(-(E/k)(1/T - 1/Tm)) (W(Tm) + W(Tm)^2) / (W(T) + W(T)^2).
   * R is limited to [1e-12, 0.95] as in TLDecPy. Only the R < 1 branch is
   * implemented; the R > 1 correction of TLDecPy is not documented well
   * enough to copy.
   */
  function otorTldec(Im, Tm, E, R, T) {
    R = Math.min(Math.max(R, 1e-12), TLDEC_R_MAX);
    const w0 = R / (1 - R);
    const termR = w0 + Math.log(w0);
    const Q = tldecOtorQ(Tm, E, R);
    const F = function (t) { const x = E / (K * t); return t * Math.exp(-x) * otorS(x); };
    const Wm = lambertW0OfExp(termR + Q * F(Tm));
    const W = lambertW0OfExp(termR + Q * F(T));
    return finiteOrZero(Im * Math.exp(-(E / K) * (1 / T - 1 / Tm)) * (Wm + Wm * Wm) / (W + W * W));
  }

  /**
   * Intensity of one peak at temperature T. Chooses the right equation from
   * peak.order.
   *
   * @param {Peak} peak
   * @param {number} T Temperature (K)
   * @returns {number}
   */
  function peakIntensity(peak, T) {
    switch (peak.order) {
      case ORDERS.FIRST:   return firstOrder(peak.Im, peak.Tm, peak.E, T);
      case ORDERS.SECOND:  return secondOrder(peak.Im, peak.Tm, peak.E, T);
      case ORDERS.MIXED:   return mixedOrder(peak.Im, peak.Tm, peak.E, peak.a, T);
      case ORDERS.OTOR:    return otorOrder(peak.Im, peak.Tm, peak.E, peak.R, T);
      case ORDERS.FIRST_KITIS:   return firstOrderKitis(peak.Im, peak.Tm, peak.E, T);
      case ORDERS.FIRST_WEIBULL: return firstOrderWeibull(peak.Im, peak.Tm, peak.E, T);
      case ORDERS.OTOR_TLDEC:    return otorTldec(peak.Im, peak.Tm, peak.E, peak.R, T);
      case ORDERS.GENERAL:
      default:             return generalOrder(peak.Im, peak.Tm, peak.E, peak.b, T);
    }
  }

  /**
   * Straight-line background under the peaks:
   *     B(T) = offset + slope * (T - Tref)
   * `offset` is the background at the reference temperature Tref (the middle
   * of the fit window, set when the fit starts) and `slope` is in intensity
   * per kelvin. A disabled or missing background is 0 everywhere. TLDecPy
   * (Eq. 1) also adds a background term but does not print its exact form;
   * a straight line is what its x005 benchmark describes.
   *
   * @param {Background|null|undefined} background
   * @param {number} T Temperature (K)
   */
  function backgroundAt(background, T) {
    if (!background || !background.enabled) return 0;
    return background.offset + background.slope * (T - background.Tref);
  }

  /**
   * A new (disabled) background object. `ready` turns false whenever the
   * start values must be worked out again from the data (see fit.initBackground).
   *
   * @typedef {Object} Background
   * @property {boolean} enabled
   * @property {number} offset  Background at Tref (intensity units)
   * @property {number} slope   Intensity per kelvin
   * @property {number} Tref    Reference temperature (K)
   * @property {boolean} ready  Start values and bounds have been set from the data
   * @property {{offset:boolean, slope:boolean}} vary
   * @property {{offset:number[], slope:number[]}} bounds
   * @returns {Background}
   */
  function createBackground() {
    return {
      enabled: false, offset: 0, slope: 0, Tref: 400, ready: false,
      vary: { offset: true, slope: true },
      bounds: { offset: [-1, 1], slope: [-1, 1] },
    };
  }

  /**
   * Sum of the intensities of several peaks at temperature T, plus the
   * optional background. This is the model curve that is compared with the
   * measured glow curve.
   *
   * @param {Peak[]} peaks Peaks to add up (filter out disabled ones first)
   * @param {number} T Temperature (K)
   * @param {Background} [background] Optional straight-line background
   */
  function sumPeaks(peaks, T, background) {
    let total = backgroundAt(background, T);
    for (let i = 0; i < peaks.length; i++) total += peakIntensity(peaks[i], T);
    return total;
  }

  /**
   * Names of the parameters the fit may change for a given order:
   * always Im, Tm, E, plus b (general), alpha "a" (mixed) or R (OTOR).
   *
   * @param {string} order Order code
   * @returns {string[]}
   */
  function fitParameterNames(order) {
    const names = ['Im', 'Tm', 'E'];
    if (order === ORDERS.GENERAL) names.push('b');
    if (order === ORDERS.MIXED) names.push('a');
    if (order === ORDERS.OTOR || order === ORDERS.OTOR_TLDEC) names.push('R');
    return names;
  }

  /**
   * Cut a [min, max] bound pair back to the hard limits that the equations
   * need (HARD_LIMITS). Returns a new array; the input is not changed.
   *
   * @param {string} name Parameter name ('Im', 'Tm', 'E', 'b', 'a' or 'R')
   * @param {number[]} bounds [min, max]
   * @param {string} [order] Order code; only the TLDecPy OTOR form has its own R limits
   * @returns {number[]}
   */
  function applyHardLimits(name, bounds, order) {
    // The TLDecPy OTOR form works with R from 1e-12 up to 0.95 (it clamps R itself).
    const limit = (name === 'R' && order === ORDERS.OTOR_TLDEC) ? [1e-12, TLDEC_R_MAX] : HARD_LIMITS[name];
    if (!limit) return bounds.slice();
    return [Math.max(bounds[0], limit[0]), Math.min(bounds[1], limit[1])];
  }

  /**
   * Build a new peak with sensible starting values and bounds.
   *
   * @param {string} order Order code
   * @param {{Tm?:number, Im?:number, E?:number, b?:number}} [guess]
   *        Starting values. Anything missing gets a default
   *        (Im = half the data maximum, Tm = middle of the data, E = 1 eV, b = 1.5).
   *        When Tm is supplied (for example from peak detection) its bounds
   *        are +/-40 K around it; otherwise they span the whole data range.
   * @param {{yMax:number, tMin:number, tMax:number}} range
   *        Data maximum intensity and temperature span.
   * @returns {Peak}
   */
  function createPeak(order, guess, range) {
    guess = guess || {};
    const tm = guess.Tm || (range.tMin + range.tMax) / 2;
    return {
      enabled: true,
      order: order,
      Im: guess.Im || range.yMax * 0.5,
      Tm: tm,
      E: guess.E || 1,
      b: guess.b || 1.5,
      a: 0.5,
      R: 0.1,
      vary: { Im: true, Tm: true, E: true, b: true, a: true, R: true },
      bounds: {
        Im: [0, range.yMax * 5],
        Tm: guess.Tm
          ? [Math.max(range.tMin, tm - 40), Math.min(range.tMax, tm + 40)]
          : [range.tMin, range.tMax],
        E: [0.2, 3],
        b: [1.001, 2.5],
        a: [0.001, 0.99],
        R: order === ORDERS.OTOR_TLDEC ? [1e-6, 0.9] : [0.001, 10],
      },
    };
  }

  /**
   * Effective kinetic order used in the derived quantities:
   * 2 for second order, b for general order, 1 otherwise
   * (mixed and OTOR have no single order, so 1 is returned and callers
   * should treat those peaks separately).
   *
   * @param {Peak} peak
   */
  function kineticOrder(peak) {
    if (peak.order === ORDERS.SECOND) return 2;
    if (peak.order === ORDERS.GENERAL) return peak.b;
    return 1;
  }

  /**
   * Effective frequency factor s' (in 1/s) from the peak-maximum condition
   * of general-order kinetics:
   *     s' = beta * E / (k Tm^2) * exp(E / k Tm) / (1 + (b - 1) * 2 k Tm / E)
   * For first order this is the ordinary frequency factor s.
   * For b not equal to 1 it is s'' * n0^(b-1) (see tl-fit.js, derivedQuantities).
   * Mixed order: not defined, NaN. OTOR: the true s of the model with full
   * traps, s = (s/beta) * beta, found while fixing the peak maximum.
   *
   * @param {Peak} peak
   * @param {number} beta Heating rate (K/s)
   */
  function frequencyFactorPrime(peak, beta) {
    if (peak.order === ORDERS.MIXED) return NaN;
    if (peak.order === ORDERS.OTOR) return beta * otorShape(peak.E, peak.Tm, peak.R).sOverBeta;
    if (peak.order === ORDERS.OTOR_TLDEC) return beta * tldecOtorQ(peak.Tm, peak.E, peak.R);
    const b = kineticOrder(peak);
    const Tm = peak.Tm;
    const deltaM = 2 * K * Tm / peak.E;
    return beta * peak.E / (K * Tm * Tm) * Math.exp(peak.E / (K * Tm)) / (1 + (b - 1) * deltaM);
  }

  return {
    BOLTZMANN_EV: BOLTZMANN_EV,
    ORDERS: ORDERS,
    ORDER_NAMES: ORDER_NAMES,
    ORDER_LABELS: ORDER_LABELS,
    HARD_LIMITS: HARD_LIMITS,
    firstOrder: firstOrder,
    firstOrderKitis: firstOrderKitis,
    secondOrder: secondOrder,
    generalOrder: generalOrder,
    mixedOrder: mixedOrder,
    mixedOrderL: mixedOrderL,
    otorOrder: otorOrder,
    otorTldec: otorTldec,
    firstOrderWeibull: firstOrderWeibull,
    tldecOtorQ: tldecOtorQ,
    otorCrossCheck: otorCrossCheck,
    otorShape: otorShape,
    otorS: otorS,
    peakIntensity: peakIntensity,
    sumPeaks: sumPeaks,
    backgroundAt: backgroundAt,
    createBackground: createBackground,
    fitParameterNames: fitParameterNames,
    applyHardLimits: applyHardLimits,
    createPeak: createPeak,
    kineticOrder: kineticOrder,
    frequencyFactorPrime: frequencyFactorPrime,
  };
});
