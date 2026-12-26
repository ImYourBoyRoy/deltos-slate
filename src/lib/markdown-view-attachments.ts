/**
 * Post-mount attachments for the rendered Markdown pane: heading anchors,
 * lazy image/video/iframe resolution through the native asset commands,
 * copy-code buttons, diagram upgrades, and delegated link activation.
 *
 * A render commit performs exactly one DOM query (`ATTACHMENT_SELECTOR`) and
 * dispatches each element by tag; link clicks are one delegated listener on the
 * host instead of one listener per anchor. Remote and local resources stay
 * behind the same guards as before: safe-reference checks, the allow-remote
 * setting (re-checked at load time), provider allow-listing, and render
 * generation checks before any DOM write.
 */
import { openUrl } from '@tauri-apps/plugin-opener';
import { fetchRemoteAsset, fetchRemoteMedia, resolveAsset, resolveMediaAsset } from './ipc';
import { MediaAssetCache } from './media-asset-cache';
import { isAllowedMediaEmbedUrl, isSafeMediaReference } from './media';
import type { MediaPreview } from './media-preview';
import { tinyPlaceholder } from './markdown-view-decoration';
import { renderDiagram, type RichContentContext } from './markdown-view-rich-content';
import { sanitizeImageAsset } from './safe-image';
import { isDrawnFence } from './drawn-fences';
import { isDarkTheme } from './themes';
import { runStepsSliced, type Pace, type Steps } from './cooperative';
import type { AssetResult, MarkdownProfile } from './types';

/** The single selector a render commit queries, in document order. */
export const ATTACHMENT_SELECTOR = 'h1, h2, h3, h4, h5, h6, img[src], img[data-media-src], video, iframe[src], iframe[data-media-src], pre';

const REMOTE_URL = /^https?:\/\//i;
const EXTERNAL_LINK = /^(https?:\/\/|mailto:|tel:)/i;

export interface AttachmentRender {
  host: HTMLElement;
  /** True while this render generation is still the newest one. */
  isCurrent(): boolean;
  /** The remote-image setting captured when the render started. */
  remoteImagesAllowed: boolean;
  profile: MarkdownProfile;
  headingSlugs: readonly string[];
  richContent: RichContentContext;
}

export interface AttachmentDependencies {
  documentId(): string;
  /** Live remote-media setting, re-checked when a load actually starts. */
  allowRemoteMedia(): boolean;
  onOpenMedia(media: MediaPreview): void;
  onOpenLink(target: string): void;
  onRejected(message: string): void;
  /** Shared cache so unchanged assets survive re-renders. */
  mediaCache?: MediaAssetCache;
  /** Test seam for the external-link opener. */
  openExternal?: (url: string) => Promise<void>;
}

export interface AttachmentController {
  /** Run the merged attachment pass over a freshly committed render. */
  enhance(render: AttachmentRender): void;
  /**
   * The same pass in time slices, walking one top-level child at a time so a
   * very large document is never enhanced in a single long task. Stops early
   * when `isCurrent` turns false.
   */
  enhanceAsync(render: AttachmentRender, pace: Pace, isCurrent?: () => boolean): Promise<void>;
  /** Delegated click activation for links. Returns the detach function. */
  attachLinks(host: HTMLElement): () => void;
  /** Cancel pending lazy loads and loading timers (teardown). */
  disconnect(): void;
}

interface LazyObserver {
  observe(target: Element, callback: () => void): void;
}

