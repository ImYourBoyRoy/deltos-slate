/**
 * Every place where the application shell must read child DOM state.
 *
 * MarkdownView owns the rendered DOM, but the shell has to know whether a
 * visual block is dirty, which element a map id belongs to, and where the pane
 * roots are. Keeping the selectors in one module means a future exported
 * component method can replace them in one place.
 */

export const VISUAL_EDITOR_SELECTOR = '[data-visual-editable="true"], [data-insertion-zone="true"]';
export const VISUAL_DIRTY_SELECTOR = '[data-visual-dirty="true"]';
export const MAP_ID_SELECTOR = '[data-map-id]';

/** Escape a value for use inside a double-quoted CSS attribute selector. */
export function cssAttributeValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ').replace(/\r/g, '\\d ').replace(/\f/g, '\\c ');
}

export function renderedPaneElement(root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>('.rendered-pane');
}

export function sourcePaneElement(root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>('.source-pane');
}

export function contextMenuElement(root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>('.context-menu');
}

/** Find the rendered element carrying a source-map id, without scanning every mapped node. */
export function mappedElementById(pane: ParentNode | null, mapId: string): HTMLElement | null {
  if (!pane || !mapId) return null;
  return pane.querySelector<HTMLElement>(`[data-map-id="${cssAttributeValue(mapId)}"]`);
}

/** Nearest mapped element (inclusive) for an event target. */
export function mappedElementFor(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(MAP_ID_SELECTOR) : null;
}

/** The mapped element under a CSS-pixel point, restricted to the rendered pane. */
export function mappedElementAtPoint(pane: HTMLElement | null, x: number, y: number): HTMLElement | null {
  if (!pane) return null;
  const element = document.elementFromPoint(x, y)?.closest<HTMLElement>(MAP_ID_SELECTOR) ?? null;
  return element && pane.contains(element) ? element : null;
}

export function visualEditorFor(element: Element | null): HTMLElement | null {
  return element?.closest<HTMLElement>(VISUAL_EDITOR_SELECTOR) ?? null;
}

/** The focused visual editor inside the rendered pane, if any. */
export function focusedVisualEditor(): HTMLElement | null {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return null;
  const editor = visualEditorFor(focused);
  return editor && renderedPaneElement()?.contains(editor) ? editor : null;
}

export function visualEditorIsFocused(): boolean {
  return visualEditorFor(document.activeElement) !== null;
}

export function visualEditorIsComposing(editor: HTMLElement | null | undefined): boolean {
  return editor?.dataset.visualComposing === 'true';
}

/** First visual block with uncommitted DOM text (preferring the focused one). */
export function pendingVisualEditor(): HTMLElement | null {
  const focused = focusedVisualEditor();
  if (focused?.dataset.visualDirty === 'true') return focused;
  return renderedPaneElement()?.querySelector<HTMLElement>(VISUAL_DIRTY_SELECTOR) ?? null;
}

export function hasPendingVisualEdit(): boolean {
  return renderedPaneElement()?.querySelector(VISUAL_DIRTY_SELECTOR) != null;
}

/**
 * Commit a dirty contentEditable block by blurring it. This is the contract
 * MarkdownView exposes today (`blur` commits the source-range patch); an
 * exported `flushPendingEdit()` component method would replace this.
 */
export function blurVisualEditor(editor: HTMLElement): void {
  if (document.activeElement !== editor) editor.focus();
  editor.blur();
}

export function headingElements(pane: ParentNode | null): HTMLElement[] {
  return pane ? [...pane.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')] : [];
}

/**
 * Focus `#id`; when that control is not rendered (the phone shell has no header
 * chips) fall back to the first element matching `fallbackSelector`, e.g. the
 * app bar's Menu button, so focus never drops to <body>.
 */
export function focusElementById(id: string, fallbackSelector?: string): void {
  const target = document.getElementById(id) ?? (fallbackSelector ? document.querySelector<HTMLElement>(fallbackSelector) : null);
  target?.focus();
}

export interface MenuSize { width: number; height: number }
export interface MenuPoint { x: number; y: number }

/** Keep a measured floating menu inside the viewport with an 8px gutter. */
export function clampMenuPosition(
  point: MenuPoint,
  size: MenuSize,
  viewport: { width: number; height: number },
  gutter = 8,
): MenuPoint {
  return {
    x: Math.min(Math.max(gutter, point.x), Math.max(gutter, viewport.width - size.width - gutter)),
    y: Math.min(Math.max(gutter, point.y), Math.max(gutter, viewport.height - size.height - gutter)),
  };
}
