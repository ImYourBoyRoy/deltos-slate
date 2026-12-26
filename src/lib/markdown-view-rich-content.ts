import { drawnFenceLabel } from './drawn-fences';
import DOMPurify from 'dompurify';
import { setStyledMarkup } from './csp-nonce';
import type { TextSelection } from './formatting';
import type { MediaPreview } from './media-preview';
import type { MarkdownProfile } from './types';
import { createSliceScheduler, DEFAULT_SLICE_BUDGET_MS, Slice, yieldToMain } from './task-scheduler';


type GraphvizModule = typeof import('@viz-js/viz');
type MermaidModule = typeof import('mermaid');

const GRAPHVIZ_ASSET_URL = '/vendor/graphviz.js';
const MERMAID_ASSET_URL = '/vendor/mermaid.js';

async function loadGraphviz(): Promise<GraphvizModule> {
  return (await import(/* @vite-ignore */ GRAPHVIZ_ASSET_URL)) as GraphvizModule;
}

type GraphvizInstance = Awaited<ReturnType<GraphvizModule['instance']>>;
let graphvizInstancePromise: Promise<GraphvizInstance> | undefined;

async function loadGraphvizInstance(): Promise<GraphvizInstance> {
  if (!graphvizInstancePromise) {
    graphvizInstancePromise = loadGraphviz()
      .then(({ instance }) => instance())
      .catch((error) => {
        // A failed optional load must remain retryable after a transient asset
        // or WebView failure; do not poison every later diagram render.
        graphvizInstancePromise = undefined;
        throw error;
      });
  }
  return graphvizInstancePromise;
}

async function loadMermaid(): Promise<MermaidModule> {
  if (import.meta.env.DEV) return (await import('mermaid')) as MermaidModule;
  return (await import(/* @vite-ignore */ MERMAID_ASSET_URL)) as MermaidModule;
}

export interface RichContentContext {
  host: HTMLElement;
  profile: MarkdownProfile;
  isCurrentRender: () => boolean;
  getExternalSourceSelection: () => TextSelection | null;
  rebuildMappedElementIndex: () => void;
  applyMapHighlights: () => void;
  applyExternalSourceSelection: (selection: TextSelection | null) => void;
  /** Opens display-only media without changing the authoritative Markdown. */
  onOpenMedia?: (media: MediaPreview) => void;
}

/**
 * Commit a lazy rich-content replacement only while its render generation and
 * source node are still current. Rebuild and repaint the mapped-element index
 * because replacing a node otherwise leaves cached DOM references detached.
 */
export function commitRichContentReplacement(
  context: RichContentContext,
  sourceNode: HTMLElement,
  replacement: HTMLElement,
  options: { coalesce?: boolean } = {},
): boolean {
  if (!context.isCurrentRender() || !sourceNode.isConnected || !context.host.contains(sourceNode)) return false;
  sourceNode.replaceWith(replacement);
  if (options.coalesce) scheduleRichContentRefresh(context);
  else refreshAfterReplacement(context);
  return true;
}

function refreshAfterReplacement(context: RichContentContext) {
  context.rebuildMappedElementIndex();
  context.applyMapHighlights();
  context.applyExternalSourceSelection(context.getExternalSourceSelection());
}

const pendingRefresh = new WeakSet<RichContentContext>();

/**
 * A run of replacements in one task (every display-math block of a document)
 * shares one index rebuild: rebuilding per node was quadratic in the number of
 * math blocks. The microtask runs before any input or paint can observe the
 * stale element index.
 */
function scheduleRichContentRefresh(context: RichContentContext) {
  if (pendingRefresh.has(context)) return;
  pendingRefresh.add(context);
  queueMicrotask(() => {
    pendingRefresh.delete(context);
    if (context.isCurrentRender()) refreshAfterReplacement(context);
  });
}

/** The stylesheet hides KaTeX's screen-reader copy, so math must never be drawn without it. */
async function loadMathRenderer() {
  const [renderer] = await Promise.all([import('katex/contrib/auto-render'), import('katex/dist/katex.min.css')]);
  return renderer;
}

