<script lang="ts" module>
  const NO_FOLDER = 'No folder open';

  export interface BreadcrumbParts {
    /** Where the document lives: the workspace name, else its parent folder. Empty when unknown. */
    location: string;
    /** The file name (from the path when known, else the title plus ".md"). */
    file: string;
  }

  /**
   * The desktop breadcrumb names a place and a file, never the tab title a
   * second time and never an empty "No folder open" placeholder.
   */
  export function breadcrumbParts(workspaceName: string, documentPath: string, documentTitle: string | undefined): BreadcrumbParts {
    const segments = documentPath === NO_FOLDER ? [] : documentPath.split(/[\\/]/).filter(Boolean);
    const named = documentTitle ? (segments.length > 1 ? segments.at(-1)! : `${documentTitle}.md`) : '';
    const workspace = workspaceName === NO_FOLDER ? '' : workspaceName;
    const parent = documentTitle && segments.length > 1 ? (segments.at(-2) ?? '') : '';
    return { location: workspace || parent, file: named };
  }
</script>

<script lang="ts">
  import { layout } from '../lib/layout-policy.svelte';
  import { screenRotation } from '../lib/screen-rotation.svelte';
  import { DOCUMENT_VIEWS, type DocumentView } from '../lib/view-labels';
  import Icon from './Icon.svelte';

  type ToolbarAction = () => void;

  let {
    workspaceName = 'No folder open',
    documentPath = 'No folder open',
    documentTitle,
    documentSubtitle = '',
    documentCount = 0,
    dirty = false,
    saveState = '',
    canGoBack = false,
    canGoForward = false,
    paletteShortcut,
    editing = false,
    hasActiveDocument = false,
    onBack,
    onForward,
    onOpenPalette,
    onToggleEditing,
    editShortcut = 'Ctrl+E',
    onOpenSettings,
    onOpenMenu,
    onOpenSwitcher,
    onSave,
    view = 'read',
    splitAllowed = true,
    onViewChange = () => undefined,
  }: {
    workspaceName?: string;
    documentPath?: string;
    documentTitle?: string | undefined;
    /** Phone app bar: one muted line under the title (folder, "Opened file"). */
    documentSubtitle?: string;
    /** Phone app bar: how many documents are open (the title opens the switcher when > 1). */
    documentCount?: number;
    dirty?: boolean;
    /** "Saving…" or "Saved" while writing with automatic saving on. */
    saveState?: string;
    canGoBack?: boolean;
    canGoForward?: boolean;
    paletteShortcut: string;
    editing?: boolean;
    hasActiveDocument?: boolean;
    onBack: ToolbarAction;
    onForward: ToolbarAction;
    onOpenPalette: ToolbarAction;
    onToggleEditing: ToolbarAction;
    /** Accelerator shown in the Edit/Read button's tooltip. */
    editShortcut?: string;
    onOpenSettings: ToolbarAction;
    /** Phone: the hamburger opens the app menu drawer. */
    onOpenMenu?: ToolbarAction;
    onOpenSwitcher?: ToolbarAction;
    onSave?: ToolbarAction;
    /** Desktop: the one choice between reading, writing and the plain Markdown. */
    view?: DocumentView;
    splitAllowed?: boolean;
    onViewChange?: (view: DocumentView) => void;
  } = $props();

  const phone = $derived(layout.sidebarsAreDrawers);
  const multiple = $derived(documentCount > 1);
  const editLabel = $derived(editing ? 'Done writing' : 'Write on the page');
  const views = $derived(DOCUMENT_VIEWS.filter((item) => item.id !== 'split' || splitAllowed));

  function moveView(event: KeyboardEvent) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = views[(views.findIndex((item) => item.id === view) + step + views.length) % views.length]!;
    onViewChange(next.id);
    document.getElementById(`view-${next.id}-tab`)?.focus();
  }
  const crumbs = $derived(breadcrumbParts(workspaceName, documentPath, documentTitle));
</script>

