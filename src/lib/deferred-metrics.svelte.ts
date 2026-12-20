import {
  DEFERRED_METRICS_DELAY_MS,
  IMMEDIATE_METRICS_MAX_CHARS,
  documentMetrics,
  type DocumentMetrics,
} from './document-metrics';

type Cancel = () => void;

function scheduleIdle(callback: () => void): Cancel {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(callback, { timeout: 500 });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(callback, DEFERRED_METRICS_DELAY_MS);
  return () => clearTimeout(handle);
}

/**
 * Status-bar line/character counts kept off the keystroke path. Small
 * documents are measured immediately; large ones keep the previous value while
 * a trailing, idle-scheduled measurement runs once typing pauses.
 */
export class DeferredDocumentMetrics {
  value = $state.raw<DocumentMetrics | undefined>();
  #cancel: Cancel | undefined;
  #debounce: ReturnType<typeof setTimeout> | undefined;

  request(source: string | undefined): void {
    this.#cancelPending();
    if (source === undefined) {
      this.value = undefined;
      return;
    }
    if (source.length <= IMMEDIATE_METRICS_MAX_CHARS) {
      this.value = documentMetrics(source);
      return;
    }
    // Trailing debounce first, then an idle slot: continuous typing never
    // triggers a measurement, and the measurement never competes with input.
    this.#debounce = setTimeout(() => {
      this.#debounce = undefined;
      this.#cancel = scheduleIdle(() => {
        this.#cancel = undefined;
        this.value = documentMetrics(source);
      });
    }, DEFERRED_METRICS_DELAY_MS);
  }

  dispose(): void {
    this.#cancelPending();
  }

  #cancelPending(): void {
    if (this.#debounce !== undefined) clearTimeout(this.#debounce);
    this.#debounce = undefined;
    this.#cancel?.();
    this.#cancel = undefined;
  }
}
