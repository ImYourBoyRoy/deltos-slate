<script lang="ts">
  import {
    clampMediaPreviewZoom,
    nextMediaPreviewZoom,
    type MediaPreview as MediaPreviewData,
  } from '../lib/media-preview';
  import { layout } from '../lib/layout-policy.svelte';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';

  let { media, onClose }: {
    media: MediaPreviewData;
    onClose: () => void;
  } = $props();

  let zoom = $state(1);
  let previewLoading = $state(false);
  let previewError = $state(false);
  let previewAttempt = $state(0);
  let closeButton = $state<HTMLButtonElement | undefined>();
  let previousMediaKey = '';

  function mediaKey(value: MediaPreviewData): string {
    return value.kind === 'image'
      ? `image:${value.src}`
      : value.kind === 'diagram'
        ? `diagram:${value.svgMarkup}`
        : `${value.kind}:${value.src}`;
  }

  $effect(() => {
    const key = mediaKey(media);
    if (key === previousMediaKey) return;
    previousMediaKey = key;
    zoom = 1;
    previewLoading = media.kind === 'video' || media.kind === 'embed';
    previewError = false;
    closeButton?.focus();
  });

  const mediaTitleText = $derived(media.title ?? (media.kind === 'diagram' ? 'Diagram' : media.kind === 'video' ? 'Video' : media.kind === 'embed' ? 'Video embed' : 'Image'));

  function changeZoom(direction: -1 | 1) {
    zoom = clampMediaPreviewZoom(nextMediaPreviewZoom(zoom, direction));
  }

  function handleKeydown(event: KeyboardEvent) {
    // Keep the global shell shortcuts from closing or changing the view while
    // the preview owns focus.
    event.stopPropagation();
    // Focus containment and the inert background come from the native modal
    // <dialog>; only the preview's own shortcuts are handled here.
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      changeZoom(1);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      changeZoom(-1);
    } else if (event.key === '0') {
      event.preventDefault();
      zoom = 1;
    }
  }

  // Phone: a downward drag on the title bar dismisses the viewer (the close
  // button and Escape stay the accessible ways out).
  const DISMISS_DRAG = 72;
  let dragStartY: number | null = null;
  let dragOffset = $state(0);

  function dragStart(event: PointerEvent) {
    if (event.pointerType === 'mouse' || (event.target as HTMLElement | null)?.closest('button')) return;
    dragStartY = event.clientY;
    try {
      (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    } catch {
      // Not an active pointer (synthetic event): the drag still works without capture.
    }
  }

  function dragMove(event: PointerEvent) {
    if (dragStartY === null) return;
    dragOffset = Math.max(0, event.clientY - dragStartY);
  }

  function dragEnd() {
    if (dragStartY === null) return;
    const dismiss = dragOffset >= DISMISS_DRAG;
    dragStartY = null;
    dragOffset = 0;
    if (dismiss) onClose();
  }

  function zoomStyle() {
    return `transform: scale(${zoom});`;
  }

  function retryPreview() {
    previewError = false;
    previewLoading = media.kind === 'video' || media.kind === 'embed';
    previewAttempt += 1;
  }
</script>

<Dialog id="media-preview-dialog" class="media-preview-dialog" labelledby="media-preview-title" {onClose}>
  <div class="media-preview-body" style="display: contents" role="presentation" onkeydown={handleKeydown}>
    {#if layout.sidebarsAreDrawers}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <header
        class="media-preview-header media-preview-header-phone"
        style:transform={dragOffset ? `translateY(${dragOffset}px)` : undefined}
        onpointerdown={dragStart}
        onpointermove={dragMove}
        onpointerup={dragEnd}
        onpointercancel={dragEnd}
      >
        <button bind:this={closeButton} data-autofocus class="media-preview-close" type="button" aria-label="Close preview" title="Close preview" onclick={onClose}><Icon name="close" size={24} /></button>
        <h2 id="media-preview-title">{mediaTitleText}</h2>
      </header>
    {:else}
      <header class="media-preview-header">
        <div class="media-preview-heading">
          <span class="eyebrow">Preview</span>
          <h2 id="media-preview-title">{media.title ?? (media.kind === 'diagram' ? 'Diagram' : media.kind === 'video' ? 'Video' : media.kind === 'embed' ? 'Video embed' : 'Image')}</h2>
        </div>
        <button bind:this={closeButton} data-autofocus class="icon-button media-preview-close" type="button" aria-label="Close preview" title="Close preview (Esc)" onclick={onClose}>×</button>
      </header>
    {/if}

    <div class="media-preview-stage" class:is-loading={previewLoading} aria-busy={previewLoading} aria-label={`${media.alt}. Use the zoom controls to change the preview size.`}>
      {#if previewLoading}
        <div class="media-preview-loading" role="status" aria-live="polite"><span class="media-preview-loading-spinner" aria-hidden="true"></span>Loading preview…</div>
      {:else if previewError}
        <div class="media-preview-loading media-preview-loading-error" role="status">Preview could not be loaded.</div>
      {/if}
      {#key previewAttempt}
      {#if media.kind === 'diagram'}
        <div class="media-preview-art media-preview-diagram" style={zoomStyle()}>
          {@html media.svgMarkup}
        </div>
      {:else if media.kind === 'video'}
        <video class="media-preview-art media-preview-video" style={zoomStyle()} src={media.src} poster={media.poster} controls playsinline preload="metadata" aria-label={media.alt} onloadedmetadata={() => (previewLoading = false)} onerror={() => { previewLoading = false; previewError = true; }}>
          <track kind="captions" srclang="en" label="Captions" />
        </video>
      {:else if media.kind === 'embed'}
        <iframe class="media-preview-art media-preview-embed" style={zoomStyle()} src={media.src} title={media.title ?? media.alt} loading="eager" referrerpolicy="strict-origin-when-cross-origin" allow="fullscreen; picture-in-picture" allowfullscreen onload={() => (previewLoading = false)}></iframe>
      {:else}
        <img class="media-preview-art media-preview-image" style={zoomStyle()} src={media.src} alt={media.alt} draggable="false" onerror={() => { previewLoading = false; previewError = true; }} />
      {/if}
      {/key}
    </div>

    {#if layout.sidebarsAreDrawers}
      <footer class="media-preview-controls media-preview-controls-phone" aria-label="Preview controls">
        <button type="button" class="media-preview-icon" aria-label="Zoom out" title="Zoom out" onclick={() => changeZoom(-1)} disabled={zoom <= 0.5}><Icon name="minus" size={24} /></button>
        <button type="button" class="media-preview-zoom-level" aria-label={`Zoom ${Math.round(zoom * 100)}%, reset`} title="Reset zoom" onclick={() => (zoom = 1)} aria-live="polite">{Math.round(zoom * 100)}%</button>
        <button type="button" class="media-preview-icon" aria-label="Zoom in" title="Zoom in" onclick={() => changeZoom(1)} disabled={zoom >= 4}><Icon name="plus" size={24} /></button>
        {#if media.kind !== 'diagram'}<button type="button" class="media-preview-icon" aria-label="Reload preview" title="Reload preview" onclick={retryPreview}><Icon name="refresh" size={22} /></button>{/if}
      </footer>
    {:else}
      <footer class="media-preview-controls" aria-label="Preview controls">
        <button type="button" class="secondary-button" aria-label="Zoom out" title="Zoom out (-)" onclick={() => changeZoom(-1)} disabled={zoom <= 0.5}>−</button>
        <button type="button" class="media-preview-zoom-level" title="Reset zoom (0)" onclick={() => (zoom = 1)} aria-live="polite">{Math.round(zoom * 100)}%</button>
        <button type="button" class="secondary-button" aria-label="Zoom in" title="Zoom in (+)" onclick={() => changeZoom(1)} disabled={zoom >= 4}>+</button>
        <button type="button" class="secondary-button media-preview-reset" onclick={() => (zoom = 1)} disabled={zoom === 1}>Reset</button>
        {#if media.kind !== 'diagram'}<button type="button" class="secondary-button" onclick={retryPreview}>Reload preview</button>{/if}
        <span class="media-preview-hint">Scroll to inspect larger previews · Esc to close</span>
      </footer>
    {/if}
  </div>
</Dialog>
