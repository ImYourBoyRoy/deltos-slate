import type { ViewMode } from './types';

export type StartupViewPreference = 'remember' | ViewMode;

export interface InitialViewState {
  mode: ViewMode;
  sourceEditorMounted: boolean;
}

function isViewMode(value: string | null): value is ViewMode {
  return value === 'rendered' || value === 'source' || value === 'split';
}

export function normalizeStartupViewPreference(value: string | null): StartupViewPreference {
  return value === 'remember' || isViewMode(value) ? value : 'remember';
}

/** Resolve the launch layout independently from the switcher used during a session. */
export function initialViewStateForPreference(
  preference: StartupViewPreference,
  lastUsedMode: string | null,
): InitialViewState {
  const mode = preference === 'remember'
    ? isViewMode(lastUsedMode) ? lastUsedMode : 'rendered'
    : preference;
  return {
    mode,
    sourceEditorMounted: mode !== 'rendered',
  };
}

/** A compact (portrait phone) shell shows one surface; a remembered Split returns on rotation. */
export function compactSurfaceForState(mode: ViewMode): 'rendered' | 'source' {
  return mode === 'source' ? 'source' : 'rendered';
}
