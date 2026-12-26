// Ambient globals that the app/fixtures install on `window` and that the browser-driven
// acceptance scripts read inside `page.evaluate` callbacks. Typed loosely on purpose.
interface Window {
  reviewFixture?: any;
  /** Import commands seen by scripts/convert_browser.mjs. */
  convertCalls?: any;
  placesCalls?: any;
  blockDragResult?: any;
  mountMediaFixture?: any;
}
// Split view gates: pane-position probe + simulated settings (scripts/fixtures/split-probe.ts),
// the in-page latency probe and the optional pointer-event debug log of scripts/split_browser.mjs.
interface Window {
  __splitGate?: any;
  __latency?: any;
  __log?: any;
}
