<script lang="ts" module>
  import type { ViewMode } from '../lib/types';

  export interface AppMenuActions {
    save: () => void;
    find: () => void;
    copySource: () => void;
    exportHtml: () => void;
    exportCopy: () => void;
    toggleReader: () => void;
    revealCompatibility: () => void;
    toggleSource: () => void;
    refreshPreview: () => void;
    setView: (mode: ViewMode) => void;
    toggleSplitLink: () => void;
    installUpdate: () => void;
    back: () => void;
    forward: () => void;
    showDocuments: () => void;
    showFiles: () => void;
    showOutline: () => void;
    showInspect: () => void;
    quickOpen: () => void;
    openFile: () => void;
    showRecent: () => void;
    openSettings: () => void;
  }

  export interface AppMenuState {
    hasDocument: boolean;
    dirty: boolean;
    editing: boolean;
    readerFocus: boolean;
    sourceVisible: boolean;
    /** The view the reader is showing right now (Rendered, Raw or Split). */
    viewMode: ViewMode;
    /** Split needs a wide window (landscape phone, tablet). */
    splitAllowed: boolean;
    /** Split view's Link scrolling preference (the row only exists while Split is showing). */
    splitLink: boolean;
    /** "Update v1.2.3" when a newer build is waiting (desktop-sized windows only); empty otherwise. */
    updateLabel: string;
    canGoBack: boolean;
    canGoForward: boolean;
    documentCount: number;
    headingCount: number;
    compatibilityLabel: string;
    lines: number;
    characters: number;
    version: string;
  }
</script>

