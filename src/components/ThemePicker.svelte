<script lang="ts">
  import { useAppSettings } from '../lib/app-settings.svelte';
  import { nextRadioIndex } from '../lib/radio-group';
  import { THEME_GROUPS, THEMES, type ThemeDefinition } from '../lib/themes';

  const settings = useAppSettings();
  let picker: HTMLElement | undefined = $state();

  const groups = THEME_GROUPS.map((group) => ({
    ...group,
    themes: THEMES.filter((theme) => theme.group === group.id),
  })).filter((group) => group.themes.length > 0);

  function describe(theme: ThemeDefinition): string {
    const group = THEME_GROUPS.find((entry) => entry.id === theme.group)?.label ?? '';
    return `${group}. ${theme.description}`;
  }

  function onKeydown(event: KeyboardEvent, index: number): void {
    const rtl = picker ? getComputedStyle(picker).direction === 'rtl' : false;
    const next = nextRadioIndex(event.key, index, THEMES.length, rtl);
    if (next === null) return;
    event.preventDefault();
    const theme = THEMES[next];
    if (!theme) return;
    settings.setTheme(theme.id);
    picker?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  }
</script>

{#snippet mock()}
  <i class="sw-rail"></i><i class="sw-title"></i><i class="sw-line"></i><i class="sw-line short"></i><i class="sw-accent"></i>
{/snippet}

<div class="theme-picker" role="radiogroup" aria-label="Theme" bind:this={picker}>
  {#each groups as group (group.id)}
    <div class="theme-group">
      <p class="theme-group-label" aria-hidden="true">{group.label}</p>
      <div class="theme-options">
        {#each group.themes as theme (theme.id)}
          {@const index = THEMES.indexOf(theme)}
          <button
            type="button"
            role="radio"
            class="theme-option"
            aria-checked={settings.theme === theme.id}
            aria-posinset={index + 1}
            aria-setsize={THEMES.length}
            aria-describedby="theme-desc-{theme.id}"
            tabindex={settings.theme === theme.id ? 0 : -1}
            data-theme-id={theme.id}
            onclick={() => settings.setTheme(theme.id)}
            onkeydown={(event) => onKeydown(event, index)}>
            {#if theme.id === 'system'}
              <span class="theme-swatch theme-swatch-system" aria-hidden="true">
                <span class="swatch-half" data-theme-preview="mist">{@render mock()}</span>
                <span class="swatch-half swatch-half-dark" data-theme-preview="slate">{@render mock()}</span>
              </span>
            {:else}
              <span class="theme-swatch" data-theme-preview={theme.id} aria-hidden="true">{@render mock()}</span>
            {/if}
            <span class="theme-name">{theme.label}</span>
          </button>
        {/each}
      </div>
    </div>
  {/each}
  {#each THEMES as theme (theme.id)}
    <span id="theme-desc-{theme.id}" hidden>{describe(theme)}</span>
  {/each}
</div>
