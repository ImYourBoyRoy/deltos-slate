<script lang="ts">
  // ./src/components/DocumentLoading.svelte
  // Desktop loading state: a calm spinner and one line over a dimmed page. No
  // card, no progress rail, never a fabricated percentage. The phone variant is
  // restyled in mobile CSS from the same markup.
  import { formatDocumentBytes, type DocumentLoadingState } from '../lib/document-loading';

  let { loading }: { loading: DocumentLoadingState } = $props();
</script>

<div class="document-loading-overlay" role="status" aria-live="polite" aria-atomic="true">
  <section class="document-loading-card" aria-label={loading.phase === 'opening' ? 'Opening Markdown document' : 'Preparing rendered Markdown preview'}>
    <div class="document-loading-icon" aria-hidden="true">
      <span class="loading-spinner"></span>
    </div>
    <div class="document-loading-copy">
      <h2>{loading.title}</h2>
      <p>{loading.detail}</p>
      {#if loading.sourceBytes !== undefined}
        <small>{formatDocumentBytes(loading.sourceBytes)}</small>
      {/if}
    </div>
    <div class="document-loading-progress" aria-hidden="true"><span></span></div>
  </section>
</div>