<script lang="ts">
  import { VIEW_MODE_LABELS } from '../lib/view-labels';
  import Dialog from './Dialog.svelte';
  import Icon, { type IconName } from './Icon.svelte';

  /**
   * The phone app menu: a left-edge drawer opened by the hamburger. Everything
   * the old "More" sheet and the bottom view switcher offered, regrouped into
   * Open / Reading / Document / Go to / App. Built on Dialog, so system Back,
   * Escape, scrim taps, focus return and the inert background behave like every
   * other overlay. Mount it only while it is open.
   */
  let {
    menu,
    actions,
    onClose,
  }: { menu: AppMenuState; actions: AppMenuActions; onClose: () => void } = $props();

  type Row = { id: string; icon: IconName; label: string; detail?: string; count?: number; run: () => void; disabled?: boolean; /** A switch: reports its state and leaves the drawer open. */ checked?: boolean };

  const openRows = $derived<Row[]>([
    { id: 'open-file', icon: 'file', label: 'Open file', run: actions.openFile },
    { id: 'recent', icon: 'recent', label: 'Recent', run: actions.showRecent },
    { id: 'quick-open', icon: 'search', label: 'Quick open', detail: 'Find a file by name', run: actions.quickOpen },
  ]);

  const readingRows = $derived<Row[]>(menu.hasDocument ? [
    { id: 'focus-reader', icon: menu.readerFocus ? 'fullscreenExit' : 'fullscreen', label: menu.readerFocus ? 'Exit full screen' : 'Full screen', run: actions.toggleReader },
    ...(menu.viewMode === 'split' ? [{ id: 'split-link', icon: 'link' as IconName, label: 'Link scrolling', detail: menu.splitLink ? 'On: both panes scroll together' : 'Off: panes scroll separately', checked: menu.splitLink, run: actions.toggleSplitLink }] : []),
    { id: 'find', icon: 'search', label: 'Find in document', run: actions.find },
    { id: 'outline', icon: 'outline', label: 'Outline', detail: menu.headingCount ? `${menu.headingCount} heading${menu.headingCount === 1 ? '' : 's'}` : 'No headings', run: actions.showOutline },
    { id: 'inspect', icon: 'info', label: 'Inspect', detail: 'Links, backlinks, issues', run: actions.showInspect },
  ] : []);

  const documentRows = $derived<Row[]>(menu.hasDocument ? [
    ...(menu.dirty ? [{ id: 'save', icon: 'save' as IconName, label: 'Save', run: actions.save }] : []),
    { id: 'copy-source', icon: 'copy', label: 'Copy source', run: actions.copySource },
    { id: 'export-copy', icon: 'download', label: 'Export a copy', detail: 'Save as a new file', run: actions.exportCopy },
    { id: 'export-html', icon: 'download', label: 'Export HTML', run: actions.exportHtml },
    { id: 'compatibility', icon: 'info', label: 'Compatibility report', detail: menu.compatibilityLabel, run: actions.revealCompatibility },
    { id: 'refresh', icon: 'refresh', label: 'Refresh preview', run: actions.refreshPreview },
    ...(menu.editing ? [{ id: 'toggle-source', icon: 'source' as IconName, label: menu.sourceVisible ? 'Hide source' : 'Show source', run: actions.toggleSource }] : []),
  ] : []);

  const goRows = $derived<Row[]>([
    { id: 'back', icon: 'back', label: 'Back', run: actions.back, disabled: !menu.canGoBack },
    { id: 'forward', icon: 'forward', label: 'Forward', run: actions.forward, disabled: !menu.canGoForward },
    ...(menu.documentCount > 1 ? [{ id: 'documents', icon: 'documents' as IconName, label: 'Open documents', count: menu.documentCount, run: actions.showDocuments }] : []),
    { id: 'files', icon: 'folder', label: 'Files', run: actions.showFiles },
  ]);

  const appRows = $derived<Row[]>([
    { id: 'settings', icon: 'settings', label: 'Settings', run: actions.openSettings },
    ...(menu.updateLabel ? [{ id: 'update', icon: 'download' as IconName, label: menu.updateLabel, detail: 'Install and restart', run: actions.installUpdate }] : []),
  ]);

  const views = $derived<{ mode: ViewMode; icon: IconName }[]>([
    { mode: 'rendered', icon: 'reader' },
    { mode: 'source', icon: 'source' },
    ...(menu.splitAllowed ? [{ mode: 'split' as ViewMode, icon: 'split' as IconName }] : []),
  ]);

  const sections = $derived([
    { id: 'open', title: '', rows: openRows },
    { id: 'reading', title: 'Reading', rows: readingRows },
    { id: 'document', title: 'Document', rows: documentRows },
    { id: 'go', title: 'Go to', rows: goRows },
    { id: 'app', title: 'App', rows: appRows },
  ].filter((section) => section.rows.length > 0));

  function run(row: Row) {
    if (row.disabled) return;
    if (row.checked !== undefined) {
      row.run();
      return;
    }
    // Close first: most actions open another dialog, drawer or the system picker.
    onClose();
    row.run();
  }

  function pickView(mode: ViewMode) {
    onClose();
    if (mode !== menu.viewMode) actions.setView(mode);
  }

  function viewKeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const group = (event.currentTarget as HTMLElement);
    const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const at = radios.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
    radios[(at + step + radios.length) % radios.length]?.focus();
  }

</script>