export async function renderMathPreview(context: RichContentContext) {
  const { host, profile } = context;
  if (profile === 'commonmarkStrict' || !host || !context.isCurrentRender()) return;
  const markedMath = [...host.querySelectorAll<HTMLElement>('[data-math-style]')];
  // The native renderer marks every formula. Looking for dollar signs in the page would also find
  // the ones an author escaped, such as prices.
  if (!markedMath.length) return;
  try {
    const { default: renderMathInElement } = await loadMathRenderer();
    if (!context.isCurrentRender()) return;
    const options = {
      delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }],
      throwOnError: false,
    };
    // KaTeX is synchronous per expression: slice the pass so a math-heavy
    // document never becomes one long task.
    const slice = new Slice(createSliceScheduler(), DEFAULT_SLICE_BUDGET_MS);
    for (const node of markedMath) {
      if (slice.expired()) {
        await yieldToMain();
        slice.restart();
      }
      if (!context.isCurrentRender()) return;
      node.dataset.richContentState = 'loading';
      const expression = node.textContent ?? '';
      const display = node.dataset.mathStyle === 'display';
      if (display && node.tagName === 'CODE' && node.parentElement?.tagName === 'PRE') {
        const pre = node.parentElement;
        pre.dataset.richContentState = 'loading';
        const output = document.createElement('div');
        output.className = 'math-output';
        if (pre.dataset.mapId) output.dataset.mapId = pre.dataset.mapId;
        output.dataset.mapKind = 'math';
        output.textContent = `$$${expression}$$`;
        if (!commitRichContentReplacement(context, pre, output, { coalesce: true })) return;
        renderMathInElement(output, options);
        delete output.dataset.richContentState;
      } else {
        if (!context.isCurrentRender()) return;
        node.textContent = `${display ? '$$' : '$'}${expression}${display ? '$$' : '$'}`;
        renderMathInElement(node, options);
        delete node.dataset.richContentState;
      }
    }
  } catch {
    // Math remains inert source text if the optional renderer cannot load.
    markedMath.forEach((node) => {
      delete node.dataset.richContentState;
      if (node.parentElement?.tagName === 'PRE') delete node.parentElement.dataset.richContentState;
    });
  }
}

type MermaidFacade = MermaidModule['default'];

/**
 * Mermaid bakes colours into the SVG it emits, so the palette is read from the
 * active theme's tokens every time a diagram is rendered.
 */
/** `scope` is where the drawing will be shown: a page made for paper has its own colours. */
function configureMermaid(mermaid: MermaidFacade, scope: Element = document.documentElement) {
  const rootStyle = getComputedStyle(scope);
  const cssColor = (name: string, fallback: string) => rootStyle.getPropertyValue(name).trim() || fallback;
  const cssFont = rootStyle.getPropertyValue('--font-sans').trim() || 'system-ui, sans-serif';
  // Native SVG text is intentional. Mermaid's HTML-label path emits
  // foreignObject nodes which the SVG-only sanitizer correctly removes,
  // leaving the node geometry visible but the labels blank.
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    layout: 'dagre',
    look: 'classic',
    htmlLabels: false,
    flowchart: {
      htmlLabels: false,
      useMaxWidth: false,
      nodeSpacing: 34,
      rankSpacing: 46,
      padding: 16,
      curve: 'basis',
    },
    themeVariables: {
      background: 'transparent',
      primaryColor: cssColor('--panel-2', '#f1ede4'),
      primaryTextColor: cssColor('--text', '#2b2b29'),
      primaryBorderColor: cssColor('--accent', '#85500f'),
      lineColor: cssColor('--muted', '#5f5d57'),
      secondaryColor: cssColor('--panel', '#fcfbf7'),
      tertiaryColor: cssColor('--hover', '#e9e2d5'),
      fontFamily: cssFont,
      fontSize: '16px',
    },
  });
}

/**
 * Mermaid measures its labels in a scratch element. Its own scratch styles carry no CSP nonce, so the
 * font it will be shown in is set here through the CSSOM; otherwise boxes are sized for the wrong text.
 */
async function drawMermaid(mermaid: MermaidFacade, source: string) {
  const scratch = document.createElement('div');
  scratch.setAttribute('aria-hidden', 'true');
  scratch.style.cssText = 'position:absolute;inset-inline-start:-10000px;top:0;width:1200px;visibility:hidden;font-size:16px;line-height:normal';
  scratch.style.fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'system-ui, sans-serif';
  document.body.append(scratch);
  try {
    return await mermaid.render(`diagram-${Date.now()}-${Math.random().toString(16).slice(2)}`, source, scratch);
  } finally {
    scratch.remove();
  }
}

/** Original diagram source, kept so a theme change can render it again. */
const mermaidSources = new WeakMap<HTMLElement, string>();
const mermaidRenderGeneration = new WeakMap<HTMLElement, number>();
let themeListenerInstalled = false;

async function rerenderMermaidDiagrams() {
  const outputs = Array.from(
    document.querySelectorAll<HTMLElement>('.diagram-output[data-diagram-language="mermaid"]'),
  ).filter((output) => mermaidSources.has(output));
  if (outputs.length === 0) return;
  let mermaid: MermaidFacade;
  try {
    mermaid = (await loadMermaid()).default;
  } catch {
    return;
  }
  configureMermaid(mermaid);
  for (const output of outputs) {
    const source = mermaidSources.get(output);
    if (source === undefined) continue;
    const generation = (mermaidRenderGeneration.get(output) ?? 0) + 1;
    mermaidRenderGeneration.set(output, generation);
    try {
      const result = await drawMermaid(mermaid, source);
      // Skip stale results and diagrams that left the document meanwhile.
      if (!output.isConnected || mermaidRenderGeneration.get(output) !== generation) continue;
      const markup = DOMPurify.sanitize(result.svg, { USE_PROFILES: { svg: true, svgFilters: false } });
      const holder = document.createElement('div');
      setStyledMarkup(holder, markup);
      const fresh = holder.querySelector<SVGSVGElement>('svg');
      const current = output.querySelector<SVGSVGElement>('svg');
      if (!fresh || !current) continue;
      prepareDiagramSvg(fresh, 'mermaid');
      current.replaceWith(fresh);
    } catch {
      // Keep the previous drawing; it is still readable, only its palette is old.
    }
  }
}

