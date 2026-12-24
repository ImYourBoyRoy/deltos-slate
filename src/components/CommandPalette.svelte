<script lang="ts">
  import Icon from './Icon.svelte';

  /** [label, run, optional shortcut label]. */
  type PaletteCommand = readonly [string, () => void, string?];

  interface Props {
    commands: readonly PaletteCommand[];
    query: string;
    index: number;
    onQueryChange: (value: string) => void;
    onKeydown: (event: KeyboardEvent) => void;
    onSelect: (action: () => void) => void;
    onClose: () => void;
  }

  let { commands, query, index, onQueryChange, onKeydown, onSelect, onClose }: Props = $props();

  const listboxId = 'palette-listbox';
  const optionId = (position: number) => `palette-option-${position}`;
  let listElement = $state<HTMLElement>();
  let activeOptionId = $derived(commands.length && index >= 0 && index < commands.length ? optionId(index) : undefined);

  $effect(() => {
    // Keep the highlighted command visible while arrowing through a long list.
    if (!listElement || !activeOptionId) return;
    listElement.querySelector<HTMLElement>(`[id="${activeOptionId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  });
</script>

<div class="modal-backdrop" role="presentation" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette" tabindex="-1">
    <div class="palette-input"><Icon name="search" size={16} /><input id="palette-input" role="combobox" aria-expanded="true" aria-haspopup="listbox" aria-controls={listboxId} aria-autocomplete="list" aria-activedescendant={activeOptionId} value={query} aria-label="Command search" placeholder="Type a command…" spellcheck="false" autocomplete="off" oninput={(event) => onQueryChange(event.currentTarget.value)} onkeydown={onKeydown} /></div>
    <div class="palette-list" id={listboxId} role="listbox" aria-label="Commands" bind:this={listElement}>
      {#each commands as [label, action, shortcut], commandIndex}
        <button id={optionId(commandIndex)} class:active={commandIndex === index} type="button" role="option" aria-selected={commandIndex === index} tabindex="-1" onclick={() => onSelect(action)}><span class="palette-label">{label}</span>{#if shortcut}<span class="palette-shortcut" aria-hidden="true">{shortcut}</span>{/if}<kbd aria-hidden="true" class="keycap keycap-enter"></kbd></button>
      {/each}
      {#if !commands.length}
        <p class="palette-empty" role="status">No commands match “{query}”</p>
      {/if}
    </div>
    <div class="palette-footer"><span><kbd aria-hidden="true" class="keycap keycap-up"></kbd><kbd aria-hidden="true" class="keycap keycap-down"></kbd> Navigate</span><span><kbd aria-hidden="true" class="keycap keycap-enter"></kbd> Select</span><span><kbd>Esc</kbd> Close</span></div>
  </div>
</div>
