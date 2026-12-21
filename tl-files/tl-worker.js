/**
 * tl-worker.js  -  Runs a fit in a background thread (Web Worker)
 * ================================================================
 *
 * WHY IT EXISTS
 *   A global fit can take many seconds. On the page's own thread it would
 *   freeze the whole page, and no progress bar could move. Here the fit runs
 *   in a separate thread and sends short progress messages back.
 *
 * MESSAGES
 *   page -> worker   { data, peaks, range, method, global, background,
 *                      weights, loss, lossScale, fomBasis }
 *                    peaks and background are plain copies of the page's objects.
 *   worker -> page   { type: 'progress', phase, step, steps, fom, peaks, background }
 *                    { type: 'done', result, peaks, background }
 *                    { type: 'error', message }
 *   `peaks` (and `background`) always hold the best values so far, so the
 *   page can redraw the curve while the fit runs.
 *
 * STOPPING
 *   A busy worker cannot read messages, so the page stops a fit by
 *   terminating the worker and keeping the last progress message's peaks.
 *
 * NEEDS
 *   tl-models.js and tl-fit.js in the same folder (loaded with importScripts).
 */
'use strict';
importScripts('tl-models.js', 'tl-fit.js');

/** Send progress at most this often (milliseconds), so the page is not flooded. */
const PROGRESS_INTERVAL_MS = 80;

self.onmessage = function (event) {
  const job = event.data;
  let lastSent = 0;
  try {
    const result = self.TL.fit.fitPeaks({
      data: job.data,
      peaks: job.peaks,
      range: job.range,
      method: job.method,
      global: job.global,
      background: job.background,
      weights: job.weights,
      loss: job.loss,
      lossScale: job.lossScale,
      fomBasis: job.fomBasis,
      onProgress: function (info) {
        const now = Date.now();
        if (now - lastSent >= PROGRESS_INTERVAL_MS) {
          lastSent = now;
          self.postMessage({ type: 'progress', phase: info.phase, step: info.step, steps: info.steps,
                             fom: info.fom, peaks: job.peaks, background: job.background });
        }
        return true;
      },
    });
    self.postMessage({ type: 'done', result: result, peaks: job.peaks, background: job.background });
  } catch (e) {
    self.postMessage({ type: 'error', message: String(e && e.message || e) });
  }
};
