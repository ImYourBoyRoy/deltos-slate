<script lang="ts">
  import { useReadingPrefs } from '../lib/reading-prefs.svelte';

  interface Props {
    /** Opens Settings at the reading section; hidden when omitted. */
    onOpenSettings?: () => void;
  }

  let { onOpenSettings }: Props = $props();
  const prefs = useReadingPrefs();
</script>

<!-- Drop-in row for the Read-mode overflow menu and the phone reader sheet: a text-size stepper and a link to the full settings. -->
<div class="reading-quick" role="group" aria-label="Reading text size">
  <span class="reading-quick-label" id="reading-quick-label">Text size</span>
  <button type="button" class="reading-quick-step" aria-label="Smaller text" aria-describedby="reading-quick-value" disabled={!prefs.canDecreaseSize} onclick={() => prefs.stepSize(-1)}><span aria-hidden="true" class="reading-quick-a small">A</span></button>
  <output id="reading-quick-value" class="reading-quick-value" aria-live="polite" aria-labelledby="reading-quick-label">{prefs.size}%</output>
  <button type="button" class="reading-quick-step" aria-label="Larger text" aria-describedby="reading-quick-value" disabled={!prefs.canIncreaseSize} onclick={() => prefs.stepSize(1)}><span aria-hidden="true" class="reading-quick-a large">A</span></button>
  {#if onOpenSettings}
    <button type="button" class="reading-quick-more" onclick={onOpenSettings}>More reading settings…</button>
  {/if}
</div>
