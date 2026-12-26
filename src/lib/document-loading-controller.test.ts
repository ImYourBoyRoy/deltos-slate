import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentLoadingController, RENDERED_MOUNT_WAIT_TIMEOUT_MS } from './document-loading-controller.svelte';

const document_ = { id: 'a', title: 'A', meta: { bytes: 10 } };

function createController(renderedVisible = true, activeId: string | undefined = 'a') {
  return new DocumentLoadingController({
    renderedViewVisible: () => renderedVisible,
    activeDocumentId: () => activeId,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  // Two animation frames per paint wait.
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  window.requestAnimationFrame = globalThis.requestAnimationFrame;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('DocumentLoadingController', () => {
  it('begins an opening phase and finishes only the matching generation', () => {
    const loading = createController();
    const first = loading.begin('Opening');
    const second = loading.begin('Opening again');

    expect(loading.state?.generation).toBe(second);
    loading.finish(first);
    expect(loading.state).not.toBeNull();
    loading.finish(second);
    expect(loading.state).toBeNull();
  });

  it('refuses to commit a superseded generation', async () => {
    const loading = createController();
    const first = loading.begin('First');
    loading.begin('Second');
    expect(await loading.prepareCommit(first, document_)).toBe(false);
  });

  it('keeps the card through the first mounted frame and ends when the rendered map is ready', async () => {
    const loading = createController();
    const generation = loading.begin('Open');
    const prepared = loading.prepareCommit(generation, document_);
    await vi.runAllTimersAsync();
    expect(await prepared).toBe(true);

    const committed = loading.finishCommit(generation);
    await vi.advanceTimersByTimeAsync(10);
    expect(loading.state).not.toBeNull();
    loading.renderedMapReady();
    await vi.runAllTimersAsync();
    await committed;
    expect(loading.state).toBeNull();
  });

  it('does not wait when the document is already on screen, because nothing mounts again', async () => {
    const loading = createController();
    loading.renderedMapReady();
    const generation = loading.begin('Open');
    const prepared = loading.prepareCommit(generation, document_);
    await vi.advanceTimersByTimeAsync(10);
    expect(await prepared).toBe(true);
    void loading.finishCommit(generation);
    await vi.advanceTimersByTimeAsync(100);
    expect(loading.state).toBeNull();
  });

  it('does not wait for a rendered map when the rendered pane is hidden', async () => {
    const loading = createController(false);
    const generation = loading.begin('Open');
    const prepared = loading.prepareCommit(generation, document_);
    await vi.runAllTimersAsync();
    await prepared;
    const committed = loading.finishCommit(generation);
    await vi.runAllTimersAsync();
    await committed;
    expect(loading.state).toBeNull();
  });

  it('gives up waiting for the mount after the timeout', async () => {
    const loading = createController();
    const generation = loading.begin('Open');
    const prepared = loading.prepareCommit(generation, document_);
    await vi.runAllTimersAsync();
    await prepared;
    const committed = loading.finishCommit(generation);
    await vi.advanceTimersByTimeAsync(RENDERED_MOUNT_WAIT_TIMEOUT_MS + 100);
    await committed;
    expect(loading.state).toBeNull();
  });

  it('ignores a map-ready signal for another document', async () => {
    const loading = createController(true, 'other');
    const generation = loading.begin('Open');
    const prepared = loading.prepareCommit(generation, document_);
    await vi.runAllTimersAsync();
    await prepared;
    const committed = loading.finishCommit(generation);
    await vi.advanceTimersByTimeAsync(10);
    loading.renderedMapReady();
    await vi.advanceTimersByTimeAsync(10);
    expect(loading.state).not.toBeNull();
    loading.dispose();
    await vi.runAllTimersAsync();
    await committed;
  });
});
