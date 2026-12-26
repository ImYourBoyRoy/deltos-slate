<script lang="ts" module>
  import type { MarkdownProfile } from '../lib/types';

  export interface LiveFragmentContext {
    documentId: string;
    profile: MarkdownProfile;
    allowRemoteImages: boolean;
    /** Markdown to sanitized HTML, by the same renderer as the page. */
    render(markdown: string): Promise<string>;
  }
</script>

<script lang="ts">
  // One drawn piece of the writing page: the reading view's own component on a scrap of Markdown.
  import { untrack } from 'svelte';
  import MarkdownView from './MarkdownView.svelte';

  let { initial, context, onRendered }: { initial: string; context: LiveFragmentContext; onRendered: () => void } = $props();

  let markdown = untrack(() => initial);
  let html = $state('');
  let failed = $state(false);
  let drawn = $state(0);
  let version = 0;
  let timer: number | undefined;

  async function draw() {
    const wanted = ++version;
    try {
      const next = await context.render(markdown);
      if (wanted !== version) return;
      failed = false;
      if (next === html) onRendered();
      else { drawn += 1; html = next; }
    } catch {
      if (wanted === version) failed = true;
    }
  }

  /** Redraw after a pause, so typing in a diagram does not redraw it for every letter. */
  export function setMarkdown(next: string, soon = 180) {
    if (next === markdown && html) { onRendered(); return; }
    markdown = next;
    window.clearTimeout(timer);
    timer = window.setTimeout(draw, soon);
  }

  $effect(() => {
    void untrack(draw);
    return () => { version += 1; window.clearTimeout(timer); };
  });
</script>

{#if failed}
  <span class="cm-live-failed">This part could not be drawn.</span>
{:else if html}
  <MarkdownView {html} sourceMap={{ version: 1, sourceHash: `drawn:${drawn}`, spans: [] }} source={html} renderedSource={html} documentId={context.documentId} profile={context.profile} allowRemoteImages={context.allowRemoteImages} onRendered={() => onRendered()} />
{/if}
