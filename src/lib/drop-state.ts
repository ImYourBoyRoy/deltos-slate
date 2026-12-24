/**
 * Drag-to-open state. Native code sends only counts while a drag is over the window (never a path),
 * so the webview can show what a drop will do without learning what the files are called.
 */
import type { IconName } from '../components/Icon.svelte';

export interface DragState {
  active: boolean;
  documents: number;
  folders: number;
  images: number;
  unsupported: number;
}

export const IDLE_DRAG: DragState = { active: false, documents: 0, folders: 0, images: 0, unsupported: 0 };

export interface DropPrompt {
  icon: IconName;
  title: string;
  detail: string;
  /** `reject` when nothing in the drag can be opened. */
  tone: 'accept' | 'reject';
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What to tell the user about a drag in progress; `null` when the window should stay calm. */
export function dropPromptFor(state: DragState): DropPrompt | null {
  if (!state.active) return null;
  const parts: string[] = [];
  if (state.folders > 0) parts.push(state.folders === 1 ? 'Folder opens as a workspace' : `${state.folders} folders; the first opens as a workspace`);
  if (state.documents > 0) parts.push(plural(state.documents, 'Markdown file', 'Markdown files'));
  if (parts.length > 0) {
    return {
      icon: state.documents === 0 ? 'folder' : 'file',
      title: 'Drop to open',
      detail: parts.join(' · '),
      tone: 'accept',
    };
  }
  // Images are handled by the editor's own drop (they become assets); stay out of its way.
  if (state.images > 0) return null;
  if (state.unsupported > 0) {
    return { icon: 'file', title: 'This can’t be opened', detail: 'Drop a Markdown file (.md or .markdown) or a folder.', tone: 'reject' };
  }
  return null;
}

/** Normalise a native `drag-state` payload; anything malformed counts as "no drag". */
export function parseDragState(payload: unknown): DragState {
  if (typeof payload !== 'object' || payload === null) return IDLE_DRAG;
  const value = payload as Record<string, unknown>;
  const count = (key: string) => (typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] > 0 ? Math.floor(value[key]) : 0);
  return {
    active: value.active === true,
    documents: count('documents'),
    folders: count('folders'),
    images: count('images'),
    unsupported: count('unsupported'),
  };
}