{#if phone}
  <!-- On its side this bar stands along the edge (mobile-rail.css).
       Phone app bar: [menu] [title / subtitle] [save, only when nothing saves by itself] [search] [write or done]. Everything else lives in the app menu drawer. -->
  <header class="app-toolbar phone-toolbar">
    <button class="app-bar-button toolbar-menu" type="button" aria-label="Open menu" aria-haspopup="dialog" title="Menu" onclick={onOpenMenu}><Icon name="menu" size={24} /></button>
    {#if multiple}
      <button class="app-bar-title" type="button" aria-haspopup="dialog" aria-label={`${documentTitle ?? 'Documents'}${dirty ? ' (unsaved changes)' : ''} — ${documentCount} documents open, switch document`} onclick={onOpenSwitcher}>
        <span class="app-bar-heading">
          <span class="app-bar-name">{documentTitle}</span>{#if dirty}<span class="dirty-dot" aria-hidden="true"></span>{/if}
          <span class="app-bar-count" aria-hidden="true"><Icon name="chevronDown" size={16} /><span class="app-bar-badge">{documentCount}</span></span>
        </span>
        {#if documentSubtitle}<span class="app-bar-subtitle">{documentSubtitle}</span>{/if}
      </button>
    {:else}
      <div class="app-bar-title" title={documentPath}>
        <span class="app-bar-heading">
          <span class="app-bar-name">{documentTitle ?? 'Deltos Slate'}</span>{#if dirty}<span class="dirty-dot" role="img" aria-label="Unsaved changes"></span>{/if}
        </span>
        {#if documentSubtitle || (!documentTitle && workspaceName !== 'No folder open')}<span class="app-bar-subtitle">{documentSubtitle || workspaceName}</span>{/if}
      </div>
    {/if}
    {#if hasActiveDocument && dirty && onSave}
      <button class="app-bar-button toolbar-save" type="button" aria-label="Save" title="Save" onclick={onSave}><Icon name="save" size={24} /></button>
    {/if}
    <button class="app-bar-button command-trigger" type="button" aria-label="Search…" title="Search documents and commands" onclick={onOpenPalette}><Icon name="search" size={24} /></button>
    {#if hasActiveDocument}
      <button class="app-bar-button toolbar-edit" class:is-editing={editing} type="button" aria-label={editLabel} title={editing ? 'Done' : 'Write'} onclick={onToggleEditing}><Icon name={editing ? 'check' : 'edit'} size={24} /></button>
    {/if}
    {#if layout.kind === 'short' && screenRotation.available}
      <button class="app-bar-button toolbar-rotation" type="button" aria-label="Keep landscape" aria-pressed={screenRotation.mode !== 'auto'} title={screenRotation.mode === 'auto' ? 'Keep the screen in landscape' : 'Let the screen turn again'} onclick={() => void screenRotation.toggleLock(true)}><Icon name={screenRotation.mode === 'auto' ? 'screenAuto' : 'lock'} size={22} /></button>
    {/if}
  </header>
{:else}
  <header class="app-toolbar desktop-toolbar">
    <div class="nav-controls">
      <button class="icon-button" type="button" aria-label="Go back" title="Back (Alt+Left)" disabled={!canGoBack} onclick={onBack}><Icon name="back" size={18} /></button>
      <button class="icon-button" type="button" aria-label="Go forward" title="Forward (Alt+Right)" disabled={!canGoForward} onclick={onForward}><Icon name="forward" size={18} /></button>
    </div>
    <nav class="breadcrumb" aria-label="Location" title={documentTitle ? documentPath : undefined}>
      {#if crumbs.location}<span class="crumb-root">{crumbs.location}</span>{/if}
      {#if crumbs.location && crumbs.file}<span class="crumb-separator" aria-hidden="true"><Icon name="chevronRight" size={12} /></span>{/if}
      {#if crumbs.file}
        <span class="crumb-current" aria-current="page">{crumbs.file}</span>
        {#if dirty}<span class="dirty-dot" role="img" aria-label="Unsaved changes"></span>{/if}
        {#if saveState}<span class="save-state">{saveState}</span>{/if}
      {/if}
    </nav>
    <button class="command-trigger" type="button" aria-label={`Search… ${paletteShortcut}`} title="Search documents and commands" onclick={onOpenPalette}><Icon name="search" size={16} /> <span class="command-label">Search…</span> <kbd>{paletteShortcut}</kbd></button>
    {#if hasActiveDocument}
      <div class="view-switcher" role="tablist" aria-label="How to show the document">
        {#each views as item (item.id)}
          <button id={`view-${item.id}-tab`} type="button" role="tab" class:active={view === item.id} aria-selected={view === item.id} aria-controls="view-mode-panel" aria-keyshortcuts={item.id === 'read' || item.id === 'write' ? 'Control+E Meta+E' : undefined} tabindex={view === item.id ? 0 : -1} title={item.id === 'read' || item.id === 'write' ? `${item.hint} (${editShortcut})` : item.hint} onclick={() => onViewChange(item.id)} onkeydown={moveView}>{item.label}</button>
        {/each}
      </div>
    {/if}
    <button class="icon-button" type="button" aria-label="Open settings" title="Settings" onclick={onOpenSettings}><Icon name="settings" size={18} /></button>
  </header>
{/if}
