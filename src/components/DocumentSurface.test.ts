import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tab } from '../lib/app-shell';
import type { DocumentSurfaceActions, DocumentSurfaceModel } from '../lib/document-surface';
import { FindState } from '../lib/find-state.svelte';
import { layout } from '../lib/layout-policy.svelte';
import { reader } from '../lib/reader-state.svelte';
import DocumentSurface from './DocumentSurface.svelte';

const IMPORT_ID = '0123456789abcdef0123456789abcdef';
const IMPORTED = `/data/data/com.markdownnative.desktop/files/imports/${IMPORT_ID}/Trip plan.md`;
const FOLDER_FILE = '/storage/emulated/0/Documents/Journal/entry.md';

function makeModel(overrides: Partial<DocumentSurfaceModel> = {}): DocumentSurfaceModel {
  const find = new FindState(() => 'one item\ntwo items');
  const model = {
    showWelcome: false,
    recentDocuments: [] as string[],
    shortcuts: { open: 'Ctrl+O', quickOpen: 'Ctrl+P', commands: 'Ctrl+Shift+P' },
    find,
    editing: false,
    sourceViewVisible: false,
    splitViewVisible: false,
    effectiveViewMode: 'rendered',
    // Neither pane is mounted: this test is about the surface chrome only.
    renderedViewVisible: false,
    renderedViewBusy: false,
    sourceEditorMounted: false,
    sourceReadOnly: false,
    readerFullscreen: false,
    loading: null,
    previewError: undefined,
    compatibilityTarget: 'github',
    compatibilitySummary: { label: 'GitHub README · No advisories', detail: 'detail', errors: 0, warnings: 0, info: 0 },
    ...overrides,
  };
  return model as unknown as DocumentSurfaceModel;
}

function makeActions() {
  const names = [
    'openFile', 'openFolder', 'openRecent', 'retryPreview', 'copySource', 'exportHtml',
    'revealCompatibilityIssues', 'toggleSource', 'toggleReaderFullscreen', 'findKeydown', 'findQuery',
    'findReplacement', 'findCaseSensitive', 'findMove', 'findClose', 'findReplace', 'findReplaceAll',
  ] as const;
  return Object.fromEntries(names.map((name) => [name, vi.fn()])) as unknown as DocumentSurfaceActions & Record<(typeof names)[number], ReturnType<typeof vi.fn>>;
}

const tab = { id: 'tab-1', title: 'Field notes', html: '', source: '', renderedSource: '', blocks: [], meta: { lineEnding: 'LF' } } as unknown as Tab;

afterEach(() => { layout.kind = 'regular'; });

describe('DocumentSurface welcome', () => {
  it('keeps the desktop welcome with headline, both buttons and shortcut hints', () => {
    const actions = makeActions();
    render(DocumentSurface, { props: { active: null, model: makeModel({ showWelcome: true, recentDocuments: [FOLDER_FILE] }), actions } });
    expect(screen.getByText('Markdown Desktop')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open file' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeTruthy();
    expect(screen.getByText('Quick open')).toBeTruthy();
    expect(screen.getByRole('button', { name: /entry\.md/ }).getAttribute('title')).toBe(FOLDER_FILE);
  });

  for (const kind of ['compact', 'short'] as const) {
    it(`shows a minimal welcome on phones with one primary button (${kind})`, async () => {
      layout.kind = kind;
      const actions = makeActions();
      render(DocumentSurface, { props: { active: null, model: makeModel({ showWelcome: true, recentDocuments: [IMPORTED, FOLDER_FILE] }), actions } });
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Markdown');
      expect(screen.queryByRole('button', { name: /workspace/i })).toBeNull();
      expect(screen.queryByText('Markdown Desktop')).toBeNull();
      expect(screen.queryByText(/Quick open/)).toBeNull();
      expect(document.querySelector('.welcome-copy')).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Open file' }));
      expect(actions.openFile).toHaveBeenCalledOnce();
      // Recents: name + short detail, never the path.
      expect(screen.getByText('Trip plan')).toBeTruthy();
      expect(screen.getByText('Imported copy')).toBeTruthy();
      expect(screen.getByText('entry')).toBeTruthy();
      expect(screen.getByText('Journal')).toBeTruthy();
      expect(document.body.textContent).not.toContain('/data/data');
      expect(document.body.textContent).not.toContain('emulated');
      expect(document.querySelector('.welcome-recent-list button[title]')).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: /Journal/ }));
      expect(actions.openRecent).toHaveBeenCalledWith(FOLDER_FILE);
    });
  }

  it('shows an empty state without recent documents on phones', () => {
    layout.kind = 'compact';
    render(DocumentSurface, { props: { active: null, model: makeModel({ showWelcome: true }), actions: makeActions() } });
    expect(screen.getByText('Files you open show up here.')).toBeTruthy();
    expect(document.querySelector('.welcome-recent')).toBeNull();
  });
});

