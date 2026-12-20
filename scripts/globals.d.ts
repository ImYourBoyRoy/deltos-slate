// Ambient globals that the app/fixtures install on `window` and that the browser-driven
// acceptance scripts read inside `page.evaluate` callbacks. Typed loosely on purpose.
interface Window {
  reviewFixture?: any;
  blockDragResult?: any;
  mountMediaFixture?: any;
}
