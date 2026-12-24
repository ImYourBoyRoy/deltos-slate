import type { SourceMap } from './types';
import { markdownSpanTooltip } from './markdown-tooltip';
import { runSteps, runStepsSliced, type Pace, type Steps } from './cooperative';
import { spanTableFor } from './span-table';

type SpanLookup = (mapId: string) => SourceMap['spans'][number] | undefined;

/** Looks spans up by id through the span table: only the spans asked for are built. */
function spanLookupFor(sourceMap: SourceMap): SpanLookup {
  const table = spanTableFor(sourceMap);
  return (mapId) => {
    const index = table.indexOfId(mapId);
    return index < 0 ? undefined : table.spanAt(index);
  };
}

function decorateFence(
  pre: HTMLPreElement,
  spanFor: SpanLookup,
  editable: boolean,
  onRevealSource: (mapId: string) => void,
) {
  if (pre.dataset.fenceDecorated === 'true') return;
  const code = pre.querySelector('code');
  if (!code) return;
  const mapId = pre.dataset.mapId;
  const mapped = mapId ? spanFor(mapId) : undefined;
  const mappedLanguage = String(mapped?.attrs.language ?? mapped?.attrs.info ?? '').trim().split(/\s+/)[0];
  const classLanguage = code.className.match(/(?:language|lang)-([^\s]+)/i)?.[1] ?? '';
  const language = mappedLanguage || classLanguage || 'plain';
  const shellElement = document.createElement('div');
  shellElement.className = 'fence-shell';
  if (mapId) shellElement.dataset.mapId = mapId;
  shellElement.dataset.mapKind = pre.dataset.mapKind ?? 'code_block';
  if (pre.dataset.mapTooltip) shellElement.dataset.mapTooltip = pre.dataset.mapTooltip;
  const chrome = document.createElement('div');
  chrome.className = 'fence-chrome';
  const label = document.createElement('span');
  label.className = 'fence-language';
  label.textContent = language;
  label.title = `Language: ${language}`;
  chrome.append(label);
  if (mapId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fence-source-button';
    button.textContent = editable ? 'Open in source' : 'Reveal in source';
    button.setAttribute('aria-label', `${editable ? 'Open' : 'Reveal'} ${language} code block in the Markdown source`);
    button.addEventListener('pointerdown', (event) => event.stopPropagation());
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onRevealSource(mapId);
    });
    chrome.append(button);
  }
  pre.replaceWith(shellElement);
  shellElement.append(chrome, pre);
  pre.dataset.fenceDecorated = 'true';
}

export function decorateFenceChrome(
  host: ParentNode,
  sourceMapForRender: SourceMap,
  editable: boolean,
  onRevealSource: (mapId: string) => void,
) {
  const fences = host instanceof Element && host.matches('pre')
    ? [host as HTMLPreElement, ...host.querySelectorAll<HTMLPreElement>('pre')]
    : [...host.querySelectorAll<HTMLPreElement>('pre')];
  const spanFor = spanLookupFor(sourceMapForRender);
  fences.forEach((pre) => decorateFence(pre, spanFor, editable, onRevealSource));
}

export function decorateTaskCheckboxes(host: ParentNode) {
  host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((checkbox) => {
    const completed = checkbox.checked;
    checkbox.setAttribute('aria-label', completed
      ? 'Completed Markdown task'
      : 'Incomplete Markdown task');
    checkbox.title = completed ? 'Completed Markdown task' : 'Incomplete Markdown task';
  });
}

