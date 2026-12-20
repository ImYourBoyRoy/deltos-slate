<script module lang="ts">
  import { SvelteSet } from 'svelte/reactivity';

  /** Shared roving-focus / selection / expansion state for one whole tree. */
  export class FileTreeState {
    collapsed = new SvelteSet<string>();
    focusId = $state('');
    selectedId = $state('');
  }

  const TREE_CONTEXT = Symbol('markdown-desktop-file-tree');
  const TYPEAHEAD_RESET_MS = 600;
</script>

<script lang="ts">
  import { getContext, setContext } from 'svelte';
  import type { FileNode } from '../lib/types';
  import FileTree from './FileTree.svelte';
  import Icon from './Icon.svelte';
  import { layout } from '../lib/layout-policy.svelte';

  interface Props {
    node: FileNode;
    onOpen?: (node: FileNode) => void;
    level?: number;
  }

  let { node, onOpen = () => undefined, level = 1 }: Props = $props();

  // The first (level 1) instance owns the tree-wide state; nested instances
  // inherit it. Context is resolved once during initialisation by design.
  const inherited = getContext<FileTreeState | undefined>(TREE_CONTEXT);
  const tree: FileTreeState = inherited ?? setContext(TREE_CONTEXT, new FileTreeState());

  let treeElement = $state<HTMLElement>();
  let typeahead = '';
  let typeaheadTimer: number | undefined;

  const phone = $derived(layout.sidebarsAreDrawers);
  let expanded = $derived(!tree.collapsed.has(node.id));
  let tabbable = $derived(tree.focusId === node.id);

  $effect(() => {
    // Roving tabindex needs exactly one tab stop. A refresh can drop the node
    // that held it, so re-seat it on the root when nothing is tabbable.
    if (level !== 1 || !treeElement) return;
    void tree.focusId;
    void node;
    if (!treeElement.querySelector('[role="treeitem"][tabindex="0"]')) tree.focusId = node.id;
  });

  $effect(() => () => {
    if (typeaheadTimer !== undefined) window.clearTimeout(typeaheadTimer);
  });

  function setExpanded(id: string, open: boolean) {
    if (open) tree.collapsed.delete(id);
    else tree.collapsed.add(id);
  }

  function items(): HTMLElement[] {
    return treeElement ? [...treeElement.querySelectorAll<HTMLElement>('[role="treeitem"]')] : [];
  }

  function focusItem(element: HTMLElement | undefined) {
    if (!element) return;
    tree.focusId = element.dataset.nodeId ?? tree.focusId;
    element.focus();
  }

  function levelOf(element: HTMLElement): number {
    return Number(element.getAttribute('aria-level')) || 1;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const current = event.target instanceof Element
      ? event.target.closest<HTMLElement>('[role="treeitem"]')
      : null;
    if (!current || !treeElement?.contains(current)) return;
    const all = items();
    const index = all.indexOf(current);
    if (index < 0) return;
    const isFolder = current.hasAttribute('aria-expanded');
    const open = current.getAttribute('aria-expanded') === 'true';
    const id = current.dataset.nodeId ?? '';
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusItem(all[Math.min(all.length - 1, index + 1)]);
        return;
      case 'ArrowUp':
        event.preventDefault();
        focusItem(all[Math.max(0, index - 1)]);
        return;
      case 'Home':
        event.preventDefault();
        focusItem(all[0]);
        return;
      case 'End':
        event.preventDefault();
        focusItem(all[all.length - 1]);
        return;
      case 'ArrowRight':
        event.preventDefault();
        if (!isFolder) return;
        if (!open) setExpanded(id, true);
        else {
          const child = all[index + 1];
          if (child && levelOf(child) === levelOf(current) + 1) focusItem(child);
        }
        return;
      case 'ArrowLeft': {
        event.preventDefault();
        if (isFolder && open) {
          setExpanded(id, false);
          return;
        }
        const wanted = levelOf(current) - 1;
        for (let candidate = index - 1; candidate >= 0 && wanted >= 1; candidate -= 1) {
          const ancestor = all[candidate];
          if (ancestor && levelOf(ancestor) === wanted) {
            focusItem(ancestor);
            return;
          }
        }
        return;
      }
      default:
        if (event.key.length === 1 && event.key !== ' ') {
          typeahead += event.key.toLowerCase();
          if (typeaheadTimer !== undefined) window.clearTimeout(typeaheadTimer);
          typeaheadTimer = window.setTimeout(() => { typeahead = ''; typeaheadTimer = undefined; }, TYPEAHEAD_RESET_MS);
          const ordered = [...all.slice(index + (typeahead.length > 1 ? 0 : 1)), ...all.slice(0, index + 1)];
          const match = ordered.find((item) => (item.dataset.nodeName ?? '').toLowerCase().startsWith(typeahead));
          if (match) {
            event.preventDefault();
            focusItem(match);
          }
        }
    }
  }

  function handleFocusIn(event: FocusEvent) {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="treeitem"]') : null;
    if (row?.dataset.nodeId) tree.focusId = row.dataset.nodeId;
  }

  function openFile() {
    tree.selectedId = node.id;
    tree.focusId = node.id;
    onOpen(node);
  }
</script>

{#snippet rows()}
  {#if node.isDirectory}
    <button class="tree-row folder" type="button" role="treeitem" data-node-id={node.id} data-node-name={node.name} aria-level={level} aria-selected="false" aria-expanded={expanded} aria-label={`${node.name} folder`} tabindex={tabbable ? 0 : -1} onclick={() => { tree.focusId = node.id; setExpanded(node.id, !expanded); }}>
      {#if phone}
        <span class="chevron" class:open={expanded} aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
        <span class="file-icon" aria-hidden="true"><Icon name="folder" size={22} /></span>
      {:else}
        <span class="chevron" class:open={expanded} aria-hidden="true">›</span>
        <span class="file-icon" aria-hidden="true">{expanded ? '⌄' : '›'}</span>
      {/if}
      <span class="name">{node.name}</span>
    </button>
    {#if expanded}
      <div class="tree-children">
        {#each node.children as child (child.id)}
          <FileTree node={child} {onOpen} level={level + 1} />
        {/each}
      </div>
    {/if}
  {:else}
    <button class="tree-row file" type="button" role="treeitem" data-node-id={node.id} data-node-name={node.name} aria-level={level} aria-selected={tree.selectedId === node.id} aria-label={`Open ${node.name}`} title={node.relativePath} tabindex={tabbable ? 0 : -1} onclick={openFile}>
      <span class="file-icon" aria-hidden="true">{#if phone}<Icon name="file" size={22} />{:else}◈{/if}</span>
      <span class="name">{node.name}</span>
    </button>
  {/if}
{/snippet}

{#if level === 1}
  <!-- Focus lives on the roving treeitems; the tree element only receives their bubbled key/focus events. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_interactive_supports_focus -->
  <div class="tree-group" role="tree" aria-label="Workspace files" bind:this={treeElement} onkeydown={handleKeydown} onfocusin={handleFocusIn}>
    {@render rows()}
  </div>
{:else if node.isDirectory}
  <div class="tree-group" role="group">
    {@render rows()}
  </div>
{:else}
  {@render rows()}
{/if}