describe('DocumentSurface chrome', () => {
  it('renders the desktop header as a title, one quiet status and one document menu', async () => {
    const actions = makeActions();
    const { container } = render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: true, editing: true }), actions } });
    expect(screen.queryByText('MARKDOWN DOCUMENT')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Field notes');
    // No chip row and no refresh strip: the commands live in the menu.
    for (const name of ['Copy source', 'Export HTML', 'Focus reader', 'Show source', 'Refresh preview']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
      expect(screen.queryByRole('menuitem', { name }), name).toBeNull();
    }
    expect(container.querySelector('.preview-retry')).toBeNull();
    // The compatibility status is one quiet button: dot + label, with a text name.
    const status = screen.getByRole('button', { name: 'GitHub README · No advisories' });
    expect(status.querySelector('.compatibility-indicator-dot')).toBeTruthy();
    await fireEvent.click(status);
    expect(actions.revealCompatibilityIssues).toHaveBeenCalledOnce();

    const trigger = screen.getByRole('button', { name: 'Document actions' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent?.replace(/\s+/g, ' ').trim()))
      .toEqual(['Copy source', 'Export HTML', 'Focus readerF11', 'Show source', 'Refresh preview', 'Compatibility report']);

    await fireEvent.click(screen.getByRole('menuitem', { name: 'Copy source' }));
    expect(actions.copySource).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();

    for (const [name, action] of [['Export HTML', 'exportHtml'], ['Focus reader', 'toggleReaderFullscreen'], ['Show source', 'toggleSource'], ['Refresh preview', 'retryPreview'], ['Compatibility report', 'revealCompatibilityIssues']] as const) {
      await fireEvent.click(screen.getByRole('button', { name: 'Document actions' }));
      await fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${name}`) }));
      expect(actions[action], name).toHaveBeenCalled();
    }
  });

  it('offers Show source only while editing and a read-only refresh only with a rendered view', async () => {
    render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: false, editing: false }), actions: makeActions() } });
    await fireEvent.click(screen.getByRole('button', { name: 'Document actions' }));
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent?.replace(/\s+/g, ' ').trim());
    expect(labels).toEqual(['Copy source', 'Export HTML', 'Focus readerF11', 'Compatibility report']);
  });

  it('supports the menu keyboard contract: arrows, Escape returns focus, outside press closes', async () => {
    render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: true }), actions: makeActions() } });
    const trigger = screen.getByRole('button', { name: 'Document actions' });
    trigger.focus();
    await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const items = screen.getAllByRole('menuitem');
    await Promise.resolve();
    expect(document.activeElement).toBe(items[0]);
    await fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    await fireEvent.keyDown(items[1]!, { key: 'End' });
    expect(document.activeElement).toBe(items.at(-1));
    await fireEvent.keyDown(items.at(-1)!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    await fireEvent.keyDown(items[0]!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    await Promise.resolve();
    expect(document.activeElement).toBe(trigger);

    await fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeTruthy();
    await fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps the preview error banner with its retry on desktop', async () => {
    const actions = makeActions();
    render(DocumentSurface, { props: { active: tab, model: makeModel({ previewError: 'Render failed' }), actions } });
    expect(screen.getByRole('alert').textContent).toContain('Render failed');
    await fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    expect(actions.retryPreview).toHaveBeenCalledOnce();
  });

  it('drops the document header and the refresh strip on phones', () => {
    layout.kind = 'compact';
    render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: true }), actions: makeActions() } });
    expect(screen.queryByText('MARKDOWN DOCUMENT')).toBeNull();
    expect(document.querySelector('.document-header, .header-actions')).toBeNull();
    for (const name of ['Copy source', 'Export HTML', 'Focus reader', 'Refresh preview']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    // Nothing to report: no compatibility row either.
    expect(document.querySelector('.document-issues')).toBeNull();
    expect(document.getElementById('view-mode-panel')).toBeTruthy();
  });

  it('surfaces a compatibility problem as one tappable row on phones', async () => {
    layout.kind = 'short';
    const actions = makeActions();
    const compatibilitySummary = { label: 'GitHub README · 2 advisories', detail: 'detail', errors: 0, warnings: 2, info: 0 };
    render(DocumentSurface, { props: { active: tab, model: makeModel({ compatibilitySummary }), actions } });
    await fireEvent.click(screen.getByRole('button', { name: 'GitHub README · 2 advisories' }));
    expect(actions.revealCompatibilityIssues).toHaveBeenCalledOnce();
  });

  it('keeps the preview error banner with its retry on phones', async () => {
    layout.kind = 'compact';
    const actions = makeActions();
    render(DocumentSurface, { props: { active: tab, model: makeModel({ previewError: 'Render failed' }), actions } });
    expect(screen.getByRole('alert').textContent).toContain('Render failed');
    await fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    expect(actions.retryPreview).toHaveBeenCalledOnce();
  });
});

describe('DocumentSurface find bar', () => {
  function openFind() {
    const model = makeModel();
    model.find.open();
    model.find.setQuery('item');
    return model;
  }

  it('keeps every desktop control in one row', () => {
    render(DocumentSurface, { props: { active: tab, model: openFind(), actions: makeActions() } });
    expect(document.querySelector('.find-bar-phone')).toBeNull();
    expect(document.getElementById('document-find')).toBeTruthy();
    expect(document.getElementById('document-replace')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace all' })).toBeTruthy();
    expect(screen.getByText('Match case')).toBeTruthy();
  });

  it('is a compact icon row on phones with replace behind a toggle', async () => {
    layout.kind = 'compact';
    const actions = makeActions();
    render(DocumentSurface, { props: { active: tab, model: openFind(), actions } });
    const input = document.getElementById('document-find') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(screen.getByText('Find in Markdown').classList.contains('visually-hidden')).toBe(true);
    expect(document.getElementById('document-replace')).toBeNull();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    await fireEvent.input(input, { target: { value: 'two' } });
    expect(actions.findQuery).toHaveBeenCalledWith('two');
    await fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    expect(actions.findMove).toHaveBeenCalledWith(1);
    await fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    expect(actions.findMove).toHaveBeenCalledWith(-1);

    const toggle = screen.getByRole('button', { name: 'Replace options' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('document-replace')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Replace all' }));
    expect(actions.findReplaceAll).toHaveBeenCalledOnce();

    await fireEvent.click(screen.getByRole('button', { name: 'Close Find' }));
    expect(actions.findClose).toHaveBeenCalledOnce();
  });
});

describe('DocumentSurface reader affordances', () => {
  afterEach(() => reader.reset());

  it('offers to continue a remembered position, and the offer can be dismissed or taken', async () => {
    render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: true }), actions: makeActions() } });
    // The mounted runtime is the attached reader; observe it rather than replace it.
    const attached = reader.controller as unknown as Record<'continueReading' | 'dismissContinue', () => void>;
    const continueReading = vi.spyOn(attached, 'continueReading').mockImplementation(() => undefined);
    const dismissContinue = vi.spyOn(attached, 'dismissContinue').mockImplementation(() => undefined);
    expect(screen.queryByRole('button', { name: 'Continue where you left off' })).toBeNull();
    reader.canContinue = true;
    await Promise.resolve();
    await fireEvent.click(await screen.findByRole('button', { name: 'Continue where you left off' }));
    expect(continueReading).toHaveBeenCalledOnce();
    await fireEvent.click(screen.getByRole('button', { name: 'Stay at the top' }));
    expect(dismissContinue).toHaveBeenCalledOnce();
  });

  it('draws the progress hairline as decoration and shows the reading summary', async () => {
    const { container } = render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: true }), actions: makeActions() } });
    const hairline = container.querySelector('.reader-progress');
    expect(hairline?.getAttribute('aria-hidden')).toBe('true');
    reader.readMinutes = 8;
    reader.progress = 0.25;
    await Promise.resolve();
    expect((await screen.findByTitle('Estimated reading time and progress')).textContent).toBe('25% · 6 min left');
  });

  it('adds fold commands to the document menu only while reading with foldable headings', async () => {
    render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: true }), actions: makeActions() } });
    const collapseAll = vi.spyOn(reader.controller as unknown as { collapseAll: () => void }, 'collapseAll').mockImplementation(() => undefined);
    reader.foldableCount = 4;
    await Promise.resolve();
    await fireEvent.click(screen.getByRole('button', { name: 'Document actions' }));
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Collapse all sections' }));
    expect(collapseAll).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menuitem', { name: 'Collapse all sections' })).toBeNull();
  });
});

describe('DocumentSurface header title', () => {
  it('drops the repeated title on desktop when the document opens with its own H1', () => {
    const withHeading = { ...tab, html: '<h1 id="field-notes">Field notes</h1><p>Body</p>' } as unknown as Tab;
    const { container, unmount } = render(DocumentSurface, { props: { active: withHeading, model: makeModel({ renderedViewVisible: true }), actions: makeActions() } });
    expect(container.querySelector('.document-header h1')).toBeNull();
    expect(container.querySelector('.document-header .doc-more')).toBeTruthy();
    unmount();
    const without = { ...tab, html: '<p>No heading</p>' } as unknown as Tab;
    const second = render(DocumentSurface, { props: { active: without, model: makeModel({ renderedViewVisible: true }), actions: makeActions() } });
    expect(second.container.querySelector('.document-header h1')?.textContent).toBe('Field notes');
  });
});

