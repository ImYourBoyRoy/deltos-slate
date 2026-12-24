import { describe, expect, it } from 'vitest';
import { VIEW_MODE_LABELS, viewModeTitle } from './view-labels';

describe('view labels', () => {
  it('uses Rendered / Raw / Split for the three modes (ids unchanged)', () => {
    expect(VIEW_MODE_LABELS).toEqual({ rendered: 'Rendered', source: 'Raw', split: 'Split' });
    expect(viewModeTitle('source')).toBe('Raw view');
    expect(viewModeTitle('rendered')).toBe('Rendered view');
  });
});
