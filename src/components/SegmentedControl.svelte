<script lang="ts" generics="T extends string">
  import { nextRadioIndex } from '../lib/radio-group';

  interface Option {
    id: T;
    label: string;
  }
  interface Props {
    /** Accessible name of the group. */
    label: string;
    options: readonly Option[];
    value: T;
    onChange: (value: T) => void;
  }

  let { label, options, value, onChange }: Props = $props();
  let group: HTMLElement | undefined = $state();

  function onKeydown(event: KeyboardEvent, index: number): void {
    const rtl = group ? getComputedStyle(group).direction === 'rtl' : false;
    const next = nextRadioIndex(event.key, index, options.length, rtl);
    if (next === null) return;
    event.preventDefault();
    const option = options[next];
    if (!option) return;
    onChange(option.id);
    group?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  }
</script>

<div class="segmented" role="radiogroup" aria-label={label} bind:this={group}>
  {#each options as option, index (option.id)}
    <button
      type="button"
      role="radio"
      class="segment"
      aria-checked={option.id === value}
      aria-posinset={index + 1}
      aria-setsize={options.length}
      tabindex={option.id === value ? 0 : -1}
      onclick={() => onChange(option.id)}
      onkeydown={(event) => onKeydown(event, index)}>{option.label}</button>
  {/each}
</div>
