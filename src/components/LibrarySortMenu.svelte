<script lang="ts">
  /**
   * How the workspace tree is ordered: by name or by date modified, in either
   * direction, folders first or mixed. A small menu of radio and checkbox
   * items; the choice is saved natively and applies to every workspace.
   */
  import { tick } from 'svelte';
  import { library } from '../lib/library.svelte';
  import Icon from './Icon.svelte';

  let { size = 15 }: { size?: number } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  let menu = $state<HTMLElement>();

  const byName = $derived(library.prefs.sort === 'name');
  const orders = $derived(byName
    ? ([['asc', 'A to Z'], ['desc', 'Z to A']] as const)
    : ([['desc', 'Newest first'], ['asc', 'Oldest first']] as const));
  const summary = $derived(byName
    ? (library.prefs.direction === 'asc' ? 'name, A to Z' : 'name, Z to A')
    : (library.prefs.direction === 'desc' ? 'date modified, newest first' : 'date modified, oldest first'));

  const items = () => (menu ? [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')] : []);

  async function show() {
    open = true;
    await tick();
    (menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus();
  }

  function close(restoreFocus = true) {
    open = false;
    if (restoreFocus) trigger?.focus();
  }

  function onKeydown(event: KeyboardEvent) {
    const all = items();
    const index = all.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); all[(index + 1) % all.length]?.focus(); break;
      case 'ArrowUp': event.preventDefault(); all[(index - 1 + all.length) % all.length]?.focus(); break;
      case 'Home': event.preventDefault(); all[0]?.focus(); break;
      case 'End': event.preventDefault(); all.at(-1)?.focus(); break;
      case 'Escape': event.preventDefault(); event.stopPropagation(); close(); break;
      case 'Tab': close(false); break;
      default:
    }
  }

  function onFocusOut(event: FocusEvent) {
    const next = event.relatedTarget;
    if (open && next instanceof Node && !menu?.contains(next) && next !== trigger) open = false;
  }
</script>

<span class="sort-menu-wrap" onfocusout={onFocusOut}>
  <button
    bind:this={trigger}
    class="sort-trigger"
    type="button"
    aria-label={`Sort files (${summary})`}
    title={`Sort files: ${summary}`}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={() => (open ? close(false) : void show())}
  ><Icon name="sort" {size} /></button>
  {#if open}
    <div bind:this={menu} class="sort-menu" role="menu" aria-label="Sort files" tabindex="-1" onkeydown={onKeydown}>
      <div role="group" aria-label="Sort by">
        <button type="button" role="menuitemradio" aria-checked={byName} onclick={() => library.setSort('name')}><span class="sort-check" aria-hidden="true">{#if byName}<Icon name="check" size={14} />{/if}</span>Name</button>
        <button type="button" role="menuitemradio" aria-checked={!byName} onclick={() => library.setSort('modified')}><span class="sort-check" aria-hidden="true">{#if !byName}<Icon name="check" size={14} />{/if}</span>Date modified</button>
      </div>
      <div class="sort-sep" role="separator"></div>
      <div role="group" aria-label="Order">
        {#each orders as [direction, label] (direction)}
          <button type="button" role="menuitemradio" aria-checked={library.prefs.direction === direction} onclick={() => { if (library.prefs.direction !== direction) library.toggleDirection(); }}><span class="sort-check" aria-hidden="true">{#if library.prefs.direction === direction}<Icon name="check" size={14} />{/if}</span>{label}</button>
        {/each}
      </div>
      <div class="sort-sep" role="separator"></div>
      <button type="button" role="menuitemcheckbox" aria-checked={library.prefs.foldersFirst} onclick={() => library.setFoldersFirst(!library.prefs.foldersFirst)}><span class="sort-check" aria-hidden="true">{#if library.prefs.foldersFirst}<Icon name="check" size={14} />{/if}</span>Folders first</button>
    </div>
  {/if}
</span>
