# TL Glow-Curve Fitter - source guide

A browser app that fits thermoluminescence glow curves with several peaks
(first, second, general, mixed order and OTOR, plus the three TLDecPy shapes), with an optional straight-line
background, Poisson weights, robust loss and parameter uncertainties. No libraries, no build step.

## Files

| File | What it is | Depends on |
|---|---|---|
| `TLGlowFitting.html` | Page structure; every block is commented | all files below |
| `tl-fitter.css` | Look and layout; colours are tokens in `:root` | - |
| `tl-models.js` | **Physics**: the four peak equations, peak objects, limits, s' | - |
| `tl-fit.js` | **Numerics**: file parsing, linear solver, Levenberg-Marquardt, fitting, peak detection, areas, n0, s'', CSV, sample data | tl-models.js |
| `tl-worker.js` | Runs a fit in a background thread so the progress bar moves and Stop works | tl-models.js, tl-fit.js |
| `tl-plot.js` | Canvas drawing of data, fit, peaks, residuals | - |
| `tl-app.js` | Glue: reads the page, keeps state, calls the modules, draws results | the three above |
| `tl-tests.js`, `tests.html` | Self-checks (browser or Node) | tl-models.js, tl-fit.js |
| `benchmark-refglow.js`, `data/refglow001|002|005|009.csv` | Comparison with the TLDecPy paper on the four Refglow curves (Node) | tl-models.js, tl-fit.js |

`tl-models.js` and `tl-fit.js` never touch the page, so you can read, test or
reuse them in Node or another web page. Load order in the HTML:
models, fit, plot, app.

## Data flow

    text/file --parseGlowCurve--> data [[T_K, I], ...]
    data --detectPeaks--> guesses --createPeak--> peak objects
    peak objects + data --fitPeaks (Levenberg-Marquardt)--> updated peaks + stats
    peak --peakIntensity(T)--> curve for plot and CSV
    peak --integratePeak--> area --derivedQuantities--> n0, s', s''

## Peak object

`{ enabled, order, Im, Tm, E, b, a, vary:{...}, bounds:{...} }`
`order` is `'1'`, `'2'`, `'g'`, `'m'` or `'o'`. `b` is the general-order kinetic order,
`a` is alpha for mixed order, `R` is the OTOR retrapping ratio An/Ar. `vary` says which parameters the fit may change;
`bounds` are `[min, max]` per parameter. Hard limits: E >= 0.2 eV, b >= 1.001,
0.001 <= alpha <= 0.99, 1e-4 <= R <= 1e3.

## Equations

With k = 8.617333e-5 eV/K, x = (E/kT)(T-Tm)/Tm, D = 2kT/E, DM = 2kTm/E, q = T^2/Tm^2
(Kitis-type forms, as in TLDecPy, Romero-Nunez et al., Radiat. Meas. 197 (2026) 107749):

- **First order, Randall-Wilkins** (TLDecPy fo_rq / fo_rb family): with xm = E/kTm, x = E/kT and S(x) = 1 - x e^x E1(x),
  I = Im exp(xm - x) exp( xm S(xm) - xm (T/Tm) exp(xm - x) S(x) ). The temperature integral is exact (E1 is evaluated by
  series / continued fraction), s is eliminated by beta E/(k Tm^2) = s exp(-E/kTm). The Kitis-type first-order form (fo_ka,
  Eq. 11) is kept only inside general order for b -> 1 (`firstOrderKitis`). The two differ by less than 1 % of Im.
- **Second order, Kitis** (so_ks, Eq. 16): I = 4 Im e^x / [q(1-D)e^x + 1 + DM]^2, with x = (E/kT)(T-Tm)/Tm, D = 2kT/E,
  DM = 2kTm/E, q = T^2/Tm^2.
- **General order, Kitis** (go_kg, Eq. 22): I = Im b^(b/(b-1)) e^x [(b-1)(1-D) q e^x + 1 + (b-1)DM]^(-b/(b-1)); first order (Kitis form)
  is used if |b-1| < 1e-4.
- **Mixed order, Vejnovic** (mo_vej, Eq. 33 and 35): I = Im alpha (2-l)^2/(l-1) exp(u-Z) / (1 - alpha exp(-Z))^2,
  u = (E/k)(1/Tm - 1/T), Z = q (2/l - 1) e^u (1-D), **l = 2/(2-alpha)** exactly as TLDecPy computes it.
  *Consequence:* because l is an approximation, Im is a scale factor, not exactly the peak height, and the maximum can sit a
  little away from Tm. For E = 1.1 eV, Tm = 450 K the height is 0.79 Im (alpha = 0.001), 0.89 Im (alpha = 0.5) and 1.07 Im
  (alpha = 0.99), and the maximum is within about 1 K of Tm. This is the behaviour of TLDecPy's mo_vej; fitted Im values
  are comparable with TLDecPy, not with the true peak height.
