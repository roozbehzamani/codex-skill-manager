export function pauseControl(signal, onPaused) {
  let gate;
  let interrupt;
  let pausedAt;
  let pausedMs = 0;
  signal.addEventListener('abort', () => gate?.resolve(), { once: true });
  return {
    get requested() { return Boolean(gate); },
    get pausedMs() { return pausedMs + (pausedAt ? Date.now() - pausedAt : 0); },
    pause() {
      gate = Promise.withResolvers();
      interrupt?.();
    },
    resume() {
      const previous = gate;
      if (pausedAt) pausedMs += Date.now() - pausedAt;
      pausedAt = null;
      gate = null;
      previous?.resolve();
    },
    onInterrupt(handler) {
      interrupt = handler;
      if (gate) handler();
      return () => { if (interrupt === handler) interrupt = null; };
    },
    async checkpoint() {
      signal.throwIfAborted();
      while (gate) {
        pausedAt ||= Date.now();
        onPaused();
        await gate.promise;
        signal.throwIfAborted();
      }
    },
  };
}
