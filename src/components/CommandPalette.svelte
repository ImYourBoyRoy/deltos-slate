<script lang="ts">
  type PaletteCommand = readonly [string, () => void];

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
    <div class="palette-input"><span class="palette-glyph" aria-hidden="true"></span><input id="palette-input" role="combobox" aria-expanded="true" aria-haspopup="listbox" aria-controls={listboxId} aria-autocomplete="list" aria-activedescendant={activeOptionId} value={query} aria-label="Command search" placeholder="Type a command…" oninput={(event) => onQueryChange(event.currentTarget.value)} onkeydown={onKeydown} /></div>
    <div class="palette-list" id={listboxId} role="listbox" aria-label="Commands" bind:this={listElement}>{#each commands as [label, action], commandIndex}<button id={optionId(commandIndex)} class:active={commandIndex === index} type="button" role="option" aria-selected={commandIndex === index} tabindex="-1" onclick={() => onSelect(action)}>{label}<kbd aria-hidden="true" class="keycap keycap-enter"></kbd><span class="visually-hidden">Enter</span></button>{/each}</div>
    <div class="palette-footer"><span>Navigate</span><span><kbd aria-hidden="true" class="keycap keycap-up"></kbd><span class="visually-hidden">Arrow up</span><kbd aria-hidden="true" class="keycap keycap-down"></kbd><span class="visually-hidden">Arrow down</span> Select</span><span><kbd>Esc</kbd> Close</span></div>
  </div>
</div>
