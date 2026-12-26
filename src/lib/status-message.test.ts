import { describe, expect, it } from 'vitest';
import { isStatusChatter, statusTone, toastFor } from './status-message';

describe('status message semantics', () => {
  it('never turns idle, busy or chatter messages into toasts', () => {
    expect(toastFor('Ready')).toBeNull();
    expect(toastFor('   ')).toBeNull();
    expect(toastFor('Opening workspace…')).toBeNull();
    expect(toastFor('Ready')).toBeNull();
    expect(isStatusChatter('Ready')).toBe(true);
    expect(isStatusChatter('Saved')).toBe(false);
  });

  it('classifies outcomes by tone', () => {
    expect(toastFor('Saved')).toEqual({ tone: 'success', text: 'Saved' });
    expect(statusTone('Copied the link URL')).toBe('success');
    expect(statusTone('Could not open that file')).toBe('error');
    expect(statusTone('Workspace search failed: boom')).toBe('error');
    expect(statusTone('This document is no longer on disk')).toBe('error');
    expect(statusTone('File changed on disk — your unsaved edits are protected')).toBe('warning');
    expect(statusTone('Not saved: the file was changed by another app')).toBe('warning');
    expect(statusTone('Saved on this device only. a.md was changed somewhere else, so it was not replaced.')).toBe('warning');
    expect(statusTone('Recent file history cleared')).toBe('info');
    expect(statusTone('Update checks work in the installed app only')).toBe('info');
  });

  it('lets an error win over a success verb', () => {
    expect(statusTone('Copied src/a.png, but the original image is no longer present')).toBe('error');
  });
});
