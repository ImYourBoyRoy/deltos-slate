<script lang="ts">
  // ./src/components/FileMenu.svelte
  // Actions for one row of the workspace tree (right-click, Shift+F10 or the
  // row's More button). Looks and behaves like the document context menu.
  import { onMount } from 'svelte';
  import { clampMenuPosition } from '../lib/app-dom';
  import { parentFolder, RECENTLY_DELETED, type FileActions } from '../lib/file-actions.svelte';
  import { layout } from '../lib/layout-policy.svelte';
  import type { FileNode } from '../lib/types';

  interface Props {
    node: FileNode;
    x: number;
    y: number;
    actions: FileActions;
    revealLabel: string;
    pinned: boolean;
    onOpen: (node: FileNode) => void;
    onTogglePin: (node: FileNode) => void;
  }

  let { node, x, y, actions, revealLabel, pinned, onOpen, onTogglePin }: Props = $props();

  let element = $state<HTMLElement>();
  let place = $state<{ x: number; y: number } | null>(null);
  const at = $derived(place ?? { x, y });
  const isRoot = $derived(node.relativePath === '');
  const deleted = $derived(actions.isDeleted(node));

  onMount(() => {
    const opener = document.activeElement;
    const rect = element?.getBoundingClientRect();
    if (rect) place = clampMenuPosition({ x, y }, { width: rect.width, height: rect.height }, { width: window.innerWidth, height: window.innerHeight });
    element?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      // A dialog that opened from here takes focus itself and returns it later.
      if (!actions.dialog && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  });

  const close = () => { actions.menu = null; };
  const pick = (action: () => void) => () => { close(); action(); };

  function onKeydown(event: KeyboardEvent) {
    const items = [...(element?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 + items.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      items[next % items.length]?.focus();
    }
  }
</script>

<svelte:window onpointerdown={(event) => { if (event.target instanceof Node && !element?.contains(event.target)) close(); }} onblur={close} onresize={close} />

{#if layout.sidebarsAreDrawers}<div class="file-menu-scrim" aria-hidden="true"></div>{/if}
<div bind:this={element} class="context-menu file-menu" role="menu" tabindex="-1" aria-label={`Actions for ${node.name}`} style={`left: ${at.x}px; top: ${at.y}px`} onkeydown={onKeydown} oncontextmenu={(event) => { event.preventDefault(); event.stopPropagation(); }}>
  {#if layout.sidebarsAreDrawers}<div class="file-menu-title" aria-hidden="true">{node.name}</div>{/if}
  {#if !node.isDirectory}<button type="button" role="menuitem" onclick={pick(() => onOpen(node))}>Open</button>{/if}
  {#if deleted}
    {#if node.relativePath !== RECENTLY_DELETED}<button type="button" role="menuitem" onclick={() => void actions.restore(node)}>Restore</button>{/if}
  {:else}
  <button type="button" role="menuitem" onclick={() => actions.open({ kind: 'new', folder: node.isDirectory ? node.relativePath : parentFolder(node.relativePath) })}>New document{node.isDirectory && !isRoot ? ' here' : ''}…</button>
  {#if !isRoot}
    <div class="context-menu-divider" role="separator"></div>
    <button type="button" role="menuitem" onclick={() => actions.open({ kind: 'rename', node })}>Rename…</button>
    <button type="button" role="menuitem" onclick={() => actions.open({ kind: 'move', node })}>Move…</button>
    {#if !node.isDirectory}
      <button type="button" role="menuitem" onclick={() => void actions.duplicate(node)}>Duplicate</button>
      <button type="button" role="menuitem" onclick={pick(() => onTogglePin(node))}>{pinned ? 'Unpin' : 'Pin to Recent'}</button>
    {/if}
  {/if}
  {/if}
  {#if !layout.sidebarsAreDrawers}<button type="button" role="menuitem" onclick={() => void actions.reveal(node)}>{revealLabel}</button>{/if}
  {#if !isRoot}
    <div class="context-menu-divider" role="separator"></div>
    <button type="button" role="menuitem" class="danger" onclick={() => actions.open({ kind: 'trash', node })}>{layout.sidebarsAreDrawers ? 'Delete…' : 'Move to trash…'}</button>
  {/if}
</div>
