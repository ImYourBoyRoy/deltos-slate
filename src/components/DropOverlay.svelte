<script lang="ts">
  // ./src/components/DropOverlay.svelte
  // Shown while files are dragged over the window. Native code reports only counts (never a path), so
  // this can say "Drop to open" and what kind, without naming the files. It never takes pointer events:
  // the drop itself is handled natively, and the editor's own image drop keeps working underneath.
  import type { DropPrompt } from '../lib/drop-state';
  import EmptyState from './EmptyState.svelte';

  let { prompt }: { prompt: DropPrompt } = $props();
</script>

<div class={['drop-overlay', prompt.tone]} data-testid="drop-overlay">
  <EmptyState icon={prompt.icon} title={prompt.title} detail={prompt.detail} role="status" class="drop-card" />
</div>