export function applyMapTooltips(host: ParentNode, sourceMapForRender: SourceMap) {
  const mappedSpanIndex = new Map(sourceMapForRender.spans.map((span) => [span.mapId, span]));
  const mappedElements = host instanceof Element && host.matches('[data-map-id]')
    ? [host as HTMLElement, ...host.querySelectorAll<HTMLElement>('[data-map-id]')]
    : [...host.querySelectorAll<HTMLElement>('[data-map-id]')];
  mappedElements.forEach((element) => {
    const mapId = element.dataset.mapId;
    if (!mapId) return;
    const span = mappedSpanIndex.get(mapId);
    const tooltip = span ? markdownSpanTooltip(span) : '';
    if (tooltip) {
      element.dataset.mapTooltip = tooltip;
      element.removeAttribute('title');
    } else {
      delete element.dataset.mapTooltip;
    }
  });
}

function labelTaskCheckbox(checkbox: HTMLInputElement) {
  const completed = checkbox.checked;
  checkbox.setAttribute('aria-label', completed
    ? 'Completed Markdown task'
    : 'Incomplete Markdown task');
  checkbox.title = completed ? 'Completed Markdown task' : 'Incomplete Markdown task';
}

function applyMapTooltip(element: HTMLElement, spanFor: SpanLookup) {
  const mapId = element.dataset.mapId;
  if (!mapId) return;
  const span = spanFor(mapId);
  const tooltip = span ? markdownSpanTooltip(span) : '';
  if (tooltip) {
    element.dataset.mapTooltip = tooltip;
    element.removeAttribute('title');
  } else {
    delete element.dataset.mapTooltip;
  }
}

const DECORATION_SELECTOR = 'input[type="checkbox"], pre, [data-map-id]';

/**
 * Task-checkbox labels, fence chrome and map tooltips in one DOM walk.
 *
 * Equivalent to `decorateTaskCheckboxes`, `decorateFenceChrome` and
 * `applyMapTooltips` run in that order: a fence receives its tooltip before it
 * is wrapped, and the wrapper copies it, which is exactly what applying the
 * tooltip to the new wrapper afterwards produced.
 */
export function decorateRenderedRoot(
  root: ParentNode,
  sourceMapForRender: SourceMap,
  editable: boolean,
  onRevealSource: (mapId: string) => void,
) {
  runSteps(decorateRenderedRootSteps(root, sourceMapForRender, editable, onRevealSource));
}

/** Time-sliced `decorateRenderedRoot`; stops early when `isCurrent` turns false. */
export async function decorateRenderedRootAsync(
  root: ParentNode,
  sourceMapForRender: SourceMap,
  editable: boolean,
  onRevealSource: (mapId: string) => void,
  pace: Pace,
  isCurrent?: () => boolean,
): Promise<void> {
  await runStepsSliced(decorateRenderedRootSteps(root, sourceMapForRender, editable, onRevealSource), pace, isCurrent);
}

/**
 * The decoration walk, one top-level child (a block or a chunk wrapper) at a
 * time with a yield point after each, in the same document order as a single
 * `querySelectorAll` over the root.
 */
export function* decorateRenderedRootSteps(
  root: ParentNode,
  sourceMapForRender: SourceMap,
  editable: boolean,
  onRevealSource: (mapId: string) => void,
): Steps<void> {
  const spanFor = spanLookupFor(sourceMapForRender);
  const decorate = (node: Element) => {
    if (node instanceof HTMLInputElement) {
      labelTaskCheckbox(node);
      return;
    }
    applyMapTooltip(node as HTMLElement, spanFor);
    if (node.tagName === 'PRE') decorateFence(node as HTMLPreElement, spanFor, editable, onRevealSource);
  };
  if (root instanceof Element && root.matches(DECORATION_SELECTOR)) decorate(root);
  for (const child of [...root.children]) {
    const nodes = [
      ...(child.matches(DECORATION_SELECTOR) ? [child] : []),
      ...child.querySelectorAll<HTMLElement>(DECORATION_SELECTOR),
    ];
    for (const node of nodes) decorate(node);
    yield;
  }
}

export function tinyPlaceholder() {
  return 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="32" height="20"%3E%3Crect width="32" height="20" fill="%23dfe7f2"/%3E%3C/svg%3E';
}