export function createAttachmentController(deps: AttachmentDependencies): AttachmentController {
  const mediaCache = deps.mediaCache ?? new MediaAssetCache();
  const loadingTimers = new Map<Element, number>();
  let observers: IntersectionObserver[] = [];
  const openExternal = deps.openExternal ?? ((url: string) => openUrl(url));

  const cachedAsset = (key: string, loader: () => Promise<AssetResult>) => mediaCache.get(key, loader);

  function beginMediaLoad(element: Element) {
    const previous = loadingTimers.get(element);
    if (previous !== undefined) window.clearTimeout(previous);
    element.setAttribute('aria-busy', 'true');
    element.setAttribute('data-media-state', 'pending');
    // Fast local clips should appear immediately. Only expose the animated
    // affordance when the native fetch/decode has actually taken noticeable
    // time, avoiding skeleton flicker while keeping slow renders legible.
    const timer = window.setTimeout(() => {
      if (element.isConnected && element.getAttribute('data-media-state') === 'pending') {
        element.setAttribute('data-media-loading-visible', 'true');
      }
    }, 180);
    loadingTimers.set(element, timer);
  }

  function finishMediaLoad(element: Element, state: 'ready' | 'error') {
    const timer = loadingTimers.get(element);
    if (timer !== undefined) window.clearTimeout(timer);
    loadingTimers.delete(element);
    element.removeAttribute('aria-busy');
    element.removeAttribute('data-media-loading-visible');
    element.setAttribute('data-media-state', state);
  }

  function showMediaError(element: Element, message: string) {
    finishMediaLoad(element, 'error');
    element.setAttribute('data-media-error', message);
    const parent = element.parentElement;
    if (!parent || parent.querySelector(':scope > .media-error')) return;
    const note = document.createElement('span');
    note.className = 'media-error';
    note.setAttribute('role', 'status');
    note.textContent = message;
    element.insertAdjacentElement('afterend', note);
  }

  function createLazyObserver(rootMargin: string): LazyObserver {
    if (!('IntersectionObserver' in window)) {
      return { observe: (_target, callback) => callback() };
    }
    const callbacks = new Map<Element, () => void>();
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const callback = callbacks.get(entry.target);
        if (!callback) return;
        callbacks.delete(entry.target);
        observer.unobserve(entry.target);
        callback();
      });
    }, { rootMargin });
    observers.push(observer);
    return {
      observe: (target, callback) => {
        callbacks.set(target, callback);
        observer.observe(target);
      },
    };
  }

  /** Loaded `<picture>` images, so a theme change can swap dark and light. */
  const pictureRefreshers = new Map<HTMLImageElement, () => void>();
  const refreshPictures = () => {
    for (const [image, refresh] of pictureRefreshers) {
      if (image.isConnected) refresh();
      else pictureRefreshers.delete(image);
    }
  };

  /**
   * `<picture>` offers a dark and a light image. The webview must not pick (and
   * fetch) one by itself, so the sources are parked and the one that fits the
   * active theme is loaded through the same native path as any other image.
   */
  function pictureTarget(image: HTMLImageElement): string | null {
    const picture = image.closest('picture');
    if (!picture) return null;
    const dark = isDarkTheme();
    const sources = [...picture.querySelectorAll('source')];
    for (const source of sources) {
      const srcset = source.getAttribute('srcset');
      if (srcset === null) continue;
      source.dataset.srcset = srcset;
      source.removeAttribute('srcset');
    }
    for (const source of sources) {
      const media = source.getAttribute('media') ?? '';
      const wanted = /prefers-color-scheme:\s*(dark|light)/i.exec(media)?.[1]?.toLowerCase();
      const fits = wanted ? (wanted === 'dark') === dark : !media || window.matchMedia(media).matches;
      const first = source.dataset.srcset?.split(',')[0]?.trim().split(/\s+/)[0];
      if (fits && first) return first;
    }
    return null;
  }

  function enhanceImage(image: HTMLImageElement, render: AttachmentRender, observer: LazyObserver) {
    // A render can be enhanced more than once without replacing the DOM (for
    // example after a bounded visual commit in a long file). Keep the authored
    // Markdown target separate from the resolved data URI and from the loading
    // placeholder; otherwise a second pass would treat the placeholder as the
    // source and lose the probe/path used by the source map.
    if (image.dataset.imageEnhanced === 'true') return;
    const authored = image.dataset.source?.trim() || image.dataset.mediaSrc?.trim() || image.getAttribute('src')?.trim() || '';
    if (!authored || authored === tinyPlaceholder()) return;
    image.dataset.imageEnhanced = 'true';
    image.dataset.source = authored;
    let target = pictureTarget(image) ?? authored;
    image.src = tinyPlaceholder();
    image.setAttribute('aria-busy', 'true');
    const load = async () => {
      const remote = REMOTE_URL.test(target);
      try {
        if (remote && !render.remoteImagesAllowed) throw new Error('Remote images are disabled in Settings');
        const documentId = deps.documentId();
        const cacheKey = remote ? `remote:${target}` : `local:${documentId}:${target}`;
        const asset = await cachedAsset(cacheKey, async () => {
          if (!render.isCurrent() || !image.isConnected || (remote && !deps.allowRemoteMedia())) throw new Error('Media request was cancelled');
          const fetched = await (remote ? fetchRemoteAsset(target) : resolveAsset(documentId, target));
          return sanitizeImageAsset(fetched);
        });
        if (!render.isCurrent()) return;
        if (image.closest('picture')) {
          if (!pictureRefreshers.size) document.addEventListener('deltos-slate:themechange', refreshPictures);
          pictureRefreshers.set(image, () => {
            const next = pictureTarget(image) ?? authored;
            if (next === target) return;
            target = next;
            void load();
          });
        }
        image.src = asset.dataUri;
        image.removeAttribute('aria-busy');
        image.dataset.previewableMedia = 'image';
        if (!image.closest('a')) {
          image.tabIndex = 0;
          image.setAttribute('role', 'button');
          image.setAttribute('aria-label', `Open ${image.alt || 'image'} preview`);
        } else {
          // Keep linked images' native link/image semantics intact; the
          // pointer path still offers the preview without nesting a second
          // keyboard-interactive role inside the link.
          image.removeAttribute('tabindex');
          image.removeAttribute('aria-label');
        }
        image.dataset.mapTooltip = `Image · ${image.dataset.source || 'no source'} · ${image.naturalWidth || '?'}×${image.naturalHeight || '?'}`;
        image.removeAttribute('title');
      } catch {
        if (!render.isCurrent() || !image.isConnected) return;
        image.removeAttribute('aria-busy');
        delete image.dataset.previewableMedia;
        image.removeAttribute('role');
        image.removeAttribute('aria-label');
        image.removeAttribute('tabindex');
        image.classList.add('asset-error');
        image.alt = `${image.alt || 'Image'} — unavailable`;
        image.dataset.mapTooltip = `Image · ${image.dataset.source || 'no source'} · unavailable`;
        image.removeAttribute('title');
      }
    };
    observer.observe(image, () => { void load(); });
  }

  function addMediaPreviewButton(element: HTMLVideoElement | HTMLIFrameElement, media: MediaPreview) {
    const parent = element.parentElement;
    if (!parent || parent.querySelector(':scope > .media-preview-trigger')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'media-preview-trigger';
    button.textContent = media.kind === 'video' ? 'Open video preview' : 'Open embed preview';
    button.setAttribute('aria-label', button.textContent);
    button.title = 'Open a larger preview';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      deps.onOpenMedia(media);
    });
    element.insertAdjacentElement('afterend', button);
  }

  function enhanceVideo(video: HTMLVideoElement, render: AttachmentRender, observer: LazyObserver) {
    const sourceElement = video.querySelector<HTMLSourceElement>('source[src], source[data-media-src]');
    const target = video.dataset.mediaSrc?.trim() || video.getAttribute('src')?.trim() || sourceElement?.dataset.mediaSrc?.trim() || sourceElement?.getAttribute('src')?.trim();
    if (!target || video.dataset.mediaEnhanced === 'true') return;
    video.dataset.mediaEnhanced = 'true';
    video.dataset.source = target;
    video.removeAttribute('src');
    video.querySelectorAll<HTMLSourceElement>('source[src]').forEach((source) => {
      source.dataset.source = source.getAttribute('src')?.trim() || target;
      source.removeAttribute('src');
    });
    video.setAttribute('preload', 'metadata');
    video.setAttribute('playsinline', '');
    beginMediaLoad(video);

    const resolveReference = async (reference: string, kind: 'media' | 'poster'): Promise<AssetResult> => {
      const remote = REMOTE_URL.test(reference);
      if (remote && !render.remoteImagesAllowed) throw new Error('Remote media is disabled in Settings');
      const documentId = deps.documentId();
      const media = kind === 'media';
      const cacheKey = remote
        ? `${media ? 'remote-media' : 'remote'}:${reference}`
        : `${media ? 'local-media' : 'local'}:${documentId}:${reference}`;
      const asset = await cachedAsset(cacheKey, () => {
        if (!render.isCurrent() || !render.host.isConnected || (remote && !deps.allowRemoteMedia())) throw new Error('Media request was cancelled');
        if (media) return remote ? fetchRemoteMedia(reference) : resolveMediaAsset(documentId, reference);
        return remote ? fetchRemoteAsset(reference) : resolveAsset(documentId, reference);
      });
      return media ? asset : sanitizeImageAsset(asset);
    };

    const load = async () => {
      try {
        if (!isSafeMediaReference(target)) throw new Error('Video source is not safe');
        const asset = await resolveReference(target, 'media');
        if (!render.isCurrent() || !video.isConnected) return;
        video.src = asset.dataUri;
        const poster = video.dataset.mediaPoster?.trim() || video.getAttribute('poster')?.trim();
        if (poster && isSafeMediaReference(poster)) {
          try {
            const posterAsset = await resolveReference(poster, 'poster');
            if (render.isCurrent() && video.isConnected) video.poster = posterAsset.dataUri;
          } catch {
            // A missing poster must not make an otherwise playable video fail.
          }
        }
        video.addEventListener('loadedmetadata', () => {
          finishMediaLoad(video, 'ready');
          addMediaPreviewButton(video, {
            kind: 'video',
            src: video.currentSrc || video.src,
            alt: video.getAttribute('title') || 'Video preview',
            title: video.getAttribute('title') || 'Video preview',
            poster: video.poster || undefined,
          });
        }, { once: true });
        video.addEventListener('error', () => showMediaError(video, 'Video could not be loaded'), { once: true });
        video.load();
      } catch {
        if (!render.isCurrent() || !video.isConnected) return;
        showMediaError(video, 'Video unavailable');
      }
    };
    observer.observe(video, () => void load());
  }

  function enhanceFrame(frame: HTMLIFrameElement, render: AttachmentRender, observer: LazyObserver) {
    const target = frame.dataset.mediaSrc?.trim() || frame.getAttribute('src')?.trim();
    if (!target || frame.dataset.mediaEnhanced === 'true') return;
    frame.dataset.mediaEnhanced = 'true';
    frame.dataset.source = target;
    frame.removeAttribute('src');
    beginMediaLoad(frame);
    observer.observe(frame, () => {
      if (!render.remoteImagesAllowed || !deps.allowRemoteMedia() || !render.isCurrent() || !frame.isConnected) {
        showMediaError(frame, 'Remote media is disabled in Settings');
        return;
      }
      if (!isAllowedMediaEmbedUrl(target)) {
        showMediaError(frame, 'Embed provider is not allowed');
        return;
      }
      frame.addEventListener('load', () => {
        finishMediaLoad(frame, 'ready');
        addMediaPreviewButton(frame, {
          kind: 'embed',
          src: target,
          alt: frame.title || 'Video embed preview',
          title: frame.title || 'Video embed preview',
        });
      }, { once: true });
      frame.src = target;
    });
  }

  function enhancePre(pre: HTMLPreElement, render: AttachmentRender, diagramObserver: LazyObserver) {
    const code = pre.querySelector('code');
    if (!code) return;
    if (!pre.querySelector('.copy-code')) {
      const button = document.createElement('button');
      button.className = 'copy-code';
      button.type = 'button';
      button.textContent = 'Copy';
      button.setAttribute('aria-label', 'Copy code block');
      button.addEventListener('click', async () => {
        await navigator.clipboard.writeText(code.textContent ?? '');
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1200);
      });
      pre.append(button);
    }
    if (render.profile === 'commonmarkStrict' || pre.dataset.diagramReady) return;
    const language = code.className.match(/language-(\S+)/i)?.[1]?.toLowerCase();
    if (!language || language === 'math') return;
    if (!isDrawnFence(language)) {
      diagramObserver.observe(pre, () => {
        void import('./code-highlight').then(({ highlightCode }) => highlightCode(code, language)).catch(() => {});
      });
      return;
    }
    pre.dataset.diagramReady = 'pending';
    diagramObserver.observe(pre, () => {
      pre.dataset.diagramReady = 'ready';
      void renderDiagram(render.richContent, pre, code.textContent ?? '', code.className);
    });
  }

  function handleLinkClick(event: MouseEvent) {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor) return;
    const modifierOpen = event.ctrlKey || event.metaKey;
    const target = anchor.getAttribute('href') ?? '';
    if (EXTERNAL_LINK.test(target)) {
      event.preventDefault();
      void openExternal(target).catch(() => deps.onRejected('Could not open this link in the default browser'));
    } else if (modifierOpen && target) {
      event.preventDefault();
      deps.onOpenLink(target);
    } else if (!target.startsWith('#')) {
      event.preventDefault();
      deps.onOpenLink(target);
    }
  }

  /** Per-render dispatcher: lazily created observers and the running heading index. */
  function createDispatcher(render: AttachmentRender) {
    // One observer per lazy-content class avoids allocating an observer for
    // every image/diagram in a long document while keeping their preload
    // distances independent. Observers are created only when needed.
    let imageObserver: LazyObserver | undefined;
    let mediaObserver: LazyObserver | undefined;
    let diagramObserver: LazyObserver | undefined;
    const images = () => (imageObserver ??= createLazyObserver('240px'));
    const media = () => (mediaObserver ??= createLazyObserver('360px'));
    const diagrams = () => (diagramObserver ??= createLazyObserver('400px'));
    let headingIndex = 0;
    return (element: HTMLElement) => {
      switch (element.tagName) {
        case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
          const slug = render.headingSlugs[headingIndex];
          headingIndex += 1;
          if (slug) element.id = slug;
          break;
        }
        case 'IMG': enhanceImage(element as HTMLImageElement, render, images()); break;
        case 'VIDEO': enhanceVideo(element as HTMLVideoElement, render, media()); break;
        case 'IFRAME': enhanceFrame(element as HTMLIFrameElement, render, media()); break;
        case 'PRE': enhancePre(element as HTMLPreElement, render, diagrams()); break;
        default: break;
      }
    };
  }

  function* enhanceSteps(render: AttachmentRender): Steps<void> {
    const dispatch = createDispatcher(render);
    for (const child of [...render.host.children]) {
      if (child.matches(ATTACHMENT_SELECTOR)) dispatch(child as HTMLElement);
      for (const element of child.querySelectorAll<HTMLElement>(ATTACHMENT_SELECTOR)) dispatch(element);
      yield;
    }
  }

  return {
    enhance(render) {
      const dispatch = createDispatcher(render);
      for (const element of render.host.querySelectorAll<HTMLElement>(ATTACHMENT_SELECTOR)) dispatch(element);
    },

    async enhanceAsync(render, pace, isCurrent) {
      await runStepsSliced(enhanceSteps(render), pace, isCurrent);
    },

    attachLinks(host) {
      host.addEventListener('click', handleLinkClick);
      return () => host.removeEventListener('click', handleLinkClick);
    },

    disconnect() {
      pictureRefreshers.clear();
      document.removeEventListener('deltos-slate:themechange', refreshPictures);
      observers.forEach((observer) => observer.disconnect());
      observers = [];
      loadingTimers.forEach((timer) => window.clearTimeout(timer));
      loadingTimers.clear();
    },
  };
}
