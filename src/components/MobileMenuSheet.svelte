<script lang="ts" module>
  export interface MobileMenuActions {
    save: () => void;
    find: () => void;
    copySource: () => void;
    exportHtml: () => void;
    exportCopy: () => void;
    toggleReader: () => void;
    revealCompatibility: () => void;
    toggleSource: () => void;
    refreshPreview: () => void;
    back: () => void;
    forward: () => void;
    showDocuments: () => void;
    showFiles: () => void;
    showInspect: () => void;
    openFile: () => void;
    showRecent: () => void;
    openSettings: () => void;
  }

  export interface MobileMenuState {
    hasDocument: boolean;
    dirty: boolean;
    editing: boolean;
    readerFocus: boolean;
    sourceVisible: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    documentCount: number;
    compatibilityLabel: string;
    lines: number;
    characters: number;
    version: string;
  }
</script>

<script lang="ts">
  import BottomSheet from './BottomSheet.svelte';
  import Icon, { type IconName } from './Icon.svelte';

  /** Phone "Menu" sheet: everything the desktop header and toolbar offered. Mount only while open. */
  let {
    menu,
    actions,
    onClose,
  }: { menu: MobileMenuState; actions: MobileMenuActions; onClose: () => void } = $props();

  type Row = { id: string; icon: IconName; label: string; detail?: string; count?: number; run: () => void; disabled?: boolean };

  const documentRows = $derived<Row[]>(menu.hasDocument ? [
    ...(menu.dirty ? [{ id: 'save', icon: 'save' as IconName, label: 'Save', run: actions.save }] : []),
    { id: 'find', icon: 'search', label: 'Find in document', run: actions.find },
    { id: 'copy-source', icon: 'copy', label: 'Copy source', run: actions.copySource },
    { id: 'export-copy', icon: 'download', label: 'Export a copy', detail: 'Save as a new file', run: actions.exportCopy },
    { id: 'export-html', icon: 'download', label: 'Export HTML', run: actions.exportHtml },
    { id: 'focus-reader', icon: 'reader', label: menu.readerFocus ? 'Exit reader focus' : 'Focus reader', run: actions.toggleReader },
    { id: 'compatibility', icon: 'info', label: 'Compatibility report', detail: menu.compatibilityLabel, run: actions.revealCompatibility },
    ...(menu.editing ? [{ id: 'toggle-source', icon: 'source' as IconName, label: menu.sourceVisible ? 'Hide source' : 'Show source', run: actions.toggleSource }] : []),
    { id: 'refresh', icon: 'refresh', label: 'Refresh preview', run: actions.refreshPreview },
  ] : []);

  const navigationRows = $derived<Row[]>([
    { id: 'back', icon: 'back', label: 'Back', run: actions.back, disabled: !menu.canGoBack },
    { id: 'forward', icon: 'forward', label: 'Forward', run: actions.forward, disabled: !menu.canGoForward },
    ...(menu.documentCount > 1 ? [{ id: 'documents', icon: 'documents' as IconName, label: 'Open documents', count: menu.documentCount, run: actions.showDocuments }] : []),
    { id: 'files', icon: 'folder', label: 'Files', run: actions.showFiles },
    ...(menu.hasDocument ? [{ id: 'inspect', icon: 'outline' as IconName, label: 'Inspect', detail: 'Outline, links, issues', run: actions.showInspect }] : []),
  ]);

  const appRows = $derived<Row[]>([
    { id: 'open-file', icon: 'file', label: 'Open file', run: actions.openFile },
    { id: 'recent', icon: 'recent', label: 'Recent', run: actions.showRecent },
    { id: 'settings', icon: 'settings', label: 'Settings', run: actions.openSettings },
  ]);

  const sections = $derived([
    { id: 'document', title: 'Document', rows: documentRows },
    { id: 'go', title: 'Go to', rows: navigationRows },
    { id: 'app', title: 'App', rows: appRows },
  ].filter((section) => section.rows.length > 0));

  function run(row: Row) {
    if (row.disabled) return;
    // Close first: most actions open another dialog, drawer or the system picker.
    onClose();
    row.run();
  }
</script>

<BottomSheet id="mobile-menu" title="Menu" {onClose}>
  {#each sections as section (section.id)}
    <section class="nav-sheet-section" aria-labelledby={`mobile-menu-${section.id}`}>
      <h3 id={`mobile-menu-${section.id}`} class="nav-sheet-heading">{section.title}</h3>
      <ul class="nav-sheet-list">
        {#each section.rows as row (row.id)}
          <li>
            <button class="nav-sheet-row" type="button" data-menu-id={row.id} disabled={row.disabled} onclick={() => run(row)}>
              <span class="nav-sheet-icon"><Icon name={row.icon} size={24} /></span>
              <span class="nav-sheet-text"><span class="nav-sheet-label">{row.label}</span>{#if row.detail}<span class="nav-sheet-detail">{row.detail}</span>{/if}</span>
              {#if row.count !== undefined}<span class="nav-sheet-count">{row.count}</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
  {#if menu.hasDocument}
    <section class="nav-sheet-section" aria-labelledby="mobile-menu-info">
      <h3 id="mobile-menu-info" class="nav-sheet-heading">Document info</h3>
      <dl class="nav-sheet-info">
        <div><dt>Lines</dt><dd>{menu.lines.toLocaleString()}</dd></div>
        <div><dt>Characters</dt><dd>{menu.characters.toLocaleString()}</dd></div>
        <div><dt>Version</dt><dd>{menu.version}</dd></div>
      </dl>
    </section>
  {:else}
    <section class="nav-sheet-section" aria-labelledby="mobile-menu-info">
      <h3 id="mobile-menu-info" class="nav-sheet-heading">About</h3>
      <dl class="nav-sheet-info"><div><dt>Version</dt><dd>{menu.version}</dd></div></dl>
    </section>
  {/if}
</BottomSheet>
