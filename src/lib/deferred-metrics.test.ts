import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeferredDocumentMetrics } from './deferred-metrics.svelte';
import { DEFERRED_METRICS_DELAY_MS, IMMEDIATE_METRICS_MAX_CHARS } from './document-metrics';

describe('DeferredDocumentMetrics', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('measures small documents immediately', () => {
    const metrics = new DeferredDocumentMetrics();
    metrics.request('a\nb');
    expect(metrics.value).toMatchObject({ lines: 2, characters: 3 });
    metrics.request(undefined);
    expect(metrics.value).toBeUndefined();
  });

  it('keeps the previous value while a large document is typed and measures once after a pause', () => {
    const metrics = new DeferredDocumentMetrics();
    metrics.request('seed');
    const large = (suffix: string) => `${'x\n'.repeat(IMMEDIATE_METRICS_MAX_CHARS)}${suffix}`;
    metrics.request(large('1'));
    expect(metrics.value).toMatchObject({ lines: 1, characters: 4 });
    vi.advanceTimersByTime(DEFERRED_METRICS_DELAY_MS - 10);
    metrics.request(large('12'));
    vi.advanceTimersByTime(DEFERRED_METRICS_DELAY_MS - 10);
    expect(metrics.value).toMatchObject({ lines: 1, characters: 4 });
    vi.advanceTimersByTime(1000);
    expect(metrics.value?.characters).toBe(IMMEDIATE_METRICS_MAX_CHARS * 2 + 2);
    expect(metrics.value?.lines).toBe(IMMEDIATE_METRICS_MAX_CHARS + 1);
  });

  it('drops a pending measurement when the document goes away or the instance is disposed', () => {
    const metrics = new DeferredDocumentMetrics();
    metrics.request('x'.repeat(IMMEDIATE_METRICS_MAX_CHARS + 1));
    metrics.request(undefined);
    vi.advanceTimersByTime(2000);
    expect(metrics.value).toBeUndefined();
    metrics.request('x'.repeat(IMMEDIATE_METRICS_MAX_CHARS + 1));
    metrics.dispose();
    vi.advanceTimersByTime(2000);
    expect(metrics.value).toBeUndefined();
  });
});
