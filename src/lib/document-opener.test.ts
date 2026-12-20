import { describe, expect, it, vi } from 'vitest';
import type { Tab } from './app-shell';
import { DocumentOpener, type OpenerHost } from './document-opener';
import { navigateHistory, EMPTY_TAB_HISTORY, type TabHistory } from './tab-history';
import type { OpenedDocument } from './types';

function document_(id: string, source = '# x'): OpenedDocument {
  return {
    id,
    title: id,
    source,
    html: '',
    revision: 'r',
    headings: [],
    links: [],
    issues: [],
    sourceMap: { version: 1, sourceHash: 'h', spans: [] },
    meta: { path: `/${id}.md`, fileName: `${id}.md`, bytes: source.length, encoding: 'utf-8', lineEnding: 'LF', finalNewline: false, profile: 'github' },
  } as unknown as OpenedDocument;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createHost(overrides: Partial<OpenerHost> = {}) {
  const tabs: Tab[] = [];
  let activeId: string | undefined;
  let history: TabHistory = EMPTY_TAB_HISTORY;
  const log: string[] = [];
  const statuses: string[] = [];
  const host: OpenerHost = {
    tabs: {
      get activeId() { return activeId; },
      get: (id) => tabs.find((tab) => tab.id === id),
      append: (tab) => { tabs.push(tab); log.push(`append:${tab.id}`); },
      activate: (id) => { history = navigateHistory(history, activeId, id); activeId = id; log.push(`activate:${id}`); },
    },
    loading: {
      begin: vi.fn(() => 1),
      finish: vi.fn(),
      prepareCommit: vi.fn(async () => true),
      finishCommit: vi.fn(async () => undefined),
    },
    flushPendingVisualEdit: () => true,
    setStatus: (message) => { statuses.push(message); },
    clearPaneSelection: () => { log.push('clear-selection'); },
    cacheSnapshot: (id) => { log.push(`snapshot:${id}`); },
    beforeCommit: () => { log.push('before'); },
    afterCommit: (document, info) => { log.push(`after:${document.id}:${info.created}:${info.enterEditing}:${info.track}`); },
    ...overrides,
  };
  return { host, tabs, log, statuses, history: () => history };
}

describe('DocumentOpener', () => {
  it('opens a new document with a snapshot, one history entry and the shared hooks', async () => {
    const { host, log, statuses } = createHost();
    const opener = new DocumentOpener(host);
    await opener.open({ loadingTitle: 'Opening', load: async () => document_('a'), errorPrefix: 'Could not open document', enterEditing: true, status: { during: 'Opening document…', after: 'Rendered from the current source' } });
    expect(log).toEqual(['before', 'snapshot:a', 'append:a', 'activate:a', 'after:a:true:true:true']);
    expect(statuses).toEqual(['Opening document…', 'Rendered from the current source']);
    expect(host.loading.finish).toHaveBeenCalledWith(1);
  });

  it('records Back history for every flow, including re-activating an open tab', async () => {
    const { host, history } = createHost();
    const opener = new DocumentOpener(host);
    await opener.open({ loadingTitle: 't', load: async () => document_('a'), errorPrefix: 'e' });
    await opener.open({ loadingTitle: 't', load: async () => document_('b'), errorPrefix: 'e' });
    await opener.open({ loadingTitle: 't', load: async () => document_('a'), errorPrefix: 'e' });
    expect(history().back).toEqual(['a', 'b']);
  });

  it('re-activates an existing tab without creating a duplicate or a snapshot', async () => {
    const { host, log, tabs } = createHost();
    const opener = new DocumentOpener(host);
    await opener.open({ loadingTitle: 't', load: async () => document_('a'), errorPrefix: 'e' });
    log.length = 0;
    await opener.open({ loadingTitle: 't', load: async () => document_('a'), errorPrefix: 'e' });
    expect(tabs).toHaveLength(1);
    expect(log).toEqual(['before', 'activate:a', 'after:a:false:false:true']);
  });

  it('clears pane selection only when the visible tab changes', async () => {
    const { host, log } = createHost();
    const opener = new DocumentOpener(host);
    await opener.open({ loadingTitle: 't', load: async () => document_('a'), errorPrefix: 'e' });
    await opener.open({ loadingTitle: 't', load: async () => document_('a'), errorPrefix: 'e' });
    await opener.open({ loadingTitle: 't', load: async () => document_('b'), errorPrefix: 'e' });
    expect(log.filter((entry) => entry === 'clear-selection')).toHaveLength(1);
  });

  it('lets the latest open win while an older read is still in flight', async () => {
    const first = deferred<OpenedDocument>();
    const { host, tabs } = createHost();
    const opener = new DocumentOpener(host);
    const older = opener.open({ loadingTitle: 't', load: () => first.promise, errorPrefix: 'e' });
    const newer = opener.open({ loadingTitle: 't', load: async () => document_('b'), errorPrefix: 'e' });
    first.resolve(document_('a'));
    expect(await older).toBe('superseded');
    expect(await newer).toBe('opened');
    expect(tabs.map((tab) => tab.id)).toEqual(['b']);
  });

  it('discards a result the caller marks stale', async () => {
    const { host, tabs } = createHost();
    const opener = new DocumentOpener(host);
    const outcome = await opener.open({ loadingTitle: 't', load: async () => document_('a'), errorPrefix: 'e', isStale: () => true });
    expect(outcome).toBe('superseded');
    expect(tabs).toHaveLength(0);
  });

  it('reports a failure with the flow-specific prefix and dismisses the loading card', async () => {
    const { host, statuses } = createHost();
    const opener = new DocumentOpener(host);
    const outcome = await opener.open({ loadingTitle: 't', load: async () => { throw 'no such file'; }, errorPrefix: 'Could not open search result' });
    expect(outcome).toBe('failed');
    expect(statuses.at(-1)).toBe('Could not open search result: no such file');
    expect(host.loading.finish).toHaveBeenCalled();
  });

  it('does not start when a visual edit cannot be flushed', async () => {
    const load = vi.fn();
    const { host } = createHost({ flushPendingVisualEdit: () => false });
    const outcome = await new DocumentOpener(host).open({ loadingTitle: 't', load, errorPrefix: 'e' });
    expect(outcome).toBe('blocked');
    expect(load).not.toHaveBeenCalled();
    expect(host.loading.begin).not.toHaveBeenCalled();
  });

  it('runs the after-mounted hook and skips tracking when asked', async () => {
    const { host, log } = createHost();
    const afterMounted = vi.fn();
    await new DocumentOpener(host).open({ loadingTitle: 't', load: async () => document_('u'), errorPrefix: 'e', track: false, afterMounted });
    expect(log.at(-1)).toBe('after:u:true:false:false');
    expect(afterMounted).toHaveBeenCalledOnce();
  });

  it('reuses a loading card that the caller already started', async () => {
    const { host } = createHost();
    await new DocumentOpener(host).open({ loadingTitle: 't', loadingGeneration: 7, load: async () => document_('a'), errorPrefix: 'e' });
    expect(host.loading.begin).not.toHaveBeenCalled();
    expect(host.loading.finish).toHaveBeenCalledWith(7);
  });
});
