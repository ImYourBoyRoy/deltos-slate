/**
 * Phone status line: a message is news for a few seconds, then the chrome goes
 * quiet again. App.svelte keeps rendering `.status-message` as before (it is
 * also the polite live region); this marks its `.status-bar` with `data-fresh`
 * while a *new* message is current, and mobile-shell.css floats it as a
 * snackbar only then. Desktop CSS never reads the attribute.
 *
 * The element appears after the app mounts, so a one-shot observer on the body
 * waits for it and then watches only the element itself.
 */
export const STATUS_FRESH_MS = 5000;

/** State echoes ("Editing Markdown…") rather than news: they never earn a snackbar. */
const CHATTER = /^(Ready|Editing Markdown…|Rendered from the current source|Visual editing enabled|Reading view restored|Selected the block in the Markdown source editor|Selected containing Markdown block)$/;

export function watchStatusMessages(doc: Document = document, freshMs = STATUS_FRESH_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inner: MutationObserver | undefined;
  let lastText: string | undefined;

  const attach = (message: Element): void => {
    const bar = message.closest('.status-bar');
    if (!bar) return;
    lastText = message.textContent ?? '';
    inner = new MutationObserver(() => {
      const text = message.textContent ?? '';
      if (text === lastText) return;
      lastText = text;
      if (!text.trim() || CHATTER.test(text.trim())) {
        bar.removeAttribute('data-fresh');
        return;
      }
      bar.setAttribute('data-fresh', '');
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => bar.removeAttribute('data-fresh'), freshMs);
    });
    inner.observe(message, { childList: true, characterData: true, subtree: true });
  };

  let outer: MutationObserver | undefined;
  const existing = doc.querySelector('.status-message');
  if (existing) {
    attach(existing);
  } else {
    outer = new MutationObserver(() => {
      const found = doc.querySelector('.status-message');
      if (!found) return;
      outer?.disconnect();
      outer = undefined;
      attach(found);
    });
    outer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true });
  }

  return () => {
    outer?.disconnect();
    inner?.disconnect();
    if (timer !== undefined) clearTimeout(timer);
  };
}
