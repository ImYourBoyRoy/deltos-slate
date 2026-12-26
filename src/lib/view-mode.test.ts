import { describe, expect, it } from 'vitest';
import {
  initialViewStateForPreference,
  normalizeStartupViewPreference,
} from './view-mode';

describe('startup view preference', () => {
  it('remembers the last-used layout by default and falls back to Rendered on first launch', () => {
    expect(normalizeStartupViewPreference(null)).toBe('remember');
    expect(initialViewStateForPreference('remember', 'source')).toEqual({
      mode: 'source',
      sourceEditorMounted: true,
    });
    expect(initialViewStateForPreference('remember', null)).toEqual({
      mode: 'rendered',
      sourceEditorMounted: false,
    });
  });

  it('normalizes invalid preferences and remembered modes safely', () => {
    expect(normalizeStartupViewPreference('unknown')).toBe('remember');
    expect(initialViewStateForPreference('remember', 'unknown')).toEqual({
      mode: 'rendered',
      sourceEditorMounted: false,
    });
  });

  it('applies a fixed Rendered preference over the remembered one', () => {
    expect(initialViewStateForPreference('rendered', 'split')).toEqual({
      mode: 'rendered',
      sourceEditorMounted: false,
    });
  });

  it('mounts the correct editor panes for fixed Source and Split preferences', () => {
    expect(initialViewStateForPreference('source', 'rendered')).toEqual({
      mode: 'source',
      sourceEditorMounted: true,
    });
    expect(initialViewStateForPreference('split', 'rendered')).toEqual({
      mode: 'split',
      sourceEditorMounted: true,
    });
  });
});