<Dialog id="app-menu" class="app-menu-drawer" label="Menu" onClose={onClose}>
  <header class="app-menu-head">
    <h2 class="app-menu-title">Markdown Desktop</h2>
    <button class="app-menu-close" type="button" aria-label="Close menu" onclick={onClose}><Icon name="close" size={22} /></button>
  </header>
  <!-- The body takes the initial focus so no row flashes a focus ring on open. -->
  <div class="app-menu-body" tabindex="-1" data-autofocus>
    {#each sections as section (section.id)}
      <section class="nav-sheet-section" aria-labelledby={section.title ? `app-menu-${section.id}` : undefined} aria-label={section.title ? undefined : 'Open'}>
        {#if section.title}<h3 id={`app-menu-${section.id}`} class="nav-sheet-heading">{section.title}</h3>{/if}
        {#if section.id === 'reading'}
          <div class="app-menu-views" role="radiogroup" aria-label="View" tabindex="-1" onkeydown={viewKeydown}>
            {#each views as view (view.mode)}
              <button class="app-menu-view" type="button" role="radio" aria-checked={menu.viewMode === view.mode} tabindex={menu.viewMode === view.mode ? 0 : -1} data-menu-id={`view-${view.mode}`} onclick={() => pickView(view.mode)}>
                <Icon name={view.icon} size={20} /><span>{VIEW_MODE_LABELS[view.mode]}</span>
              </button>
            {/each}
          </div>
        {/if}
        <ul class="nav-sheet-list">
          {#each section.rows as row (row.id)}
            <li>
              <button class="nav-sheet-row" type="button" data-menu-id={row.id} disabled={row.disabled} role={row.checked === undefined ? undefined : 'switch'} aria-checked={row.checked} onclick={() => run(row)}>
                <span class="nav-sheet-icon"><Icon name={row.icon} size={24} /></span>
                <span class="nav-sheet-text"><span class="nav-sheet-label">{row.label}</span>{#if row.detail}<span class="nav-sheet-detail">{row.detail}</span>{/if}</span>
                {#if row.count !== undefined}<span class="nav-sheet-count">{row.count}</span>{/if}
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
    <section class="nav-sheet-section" aria-labelledby="app-menu-info">
      <h3 id="app-menu-info" class="nav-sheet-heading">{menu.hasDocument ? 'Document info' : 'About'}</h3>
      <dl class="nav-sheet-info">
        {#if menu.hasDocument}
          <div><dt>Lines</dt><dd>{menu.lines.toLocaleString()}</dd></div>
          <div><dt>Characters</dt><dd>{menu.characters.toLocaleString()}</dd></div>
        {/if}
        <div><dt>Version</dt><dd>{menu.version}</dd></div>
      </dl>
    </section>
  </div>
</Dialog>

<style>
  /* Unlayered on purpose: dialog.css is unlayered and must be overridden here. */
  :global(:root:is([data-layout='compact'], [data-layout='short']) dialog.app-dialog.app-menu-drawer),
  :global(dialog.app-dialog.app-menu-drawer) {
    position: fixed;
    inset: 0 auto 0 0;
    margin: 0;
    width: min(86vw, 360px);
    max-width: 100%;
    height: 100dvh;
    max-height: none;
    padding: var(--safe-top, 0px) 0 var(--safe-bottom, 0px) var(--safe-left, 0px);
    box-sizing: border-box;
    border: 0;
    border-radius: 0 20px 20px 0;
    color: var(--text);
    background: var(--panel);
    box-shadow: 8px 0 32px rgba(0, 0, 0, .35);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: app-menu-in 220ms cubic-bezier(.2, .8, .2, 1);
  }
  :global(dialog.app-dialog.app-menu-drawer:not([open])) { display: none; }
  :global(dialog.app-dialog.app-menu-drawer)::backdrop { background: color-mix(in srgb, #000 52%, transparent); }
  :global(:root[data-layout='short'] dialog.app-dialog.app-menu-drawer) { width: min(46vw, 380px); border-radius: 0; }
  .app-menu-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 56px; padding: 0 4px 0 20px; border-block-end: 1px solid var(--border); }
  .app-menu-title { margin: 0; overflow: hidden; color: var(--heading); font-size: 1.0625rem; font-weight: 600; letter-spacing: 0; text-overflow: ellipsis; white-space: nowrap; }
  .app-menu-close { display: grid; flex: none; place-items: center; width: 48px; height: 48px; border: 0; border-radius: 50%; color: var(--muted); background: transparent; cursor: pointer; }
  .app-menu-close:active { background: var(--hover); }
  .app-menu-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 8px 16px; }
  .app-menu-body:focus { outline: none; }
  .app-menu-views { display: flex; margin: 4px 4px 8px; overflow: hidden; border-radius: 12px; outline: 1px solid var(--border); outline-offset: -1px; }
  .app-menu-view { display: flex; flex: 1 1 0; align-items: center; justify-content: center; gap: 6px; min-width: 0; min-height: 48px; padding: 0 8px; border: 0; color: var(--muted); background: transparent; font: inherit; font-size: .9375rem; font-weight: 500; cursor: pointer; }
  .app-menu-view + .app-menu-view { border-inline-start: 1px solid var(--border); }
  .app-menu-view:active { background: var(--hover); }
  .app-menu-view[aria-checked='true'] { color: var(--accent-strong); background: color-mix(in srgb, var(--accent) 16%, transparent); font-weight: 600; }
  .app-menu-view:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  @keyframes app-menu-in { from { transform: translateX(-24px); opacity: 0; } to { transform: none; opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { :global(dialog.app-dialog.app-menu-drawer) { animation: none; } }
</style>
