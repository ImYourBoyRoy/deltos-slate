<script lang="ts">
  import type { MappedSpan } from '../lib/types';

  export type ContextMenuState = { x: number; y: number; mapId?: string | undefined; target?: { kind: 'link' | 'image'; target: string; mapId: string } | undefined };
  /** "list_item" becomes "List item". */
  const spanLabel = (kind: string): string => { const text = kind.replaceAll('_', ' '); return text.charAt(0).toUpperCase() + text.slice(1); };
  const safeBlockActionKinds = new Set(['paragraph', 'list_item', 'task_item', 'blockquote', 'alert', 'details']);

  let {
    contextMenu,
    contextSpan,
    contextTarget = null,
    hasActiveDocument,
    sheet = false,
    onKeydown,
    onCopyContextContent,
    onCopyContextMarkdown,
    onCopyContextText = () => undefined,
    onCopyContextFenceCode,
    onCopyContextValue,
    onOpenLink,
    onCopyHeadingLink,
    onReplaceImage,
    onRevealAsset,
    onChangeHeading,
    onOpenBlockTab,
    onEditBlock,
    onDeleteBlock,
    onDuplicateBlock,
    onRevealSource,
    onUnlink,
    onOpenSettings,
    onOpenAbout,
    onOpenFile,
    onOpenFolder,
    onRenderedView,
    onSourceView,
  }: {
    contextMenu: ContextMenuState | null;
    contextSpan: MappedSpan | null | undefined;
    contextTarget?: { kind: 'link' | 'image'; target: string; mapId: string } | null;
    hasActiveDocument: boolean;
    /** A phone's long press on a link or picture: a short bottom sheet. */
    sheet?: boolean;
    onKeydown: (event: KeyboardEvent) => void;
    onCopyContextContent: () => void;
    onCopyContextMarkdown: () => void;
    onCopyContextText?: () => void;
    onCopyContextFenceCode: () => void;
    onCopyContextValue: (value: string, label: string) => void;
    onOpenLink: () => void;
    onCopyHeadingLink: () => void;
    onReplaceImage: () => void;
    onRevealAsset: () => void;
    onChangeHeading: (level: number) => void;
    onOpenBlockTab: () => void;
    onEditBlock: () => void;
    onDeleteBlock: () => void;
    onDuplicateBlock: () => void;
    onRevealSource: () => void;
    onUnlink: () => void;
    onOpenSettings: () => void;
    onOpenAbout: () => void;
    onOpenFile: () => void;
    onOpenFolder: () => void;
    onRenderedView: () => void;
    onSourceView: () => void;
  } = $props();
</script>

