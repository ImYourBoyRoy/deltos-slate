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

/**
 * Put already sanitized markup into `target` with its own styles intact.
 *
 * The same nonce makes the browser drop `<style>` elements and `style="…"` attributes that arrive as
 * markup, which turns a Mermaid drawing into black boxes. The markup is parsed in an inert document,
 * its `<style>` elements get the page nonce, and its style attributes are applied through the CSSOM,
 * which the policy allows. This only styles markup the caller has sanitized; it runs no script.
 */
export function setStyledMarkup(target: Element, markup: string, nonce = pageCspNonce()) {
  const holder = document.implementation.createHTMLDocument('').createElement('div');
  holder.innerHTML = markup;
  if (nonce) {
    for (const style of holder.querySelectorAll('style')) style.setAttribute('nonce', nonce);
  }
  const inline = [...holder.querySelectorAll<HTMLElement | SVGElement>('[style]')].map(
    (element) => [element, element.getAttribute('style') ?? ''] as const,
  );
  target.replaceChildren(...holder.childNodes);
  for (const [element, css] of inline) element.style.cssText = css;
}
