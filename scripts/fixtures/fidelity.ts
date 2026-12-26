// Mounts the production MarkdownView (and its diagram preview) with HTML shaped like the Rust
// renderer's output, for the gate that checks how rich content looks under the packaged CSP.
import { mount } from 'svelte';
import MarkdownView from '../../src/components/MarkdownView.svelte';
import MediaPreview from '../../src/components/MediaPreview.svelte';
import type { MediaPreview as MediaPreviewData } from '../../src/lib/media-preview';
import '../../src/styles.css';

const alerts = ['note', 'tip', 'important', 'warning', 'caution']
  .map((kind) => `<div class="markdown-alert markdown-alert-${kind}"><p class="markdown-alert-title">${kind}</p><p>Body of the ${kind}.</p></div>`)
  .join('');
const cells = (tag: string, values: string[]) => values.map((value) => `<${tag}>${value}</${tag}>`).join('');
const html = `<p>Plain <code>code</code>.</p>${alerts}
<table id="aligned"><thead><tr><th>Name</th><th align="center">Mid</th><th align="right">Total</th></tr></thead><tbody><tr><td>A</td><td align="center">B</td><td align="right">1</td></tr></tbody></table>
<table id="wide"><thead><tr>${cells('th', ['Players', 'Pahoran', 'Guardians', 'Robbers', 'Usurper'])}</tr></thead><tbody><tr>${cells('td', ['4', '1', '0', '2', '1'])}</tr></tbody></table>
<p id="math">Math <span data-math-style="inline">\\frac{a^2}{b}=c</span> after.</p>
<pre><code class="language-mermaid">graph TD; A[Start here]-->B[Finish there];</code></pre>
<pre><code class="language-dot">digraph { A -> B }</code></pre>`;

mount(MarkdownView, {
  target: document.querySelector('#host')!,
  props: {
    html,
    source: 'fixture',
    renderedSource: 'fixture',
    sourceMap: { version: 1, sourceHash: 'sha256:fidelity-fixture', spans: [] },
    onOpenMedia: (media: MediaPreviewData) => {
      mount(MediaPreview, { target: document.body, props: { media, onClose: () => undefined } });
    },
  },
});