{#if contextMenu && sheet && contextTarget}
  <div class="file-menu-scrim" aria-hidden="true"></div>
  <div class="context-menu file-menu" role="menu" tabindex="-1" aria-label={contextTarget.kind === 'link' ? 'Link actions' : 'Picture actions'} onpointerdown={(event) => event.stopPropagation()} oncontextmenu={(event) => { event.preventDefault(); event.stopPropagation(); }} onkeydown={onKeydown}>
    <div class="file-menu-title" aria-hidden="true">{contextTarget.target}</div>
    <button id="context-menu-first-item" type="button" role="menuitem" onclick={onOpenLink}>{contextTarget.kind === 'link' ? 'Open link' : 'Open picture'}</button>
    <button type="button" role="menuitem" onclick={() => onCopyContextValue(contextTarget.target, contextTarget.kind === 'link' ? 'the link' : 'the picture address')}>{contextTarget.kind === 'link' ? 'Copy link' : 'Copy picture address'}</button>
  </div>
{:else if contextMenu}
  <div class="context-menu" role="menu" tabindex="-1" aria-label="Deltos Slate actions" style={`left: ${contextMenu.x}px; top: ${contextMenu.y}px`} onpointerdown={(event) => event.stopPropagation()} oncontextmenu={(event) => event.stopPropagation()} onkeydown={onKeydown}>
    {#if contextSpan}
      <div class="context-menu-label">{spanLabel(contextSpan.kind)}</div>
      <button id="context-menu-first-item" type="button" role="menuitem" onclick={onCopyContextMarkdown}>Copy Markdown</button>
      <button type="button" role="menuitem" onclick={onCopyContextText}>Copy rendered text</button>
      {#if contextSpan.kind === 'heading'}
        <div class="context-menu-subtitle">Change heading level</div>
        <div class="context-heading-grid">
          {#each [1, 2, 3, 4, 5, 6] as level}
            <button type="button" role="menuitem" aria-label={`Change to heading ${level}`} onclick={() => onChangeHeading(level)}>H{level}</button>
          {/each}
          <button type="button" role="menuitem" onclick={() => onChangeHeading(0)}>P</button>
        </div>
        <button type="button" role="menuitem" onclick={onDuplicateBlock}>Duplicate heading</button>
        <button type="button" role="menuitem" onclick={onCopyHeadingLink}>Copy heading link</button>
        <button type="button" role="menuitem" class="danger" onclick={onDeleteBlock}>Delete heading</button>
      {:else if contextSpan.kind === 'link'}
        {#if typeof contextSpan.attrs.target === 'string'}
          <button type="button" role="menuitem" onclick={onOpenLink}>Open link</button>
          <button type="button" role="menuitem" onclick={() => onCopyContextValue(String(contextSpan?.attrs.target ?? ''), 'the link URL')}>Copy link URL</button>
        {/if}
        <button type="button" role="menuitem" onclick={onEditBlock}>Edit link in Block ribbon</button>
        <button type="button" role="menuitem" onclick={onUnlink}>Unlink</button>
      {:else if contextSpan.kind === 'image'}
        {#if contextTarget?.kind === 'image'}
          <button type="button" role="menuitem" onclick={onOpenLink}>Open image URL</button>
          <button type="button" role="menuitem" onclick={() => onCopyContextValue(contextTarget.target, 'the image URL')}>Copy image URL</button>
        {/if}
        <button type="button" role="menuitem" onclick={onEditBlock}>Edit image in Block ribbon</button>
        <button type="button" role="menuitem" onclick={onReplaceImage}>Replace image</button>
        <button type="button" role="menuitem" onclick={onRevealAsset}>Reveal asset</button>
        <button type="button" role="menuitem" class="danger" onclick={onDeleteBlock}>Delete image</button>
      {:else if contextSpan.kind === 'code_block' || contextSpan.kind === 'diagram'}
        <button type="button" role="menuitem" onclick={onOpenBlockTab}>Edit language in Block ribbon</button>
        <button type="button" role="menuitem" onclick={onCopyContextFenceCode}>Copy code</button>
        <button type="button" role="menuitem" class="danger" onclick={onDeleteBlock}>Delete code block</button>
      {:else if contextSpan.kind === 'table'}
        <button type="button" role="menuitem" onclick={onOpenBlockTab}>Open table tools in Block ribbon</button>
        <button type="button" role="menuitem" class="danger" onclick={onDeleteBlock}>Delete table</button>
      {:else if safeBlockActionKinds.has(contextSpan.kind)}
        <button type="button" role="menuitem" onclick={onDuplicateBlock}>Duplicate block</button>
        <button type="button" role="menuitem" class="danger" onclick={onDeleteBlock}>Delete block</button>
      {:else if contextTarget?.kind === 'link'}
        <button type="button" role="menuitem" onclick={onOpenLink}>Open link</button>
        <button type="button" role="menuitem" onclick={() => onCopyContextValue(contextTarget.target, 'the link URL')}>Copy link URL</button>
      {:else if contextTarget?.kind === 'image'}
        <button type="button" role="menuitem" onclick={onOpenLink}>Open image URL</button>
        <button type="button" role="menuitem" onclick={() => onCopyContextValue(contextTarget.target, 'the image URL')}>Copy image URL</button>
      {/if}
      <button type="button" role="menuitem" onclick={onRevealSource}>Edit in Raw</button>
      <div class="context-menu-divider" role="separator"></div>
      <button type="button" role="menuitem" onclick={onOpenFile}>Open file</button>
      <button type="button" role="menuitem" onclick={onOpenFolder}>Open folder</button>
      {#if hasActiveDocument}
        <button type="button" role="menuitem" onclick={onRenderedView}>Rendered view</button>
        <button type="button" role="menuitem" onclick={onSourceView}>Raw view</button>
      {/if}
      <button type="button" role="menuitem" onclick={onOpenSettings}>Settings</button>
      <button type="button" role="menuitem" onclick={onOpenAbout}>About Deltos Slate</button>
    {:else}
      <button id="context-menu-first-item" type="button" role="menuitem" onclick={onCopyContextContent}>Copy {hasActiveDocument ? 'source or selection' : 'selection'}</button>
      <button type="button" role="menuitem" onclick={onOpenFile}>Open file</button>
      <button type="button" role="menuitem" onclick={onOpenFolder}>Open folder</button>
      {#if hasActiveDocument}
        <button type="button" role="menuitem" onclick={onRenderedView}>Rendered view</button>
        <button type="button" role="menuitem" onclick={onSourceView}>Raw view</button>
      {/if}
      <button type="button" role="menuitem" onclick={onOpenSettings}>Settings</button>
      <button type="button" role="menuitem" onclick={onOpenAbout}>About Deltos Slate</button>
    {/if}
  </div>
{/if}
