import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flightTo, LAUNCH_PLAY_MS, launchAnimationOn, playLaunch, setLaunchAnimation } from './launch';

const box = (left: number, top: number, width: number, height = width) => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRectReadOnly;
const root = () => document.getElementById('launch');

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  document.body.innerHTML = '<div id="launch"><div class="launch-ground"></div><div class="launch-mark"></div><div class="launch-name"></div></div>';
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('launch animation', () => {
  it('lands the mark exactly on the Home icon', () => {
    expect(flightTo(box(100, 100, 200), box(20, 40, 50))).toBe('translate(-155.00px, -135.00px) scale(0.2500)');
  });

  it('plays once and then removes itself', () => {
    playLaunch(window);
    vi.advanceTimersByTime(1);
    expect(root()?.dataset.state).toBe('play');
    vi.advanceTimersByTime(LAUNCH_PLAY_MS + 600);
    expect(root()).toBeNull();
  });

  it.each(['pointerdown', 'keydown', 'wheel'])('steps aside at once on %s', (type) => {
    playLaunch(window);
    vi.advanceTimersByTime(200);
    window.dispatchEvent(new Event(type));
    expect(root()?.style.pointerEvents).toBe('none');
    vi.advanceTimersByTime(200);
    expect(root()).toBeNull();
  });

  it('does not play when it is switched off or less motion is asked for', () => {
    setLaunchAnimation(false);
    expect(launchAnimationOn()).toBe(false);
    playLaunch(window);
    expect(root()?.dataset.state).toBe('still');
    vi.advanceTimersByTime(200);
    expect(root()).toBeNull();
  });
});
