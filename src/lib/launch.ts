/**
 * The launch: index.html paints a blank slate at once; when the app is up underneath, the mark
 * writes itself on it and then settles into its place on the Home screen (or steps aside for the
 * document that is already open). The app keeps loading behind it, any tap or key ends it at
 * once, and it does not play for people who asked for less motion or switched it off.
 */
import { readBrowserSetting, writeBrowserSetting } from './browser-settings';

const KEY = 'markdown-native-launch-animation';
/** The drawing itself; the hand-over starts here. */
export const LAUNCH_PLAY_MS = 1500;
const HANDOVER_MS = 520;
const SKIP_MS = 160;

export function launchAnimationOn(): boolean {
  return readBrowserSetting(KEY) !== 'off';
}

export function setLaunchAnimation(on: boolean): void {
  writeBrowserSetting(KEY, on ? 'on' : 'off');
}

/** Where a box has to go, and how much it has to shrink, to sit exactly on another one. */
export function flightTo(from: DOMRectReadOnly, to: DOMRectReadOnly): string {
  const x = to.left + to.width / 2 - (from.left + from.width / 2);
  const y = to.top + to.height / 2 - (from.top + from.height / 2);
  return `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${(to.width / from.width).toFixed(4)})`;
}

function onScreen(rect: DOMRectReadOnly, view: Window): boolean {
  return rect.width > 0 && rect.top >= 0 && rect.left >= 0 && rect.bottom <= view.innerHeight && rect.right <= view.innerWidth;
}

/** Start once the app is mounted. `settleMs` lets a native splash finish fading first. */
export function playLaunch(view: Window & typeof globalThis = window, settleMs = 0): void {
  const doc = view.document;
  const root = doc.getElementById('launch');
  if (!root) return;
  const calm = view.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true || !launchAnimationOn();
  const timers: number[] = [];
  let leaving = false;

  const leave = (duration: number, settle: boolean) => {
    if (leaving) return;
    leaving = true;
    for (const timer of timers) view.clearTimeout(timer);
    for (const type of ['pointerdown', 'keydown', 'wheel'] as const) view.removeEventListener(type, skip, true);
    root.style.pointerEvents = 'none';
    // Timers, not animation events: a hidden or minimised window may never run the animation.
    view.setTimeout(() => root.remove(), duration + 30);
    if (typeof root.animate !== 'function') return;
    const mark = root.querySelector<HTMLElement>('.launch-mark');
    const name = root.querySelector<HTMLElement>('.launch-name');
    const ground = root.querySelector<HTMLElement>('.launch-ground');
    const homeMark = doc.querySelector<HTMLElement>('.home-head img');
    const homeName = doc.querySelector<HTMLElement>('.home-head h1');
    const options: KeyframeAnimationOptions = { duration, easing: 'cubic-bezier(.45, .05, .15, 1)', fill: 'forwards' };
    if (settle && mark && name && ground && homeMark && homeName && onScreen(homeMark.getBoundingClientRect(), view)) {
      root.querySelector('.launch-glow')?.animate({ opacity: 0 }, { ...options, duration: duration * .7 });
      // The page appears once the mark is nearly out of its way, and Home's own title waits for it.
      ground.animate({ opacity: [1, 1, 0], offset: [0, .3, 1] }, { ...options, easing: 'ease-out' });
      const head = homeMark.parentElement;
      if (head) {
        head.style.visibility = 'hidden';
        view.setTimeout(() => { head.style.visibility = ''; }, duration);
      }
      // Off the animated copy: its last frame is identity, so the box is the resting one.
      mark.style.animation = 'none';
      mark.animate({ transform: ['none', flightTo(mark.getBoundingClientRect(), homeMark.getBoundingClientRect())] }, options);
      const from = name.getBoundingClientRect();
      const to = homeName.getBoundingClientRect();
      const scale = Number.parseFloat(view.getComputedStyle(homeName).fontSize) / Number.parseFloat(view.getComputedStyle(name).fontSize);
      const x = to.left - from.left;
      const y = to.top + to.height / 2 - (from.top + from.height / 2);
      name.style.transformOrigin = 'left center';
      name.animate({ transform: ['translate(-50%, 0)', `translate(calc(-50% + ${x.toFixed(2)}px), ${y.toFixed(2)}px) scale(${scale || 1})`] }, options);
      return;
    }
    root.animate({ opacity: 0 }, { ...options, easing: 'ease-out' });
    if (settle) mark?.animate({ transform: ['none', 'scale(1.14)'] }, options);
  };
  function skip() {
    leave(SKIP_MS, false);
  }

  if (calm) {
    root.dataset.state = 'still';
    leave(SKIP_MS, false);
    return;
  }
  for (const type of ['pointerdown', 'keydown', 'wheel'] as const) view.addEventListener(type, skip, { capture: true, passive: true });
  timers.push(view.setTimeout(() => {
    root.dataset.state = 'play';
    timers.push(view.setTimeout(() => leave(HANDOVER_MS, true), LAUNCH_PLAY_MS));
  }, settleMs));
}
