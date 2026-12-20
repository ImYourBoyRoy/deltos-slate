import { describe, expect, it, vi } from 'vitest';
import { BacklinksController, BACKLINKS_IDLE_STATUS, backlinksSummary, type BacklinksRequest } from './backlinks.svelte';
import type { SearchResult } from './types';

const result = (path: string): SearchResult => ({ relativePath: path, title: path, line: 1, snippet: '' } as unknown as SearchResult);

function request(overrides: Partial<BacklinksRequest> = {}): BacklinksRequest {
  return {
    workspaceId: 'w',
    documentId: 'd',
    panelVisible: true,
    indexing: false,
    indexVersion: 0,
    available: true,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('backlinksSummary', () => {
  it('describes indexing, empty and counted results', () => {
    expect(backlinksSummary(3, true)).toMatch(/previous index/);
    expect(backlinksSummary(0, false)).toMatch(/No inbound/);
    expect(backlinksSummary(1, false)).toBe('1 inbound link in saved Markdown files.');
    expect(backlinksSummary(2, false)).toBe('2 inbound links in saved Markdown files.');
  });
});

describe('BacklinksController', () => {
  it('stays idle unless a workspace document is shown on the Backlinks panel', async () => {
    const fetch = vi.fn();
    const controller = new BacklinksController(fetch);
    controller.load(request({ panelVisible: false }));
    controller.load(request({ workspaceId: undefined }));
    controller.load(request({ available: false }));
    expect(fetch).not.toHaveBeenCalled();
    expect(controller.status).toBe(BACKLINKS_IDLE_STATUS);
  });

  it('loads once per document identity and index version', async () => {
    const fetch = vi.fn().mockResolvedValue([result('a.md')]);
    const controller = new BacklinksController(fetch);
    controller.load(request());
    controller.load(request());
    await Promise.resolve();
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(controller.items).toHaveLength(1);
    expect(controller.status).toBe('1 inbound link in saved Markdown files.');
    controller.load(request({ indexVersion: 1 }));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('discards a stale result after the document changes', async () => {
    const first = deferred<SearchResult[]>();
    const second = deferred<SearchResult[]>();
    const fetch = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const controller = new BacklinksController(fetch);
    controller.load(request({ documentId: 'one' }));
    controller.load(request({ documentId: 'two' }));
    second.resolve([result('two.md')]);
    await second.promise;
    first.resolve([result('one.md'), result('stale.md')]);
    await first.promise;
    await Promise.resolve();
    expect(controller.items.map((item) => item.relativePath)).toEqual(['two.md']);
  });

  it('clears results and requeries after leaving and returning to the panel', async () => {
    const fetch = vi.fn().mockResolvedValue([result('a.md')]);
    const controller = new BacklinksController(fetch);
    controller.load(request());
    await Promise.resolve();
    controller.load(request({ panelVisible: false }));
    expect(controller.items).toEqual([]);
    controller.load(request());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reports failures without leaking a stale one', async () => {
    const failing = deferred<SearchResult[]>();
    const controller = new BacklinksController(() => failing.promise);
    controller.load(request());
    expect(controller.status).toBe('Finding inbound links…');
    failing.reject('index offline');
    await failing.promise.catch(() => undefined);
    await Promise.resolve();
    expect(controller.status).toMatch(/Could not read backlinks/);
    controller.load(request({ documentId: 'other', indexing: true }));
    expect(controller.status).toBe('Refreshing the workspace index…');
  });
});
