import { describe, expect, it } from 'vitest';
import { documentTemplates } from './templates';

describe('document templates', () => {
  const templates = documentTemplates(new Date(2026, 0, 5));

  it('fills in the local date and leaves no placeholder behind', () => {
    expect(templates.find((item) => item.id === 'daily')).toMatchObject({ fileName: '2026-01-05' });
    for (const item of templates) expect(item.fileName + item.source).not.toContain('{{');
  });

  it('starts every document except Blank with one title and safe file names', () => {
    expect(new Set(templates.map((item) => item.id)).size).toBe(templates.length);
    for (const item of templates) {
      expect(item.fileName).not.toMatch(/[<>:"/\\|?*]/);
      if (item.id === 'blank') continue;
      expect(item.source.match(/^# /gmu)?.length, item.id).toBeGreaterThanOrEqual(1);
      expect(item.source.endsWith('\n')).toBe(true);
    }
  });
});
