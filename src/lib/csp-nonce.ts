/**
 * The CSP nonce the host injected into this page, or '' when there is none.
 *
 * Tauri adds a `nonce-…` source to `style-src` in packaged builds, and a nonce makes the browser ignore
 * `'unsafe-inline'`. Libraries that inject a `<style>` element at runtime (CodeMirror's base theme)
 * must stamp that nonce on it or the stylesheet is blocked and the editor loses its layout (on Android
 * the Raw view could not scroll at all). The attribute is hidden from the DOM but `HTMLElement.nonce`
 * still reports it on the elements the host stamped.
 */
export function pageCspNonce(root: ParentNode = document): string {
  for (const element of root.querySelectorAll<HTMLElement>('style, script')) {
    if (element.nonce) return element.nonce;
  }
  return '';
}