- **OTOR, Kitis-Vlachos Lambert-W** (otor_lw; Kitis and Vlachos 2013, Radiat. Meas. 48, 47-54, Eq. 14-21, 31, 37), traps initially
  full (n0 = N), R = An/Am, c = (1-R)/R:
  I = s e^-x N R / [(1-R)^2 (W^2 + W)], W = W[e^z], z = 1/c - ln c + (s/beta)/(1-R) J(T), J(T) = integral of e^(-E/kT') dT'
  (exactly T e^-x S(x)). R < 1 uses the principal branch W0, R > 1 the second real branch W-1 (as the paper says).
  The curve is scaled to height Im at Tm and s/beta is fixed by the maximum condition (`otorShape`). W is evaluated in logarithmic form
  (solving ln w + w = z), so e^z never overflows. Exactly at R = 1 the formula is 0/0, so the curve is interpolated between R = 1 -/+ 0.001.
  R -> 0 gives first order and R = 1 second order (within 1 % of Im). `otorCrossCheck` solves the same rate equation
  without the Lambert function (by bisection) and the tests compare both, plus a Runge-Kutta integration of the rate equation.
  s' for OTOR is the model's own s (full traps); s'' is not defined.

Derived values: s' = beta E/(k Tm^2) exp(E/kTm) / (1 + (b-1) 2kTm/E);
n0 = calibration x area (divided by beta if intensity is per second); s'' = s'/n0^(b-1).
Without a calibration these are relative. Mixed order has no s' or s''.
FOM = 100 sum|y-fit| / sum(fit); R2 = 1 - SSE/SST.

## Fitting methods

Choose under **Fit > Method**.

- **Fast (local):** Levenberg-Marquardt from the current parameter values. Takes a fraction of a second for a few peaks. The
  result depends on the start; it can end in a wrong local minimum.
- **Global search + refine:** differential evolution (Storn and Price 1997, best/1/bin, F drawn from 0.5-1 each generation, CR = 0.7,
  population 10 x parameters limited to 30-200, fixed seed so a run can be repeated) searches inside the **min/max bounds** of every
  varied parameter, starting from random points plus your current values; then Levenberg-Marquardt polishes the best point. It stops after 300 generations, when the
  best value stops improving (30 generations) or when you press **Stop** (the best values so far are kept). Every varied parameter needs a
  finite min and max, and narrow, sensible bounds make it faster and more reliable. Cost: thousands of curve evaluations, so a few seconds for 3 first-order peaks and
  minutes for nine OTOR peaks.
- Both run in a Web Worker (`tl-worker.js`) with a progress bar (global search = first 80 %, refinement = last 20 %). If the browser cannot start a worker
  (some block them for pages opened straight from disk) the fit runs on the page itself: it still works, but there is no live progress and a global fit can freeze the page until it ends.
- The "best FOM" shown during the global search is the FOM of the candidate with the lowest sum of squares, which is what is being minimised; it can differ slightly from the lowest FOM.

## What v29 adds

- **Straight-line background** (Fit > Fit options): B(T) = offset + slope (T - Tref), Tref = centre of the fit window. Start values come from the ends of the window; both
  parameters are fitted with the peaks. TLDecPy states that it fits a linear background but gives no formula, so this form is my choice.
- **Weights**: none (default) or Poisson, weight 1/sqrt(max(y, 1)) on each residual.
- **Robust loss** (TLDecPy Eqs. 67-69): linear, soft_l1, huber, cauchy. The optimiser minimises the sum of rho(residual) exactly (via residuals sign(z) sqrt(2 rho(z))).
  The scale delta is chosen automatically = multiplier x noise level (noise = 1.4826 MAD of second differences / sqrt 6); multipliers huber 1.345, soft_l1 1.5, cauchy 2.385 are my choices, the paper gives none. Type your own delta to override.
- **FOM** is now divided by the **measured** data (TLDecPy Eq. 3, default). The older definition (divided by the fit) is still selectable. R2, AIC, BIC and reduced chi-square are shown from the plain residuals.
- **Uncertainties** (TLDecPy Eqs. 75-77): covariance (J'J)^-1 s2, s2 = SSE/(n-p). A dash means the matrix is singular (peaks not separable). A parameter on its bound is flagged.
- **E limits** are now 0.1-5 eV.
- **Three TLDecPy shapes**: `First (Kitis)` = fo_ka, `First (Weibull)` = fo_wp (formula from the TLDecPy source documentation), `OTOR (TLDecPy)` = otor_lw, an empirical approximation of the Lambert-W solution with a correction C_R and R limited to 0.95.
  The default shapes stay the exact ones (Randall-Wilkins, exact OTOR).

## Benchmark against the TLDecPy paper

`node benchmark-refglow.js` (about 1 minute; `--global` also runs global searches for x001/x002). Output of this version:

| Curve | Model | FOM here | FOM paper | Parameters |
|---|---|---|---|---|
| x001 (1 peak) | Kitis fo_ka | 0.0045 % | 0.0045 % | E, Tm, Im, s match the paper's fit column to 4-5 digits |
| x001 | exact Randall-Wilkins | 0.0100 % | - | E 1.1822 vs 1.1825 |
| x002 (4 peaks) | Kitis fo_ka | 0.0099 % | 0.0099 % | all four peaks match to 4 digits |
| x002 | exact Randall-Wilkins | 0.0100 % | - | E within 0.0002 eV |
| x005 (5 peaks) | Weibull fo_wp + background | 0.978 % | 0.9924 % | P2-P5 close (E within 0.007 eV, except P5 0.004); **P1 differs (E 1.154 vs 1.237)**, a weak low-T peak |
| x005 | exact RW + background | 1.100 % | - | E up to 0.05-0.1 eV below the paper |
| x005 | exact RW, no background | 1.197 % | - | as above |
| x009 (9 peaks) | paper Table 15 parameters in the TLDecPy otor_lw form | 0.7865 % | 0.7861 % | reproduces the paper's number |
| x009 | same parameters in the exact OTOR | 3.69 % | - | the paper's OTOR is an empirical approximation, not the exact model |
| x009 | local fit, otor_lw, R <= 0.9 | 0.7808 % | 0.7861 % | P3 sits on the R bound; P5, P6, P8 differ (overlapping peaks are not unique) |

Reading: the x001/x002 reference curves are the Kitis form, and this app reproduces them. The earlier unexplained 3.7 % gap for x009 was the paper's empirical OTOR form.
The reference column of Table 14 (x005) defines s differently (4.4-5 times the formula value used here), so compare E, Tm and Im, not s, for that table.

## Numerical accuracy

Double precision is used throughout. The kernel S(x) = 1 - x e^x E1(x) was compared with a 40-digit mpmath reference for x = 0.5 ... 200: largest relative error 7.5e-14 (the paper's own approximation: 1.9e-13). No arbitrary-precision library is used
(it would be 100-1000 times slower and has no E1 or Lambert W). The reference values are in the tests.

## How to validate

1. **Self-checks**: open `tests.html` or run `node tl-tests.js` (94 checks: height at Tm,
   limits between orders, solver, parsing, recovery of synthetic peaks, formulas for s', n0, s'',
   background, weights, robust loss with the paper's outlier test, TLDecPy forms, uncertainties, S(x) accuracy).
2. **By hand**: in the browser console, `TL.models.peakIntensity({order:'1',Im:1000,Tm:450,E:1.1}, 450)` returns 1000.
3. **Against another tool**: export the CSV, load the same curve in TLDecPy or Refglow and compare Tm, E, FOM.
   The tests prove the code matches the formulas, not that the model suits your material.

## Reuse

Node: `const m = require('./tl-models.js'); const f = require('./tl-fit.js');`
Browser: `TL.models`, `TL.fit`, `TL.plot` after the script tags.
Add a model: add a function in tl-models.js, register it in `peakIntensity`, `ORDERS` and the
`<select>` in the HTML, then add a test.

## Known limits

Background is a straight line only (no exponential or polynomial). The TLDecPy otor_lw branch for R > 1 is not implemented; TLDecPy itself advises R <= 0.90. Uncertainties are asymptotic (linearised) and unreliable for strongly overlapping peaks. The global search is differential evolution only (TLDecPy also offers particle swarm). OTOR assumes full traps at the start (n0 = N), as TLDecPy and Kitis-Vlachos do; the Wright-omega backend (otor_wo) is not implemented separately; the logarithmic evaluation of W covers the same overflow problem. Other TLDecPy variants (fo_rq vs fo_rb backends, surrogates, mo_kitis, mo_quad) are not implemented.
