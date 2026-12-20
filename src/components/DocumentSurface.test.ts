import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tab } from '../lib/app-shell';
import type { DocumentSurfaceActions, DocumentSurfaceModel } from '../lib/document-surface';
import { FindState } from '../lib/find-state.svelte';
import { layout } from '../lib/layout-policy.svelte';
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
    expect(screen.getByRole('button', { name: 'Open Markdown' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Workspace' })).toBeTruthy();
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
  it('renders the desktop header with its action chips and refresh strip', async () => {
    const actions = makeActions();
    render(DocumentSurface, { props: { active: tab, model: makeModel({ renderedViewVisible: true }), actions } });
    expect(screen.getByText('MARKDOWN DOCUMENT')).toBeTruthy();
    for (const name of ['Copy source', 'Export HTML', 'Focus reader']) {
      await fireEvent.click(screen.getByRole('button', { name }));
    }
    expect(actions.copySource).toHaveBeenCalledOnce();
    expect(actions.exportHtml).toHaveBeenCalledOnce();
    expect(actions.toggleReaderFullscreen).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Refresh preview' })).toBeTruthy();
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
