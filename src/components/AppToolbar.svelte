<script lang="ts">
  import { layout } from '../lib/layout-policy.svelte';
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
    onOpenSettings,
    onOpenFiles,
    onOpenMenu,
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
    onOpenSettings: ToolbarAction;
    onOpenFiles?: ToolbarAction;
    onOpenMenu?: ToolbarAction;
    onOpenSwitcher?: ToolbarAction;
    onSave?: ToolbarAction;
  } = $props();

  const phone = $derived(layout.sidebarsAreDrawers);
  const multiple = $derived(documentCount > 1);
  const editLabel = $derived(editing ? 'Read — switch to reading view' : 'Edit — switch to visual editing');
</script>

{#if phone}
  <!-- Phone app bar: [menu] [title / subtitle] [search] [edit or done] [more]. Back/Forward and Settings live in the menu sheet. -->
  <header class="app-toolbar phone-toolbar">
    <button class="app-bar-button toolbar-files" type="button" aria-label="Open files" title="Files" onclick={onOpenFiles}><Icon name="menu" size={24} /></button>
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
    {#if hasActiveDocument}
      <button class="app-bar-button toolbar-edit" class:is-editing={editing} type="button" aria-label={editLabel} title={editing ? 'Done' : 'Edit'} onclick={onToggleEditing}><Icon name={editing ? 'check' : 'edit'} size={24} /></button>
    {/if}
    <button class="app-bar-button toolbar-more" type="button" aria-label="Menu" aria-haspopup="dialog" title="Menu" onclick={onOpenMenu}><Icon name="more" size={24} /></button>
  </header>
{:else}
  <header class="app-toolbar">
    <div class="nav-controls">
      <button class="icon-button" type="button" aria-label="Go back" title="Back (Alt+Left)" disabled={!canGoBack} onclick={onBack}><span class="nav-glyph nav-back" aria-hidden="true"></span></button>
      <button class="icon-button" type="button" aria-label="Go forward" title="Forward (Alt+Right)" disabled={!canGoForward} onclick={onForward}><span class="nav-glyph nav-forward" aria-hidden="true"></span></button>
    </div>
    <div class="breadcrumb" title={documentPath}>
      <span class="crumb-root">{workspaceName}</span>
      {#if documentTitle}
        <span class="crumb-separator">/</span><span class="crumb-current">{documentTitle}.md</span>
        {#if dirty}<span class="dirty-dot" title="Unsaved changes"></span>{/if}
      {/if}
    </div>
    <button class="command-trigger" type="button" aria-label={`Search or command… ${paletteShortcut}`} title="Search and command palette" onclick={onOpenPalette}><span class="command-glyph" aria-hidden="true"></span> <span class="command-label">Search or command…</span> <kbd>{paletteShortcut}</kbd></button>
    <button class="toolbar-edit" type="button" disabled={!hasActiveDocument} aria-label={editing ? 'Read — switch to reading view' : 'Edit — switch to visual editing'} onclick={onToggleEditing}>{editing ? 'Read' : 'Edit'}</button>
    <button class="icon-button" type="button" aria-label="Open settings" title="Settings" onclick={onOpenSettings}><span class="settings-glyph" aria-hidden="true"></span></button>
  </header>
{/if}
