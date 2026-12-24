import { describe, expect, it } from 'vitest';
import { isStatusChatter, statusTone, toastFor } from './status-message';

describe('status message semantics', () => {
  it('never turns idle, busy or chatter messages into toasts', () => {
    expect(toastFor('Ready')).toBeNull();
    expect(toastFor('   ')).toBeNull();
    expect(toastFor('Opening workspace…')).toBeNull();
    expect(toastFor('Rendered from the current source')).toBeNull();
    expect(toastFor('Reading view restored')).toBeNull();
    expect(isStatusChatter('Editing Markdown…')).toBe(true);
    expect(isStatusChatter('Saved atomically')).toBe(false);
  });

  it('classifies outcomes by tone', () => {
    expect(toastFor('Saved atomically')).toEqual({ tone: 'success', text: 'Saved atomically' });
    expect(statusTone('Copied the link URL')).toBe('success');
    expect(statusTone('Could not open that file')).toBe('error');
    expect(statusTone('Workspace search failed: boom')).toBe('error');
    expect(statusTone('This document is no longer on disk')).toBe('error');
    expect(statusTone('File changed on disk — your unsaved edits are protected')).toBe('warning');
    expect(statusTone('Save paused to prevent a lost update')).toBe('warning');
    expect(statusTone('Recent file history cleared')).toBe('info');
    expect(statusTone('Update checks are available in the desktop build')).toBe('info');
  });

  it('lets an error win over a success verb', () => {
    expect(statusTone('Copied src/a.png, but the original image is no longer present')).toBe('error');
  });
});