function watchThemeChanges() {
  if (themeListenerInstalled) return;
  themeListenerInstalled = true;
  document.addEventListener('deltos-slate:themechange', () => void rerenderMermaidDiagrams());
}

/** Sizing and accessibility attributes shared by first render and theme refresh. */
function prepareDiagramSvg(svg: SVGSVGElement, language: string | undefined) {
  // Let CSS size the diagram from its viewBox instead of inheriting
  // renderer-specific width/height attributes that can collapse a graph
  // into a narrow, unreadable column.
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  // A two-box graph should not be blown up to the full column: grow to 1.5x its drawn size at most.
  const drawnWidth = Number(svg.getAttribute('viewBox')?.split(/[\s,]+/)[2]);
  if (drawnWidth > 0) svg.style.setProperty('--diagram-max', `${Math.round(drawnWidth * 1.5)}px`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', drawnFenceLabel(language));
  svg.classList.add('diagram-svg');
}

export async function renderDiagram(
  context: RichContentContext,
  pre: HTMLPreElement,
  source: string,
  className: string,
) {
  if (!context.isCurrentRender() || !pre.isConnected || !context.host.contains(pre)) return;
  pre.dataset.richContentState = 'loading';
  const language = className.match(/language-(\S+)/i)?.[1]?.toLowerCase();
  const output = document.createElement('div');
  output.className = 'diagram-output';
  if (pre.dataset.mapId) output.dataset.mapId = pre.dataset.mapId;
  output.dataset.mapKind = 'diagram';
  try {
    if (language === 'mermaid') {
      const module = await loadMermaid();
      if (!context.isCurrentRender() || !pre.isConnected || !context.host.contains(pre)) return;
      const mermaid = module.default;
      configureMermaid(mermaid, context.host);
      const result = await drawMermaid(mermaid, source);
      if (!context.isCurrentRender() || !pre.isConnected || !context.host.contains(pre)) return;
      setStyledMarkup(output, DOMPurify.sanitize(result.svg, { USE_PROFILES: { svg: true, svgFilters: false } }));
      mermaidSources.set(output, source);
      watchThemeChanges();
    } else if (language === 'geojson' || language === 'topojson' || language === 'stl') {
      const { renderDataFence } = await import('./data-fences');
      if (!context.isCurrentRender() || !pre.isConnected || !context.host.contains(pre)) return;
      setStyledMarkup(output, DOMPurify.sanitize(renderDataFence(language, source), { USE_PROFILES: { svg: true, svgFilters: false } }));
    } else {
      const viz = await loadGraphvizInstance();
      if (!context.isCurrentRender() || !pre.isConnected || !context.host.contains(pre)) return;
      const svg = viz.renderString(source, { format: 'svg' });
      setStyledMarkup(output, DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: false } }));
    }
    const svg = output.querySelector<SVGSVGElement>('svg');
    if (svg) {
      prepareDiagramSvg(svg, language);
      output.dataset.diagramLanguage = language ?? 'diagram';
      const previewButton = document.createElement('button');
      previewButton.type = 'button';
      previewButton.className = 'diagram-preview-trigger';
      previewButton.textContent = 'Open preview';
      previewButton.setAttribute('aria-label', `Open ${drawnFenceLabel(language)} preview`);
      previewButton.title = 'Open a larger, zoomable preview';
      previewButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        context.onOpenMedia?.({
          kind: 'diagram',
          svgMarkup: DOMPurify.sanitize((output.querySelector('svg') ?? svg).outerHTML, { USE_PROFILES: { svg: true, svgFilters: false } }),
          alt: drawnFenceLabel(language),
          title: `${drawnFenceLabel(language)} preview`,
        });
      });
      output.append(previewButton);
    }
    commitRichContentReplacement(context, pre, output);
  } catch (error) {
    if (!context.isCurrentRender() || !pre.isConnected || !context.host.contains(pre)) return;
    delete pre.dataset.richContentState;
    output.className += ' diagram-error';
    output.textContent = `${drawnFenceLabel(language)} could not be drawn: ${error instanceof Error ? error.message : String(error)}`;
    commitRichContentReplacement(context, pre, output);
  }
}
