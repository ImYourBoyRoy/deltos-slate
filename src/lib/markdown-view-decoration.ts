import type { SourceMap } from './types';
import { markdownSpanTooltip } from './markdown-tooltip';

type SpanLookup = (mapId: string) => SourceMap['spans'][number] | undefined;

function spanLookupFor(sourceMap: SourceMap): SpanLookup {
  let byId: Map<string, SourceMap['spans'][number]> | undefined;
  return (mapId) => {
    byId ??= new Map(sourceMap.spans.map((span) => [span.mapId, span]));
    return byId.get(mapId);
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
  const spanFor = spanLookupFor(sourceMapForRender);
  const nodes = [
    ...(root instanceof Element && root.matches(DECORATION_SELECTOR) ? [root] : []),
    ...root.querySelectorAll<HTMLElement>(DECORATION_SELECTOR),
  ];
  for (const node of nodes) {
    if (node instanceof HTMLInputElement) {
      labelTaskCheckbox(node);
      continue;
    }
    applyMapTooltip(node as HTMLElement, spanFor);
    if (node.tagName === 'PRE') decorateFence(node as HTMLPreElement, spanFor, editable, onRevealSource);
  }
}

export function tinyPlaceholder() {
  return 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="32" height="20"%3E%3Crect width="32" height="20" fill="%23dfe7f2"/%3E%3C/svg%3E';
}
