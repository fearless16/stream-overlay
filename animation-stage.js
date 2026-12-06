/* One FIFO for celebratory animations. Chat/score updates continue normally. */
(function () {
  'use strict';
  if (window.AnimationStage) return;
  const pending = [];
  let active = null;
  let timer = 0;
  let draining = false;
  const stats = { started: 0, completed: 0, failed: 0, rejected: 0, cancelled: 0 };
  const blocked = () => document.getElementById('brb-overlay')?.classList.contains('active');
  function emit(type, extra) {
    document.dispatchEvent(new CustomEvent('animation-stage', {
      detail: { type, kind: active?.kind || null, queued: pending.length, ...extra },
    }));
  }
  function finish(reason) {
    if (!active) return;
    clearTimeout(timer);
    timer = 0;
    const job = active;
    try { job.cleanup?.(); } catch (err) { console.error('[AnimationStage] cleanup', err); }
    active = null;
    if (reason === 'complete') stats.completed++;
    else if (reason === 'error' || reason === 'start-timeout') stats.failed++;
    else stats.cancelled++;
    emit('end', { kind: job.kind, reason });
    drain();
  }
  function drain() {
    if (active || draining || blocked()) return;
    draining = true;
    try {
      while (!active && pending.length && !blocked()) {
        active = pending.shift();
        const job = active;
        stats.started++;
        emit('start');
        if (active !== job) continue;
        try {
          const result = job.run();
          if (result && typeof result.then === 'function') {
            // Preserve FIFO while a job checks asynchronous prerequisites. Its
            // animation duration begins only when ready, never during the check.
            if (active === job) {
              job.cleanup = () => job.onCancel?.('stage-release');
              timer = setTimeout(() => { if (active === job) finish('start-timeout'); }, 2000);
            }
            Promise.resolve(result).then(cleanup => ready(job, cleanup)).catch(err => failed(job, err));
          } else ready(job, result);
        } catch (err) {
          failed(job, err);
        }
      }
    } finally { draining = false; }
  }
  function ready(job, cleanup) {
    if (active !== job) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }
    clearTimeout(timer);
    job.cleanup = typeof cleanup === 'function' ? cleanup : null;
    if (cleanup === false) { finish('skipped'); return; }
    // A deadline also releases the stage if a legacy animation fails to finish.
    timer = setTimeout(() => { if (active === job) finish('complete'); }, job.duration);
  }
  function failed(job, err) {
    console.error('[AnimationStage] animation failed', job.kind, err);
    if (active === job) finish('error');
  }
  window.AnimationStage = {
    enqueue(kind, run, duration, onCancel = null) {
      if (typeof run !== 'function' || !Number.isFinite(duration) || duration < 1) return false;
      if (pending.length >= 1024) {
        stats.rejected++;
        console.error('[AnimationStage] Queue full; rejected:', kind);
        emit('error', { reason: 'queue-full', rejectedKind: kind });
        return false;
      }
      pending.push({ kind, run, duration: Math.min(60000, duration), cleanup: null, onCancel });
      emit('queued', { added: kind });
      drain();
      return true;
    },
    cancelAll(reason = 'operator') {
      const removed = pending.splice(0);
      for (const job of removed) notifyCancelled(job, reason);
      finish(reason);
      emit('cancel-all', { reason });
    },
    cancelKind(kind, reason = 'operator') {
      for (let i = pending.length - 1; i >= 0; i--) {
        if (pending[i].kind === kind) notifyCancelled(pending.splice(i, 1)[0], reason);
      }
      if (active?.kind === kind) finish(reason);
    },
    isBusy() { return !!active; },
    status() {
      return { health: stats.failed || stats.rejected ? 'warning' : blocked() ? 'paused' : 'healthy',
        active: active?.kind || null, queued: pending.length, stats: { ...stats } };
    },
  };
  function notifyCancelled(job, reason) {
    stats.cancelled++;
    try { job.onCancel?.(reason); } catch (err) { console.error('[AnimationStage] cancellation', err); }
    emit('cancelled', { kind: job.kind, reason });
  }
  const brb = document.getElementById('brb-overlay');
  if (brb) new MutationObserver(() => {
    if (blocked()) finish('brb');
    else drain();
  }).observe(brb, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') window.AnimationStage.cancelAll('operator-escape');
  });
  window.addEventListener('pagehide', () => window.AnimationStage.cancelAll('pagehide'));
})();
