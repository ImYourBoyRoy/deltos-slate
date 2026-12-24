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
  import type { ViewMode } from '../lib/types';
  import { VIEW_MODE_LABELS, viewModeTitle } from '../lib/view-labels';
  import Icon from './Icon.svelte';

  type ToolbarAction = () => void;

  let {
    workspaceName = 'No folder open',
    documentPath = 'No folder open',
    documentTitle,
    documentSubtitle = '',
    documentCount = 0,
    dirty = false,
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
    onToggleView,
    viewMode = 'rendered',
    onOpenSwitcher,
    onSave,
  }: {
    workspaceName?: string;
    documentPath?: string;
    documentTitle?: string | undefined;
    /** Phone app bar: one muted line under the title (folder, "Imported copy"). */
    documentSubtitle?: string;
    /** Phone app bar: how many documents are open (the title opens the switcher when > 1). */
    documentCount?: number;
    dirty?: boolean;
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
    /** Phone: one-tap Rendered <-> Raw toggle (hidden while editing and with no document). */
    onToggleView?: ToolbarAction;
    /** The view currently showing; the toggle's icon names the view a tap switches to. */
    viewMode?: ViewMode;
    onOpenSwitcher?: ToolbarAction;
    onSave?: ToolbarAction;
  } = $props();

  const phone = $derived(layout.sidebarsAreDrawers);
  const multiple = $derived(documentCount > 1);
  const toRaw = $derived(viewMode === 'rendered');
  const viewToggleLabel = $derived(`Switch to ${viewModeTitle(toRaw ? 'source' : 'rendered')}`);
  const editLabel = $derived(editing ? 'Read — switch to reading view' : 'Edit — switch to visual editing');
  const crumbs = $derived(breadcrumbParts(workspaceName, documentPath, documentTitle));
</script>

{#if phone}
  <!-- Phone app bar: [menu] [title / subtitle] [save] [search] [Rendered/Raw] [edit or done]. Everything else (Files, Back/Forward, Settings, Split, full screen) lives in the app menu drawer. -->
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
          <span class="app-bar-name">{documentTitle ?? 'Markdown'}</span>{#if dirty}<span class="dirty-dot" role="img" aria-label="Unsaved changes"></span>{/if}
        </span>
        {#if documentSubtitle || (!documentTitle && workspaceName !== 'No folder open')}<span class="app-bar-subtitle">{documentSubtitle || workspaceName}</span>{/if}
      </div>
    {/if}
    {#if hasActiveDocument && dirty && onSave}
      <button class="app-bar-button toolbar-save" type="button" aria-label="Save" title="Save" onclick={onSave}><Icon name="save" size={24} /></button>
    {/if}
    <button class="app-bar-button command-trigger" type="button" aria-label="Search or command…" title="Search and commands" onclick={onOpenPalette}><Icon name="search" size={24} /></button>
    {#if hasActiveDocument && !editing && onToggleView}
      <button class="app-bar-button toolbar-view" type="button" aria-label={viewToggleLabel} title={VIEW_MODE_LABELS[toRaw ? 'source' : 'rendered']} onclick={onToggleView}><Icon name={toRaw ? 'source' : 'reader'} size={24} /></button>
    {/if}
    {#if hasActiveDocument}
      <button class="app-bar-button toolbar-edit" class:is-editing={editing} type="button" aria-label={editLabel} title={editing ? 'Done' : 'Edit'} onclick={onToggleEditing}><Icon name={editing ? 'check' : 'edit'} size={24} /></button>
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
      {/if}
    </nav>
    <button class="command-trigger" type="button" aria-label={`Search or command… ${paletteShortcut}`} title="Search files and run commands" onclick={onOpenPalette}><Icon name="search" size={16} /> <span class="command-label">Search or command…</span> <kbd>{paletteShortcut}</kbd></button>
    <button class="toolbar-edit" type="button" disabled={!hasActiveDocument} aria-label={editLabel} aria-keyshortcuts="Control+E Meta+E" title={editing ? `Back to reading (${editShortcut})` : `Edit this document (${editShortcut})`} onclick={onToggleEditing}><Icon name={editing ? 'reader' : 'edit'} size={16} />{editing ? 'Read' : 'Edit'}</button>
    <button class="icon-button" type="button" aria-label="Open settings" title="Settings" onclick={onOpenSettings}><Icon name="settings" size={18} /></button>
  </header>
{/if}
