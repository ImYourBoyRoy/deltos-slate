<script lang="ts" module>
  /**
   * One 24x24 outline icon set for the whole app (stroke = currentColor), so
   * controls stop relying on text glyphs, CSS shapes and Unicode symbols.
   * Paths are authored here to avoid a dependency; add names as needed.
   */
  export const ICONS = {
    back: 'M15 5l-7 7 7 7',
    forward: 'M9 5l7 7-7 7',
    menu: 'M4 7h16M4 12h16M4 17h16',
    more: 'M12 6.5v.01M12 12v.01M12 17.5v.01',
    search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
    edit: 'M4 20h4L19 9a2.1 2.1 0 00-3-3L5 17v3zM14.5 7.5l3 3',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    close: 'M6 6l12 12M18 6L6 18',
    plus: 'M12 5v14M5 12h14',
    folder: 'M3.5 7.5A1.5 1.5 0 015 6h4.2l2 2.2H19A1.5 1.5 0 0120.5 9.7v7.8A1.5 1.5 0 0119 19H5a1.5 1.5 0 01-1.5-1.5v-10z',
    file: 'M7 3.5h6.5L18.5 8.5V19a1.5 1.5 0 01-1.5 1.5H7A1.5 1.5 0 015.5 19V5A1.5 1.5 0 017 3.5zM13.5 3.5V9h5',
    documents: 'M8 4h8l4 4v10a1.5 1.5 0 01-1.5 1.5H8A1.5 1.5 0 016.5 18V5.5A1.5 1.5 0 018 4zM4 8v11a1.5 1.5 0 001.5 1.5H15',
    outline: 'M5 6h14M5 11h9M5 16h12M5 21h7',
    reader: 'M12 6.5C10.3 5 7.7 4.5 4 4.5v13c3.7 0 6.3.5 8 2m0-13c1.7-1.5 4.3-2 8-2v13c-3.7 0-6.3.5-8 2m0-13v13',
    source: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
    split: 'M4.5 5.5h15v13h-15zM12 5.5v13',
    settings: 'M5 7h9M18 7h1M5 17h1M10 17h9M16 4.5v5M8 14.5v5',
    save: 'M5 4.5h11l3.5 3.5V19a.5.5 0 01-.5.5H5a.5.5 0 01-.5-.5V5a.5.5 0 01.5-.5zM8 4.5v4.5h7V4.5M8 19.5v-6h8v6',
    copy: 'M9 9h10v10H9zM15 9V5H5v10h4',
    download: 'M12 4v11m0 0l-4-4m4 4l4-4M5 19.5h14',
    refresh: 'M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5v4h-4',
    trash: 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 11v5M13.5 11v5',
    chevronDown: 'M6 9.5l6 6 6-6',
    chevronRight: 'M9.5 6l6 6-6 6',
    drag: 'M9 6v.01M9 12v.01M9 18v.01M15 6v.01M15 12v.01M15 18v.01',
    bold: 'M7 4.5h5.5a3.5 3.5 0 010 7H7zM7 11.5h6.5a3.5 3.5 0 010 7H7z',
    italic: 'M14 4.5h-4M14 19.5h-4M13 4.5l-2 15',
    underline: 'M7 4.5v7a5 5 0 0010 0v-7M5.5 20h13',
    strike: 'M5 12h14M16.5 7.2A4.2 4.2 0 0012.3 5c-2.3 0-4 1.2-4 3 0 1.3.9 2.2 2.4 2.8M7.5 16.8c.7 1.3 2.4 2.2 4.5 2.2 2.4 0 4.2-1.2 4.2-3.1',
    code: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
    link: 'M10.5 13.5a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M13.5 10.5a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
    listBullet: 'M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5v.01M4.5 12v.01M4.5 17.5v.01',
    listNumber: 'M10 6.5h10M10 12h10M10 17.5h10M4.5 5l1.2-.7v4M4.2 11.2c.4-.6 1.8-.6 1.8.5 0 .9-1.7 1.4-1.8 2.3H6.3M4.2 16.2h2l-1 1.3a1.1 1.1 0 11-.9 1.9',
    quote: 'M6 17.5V13a4 4 0 014-4M14 17.5V13a4 4 0 014-4M6 13h4v4.5H6zM14 13h4v4.5h-4z',
    heading: 'M6 5v14M18 5v14M6 12h12',
    image: 'M4.5 5.5h15v13h-15zM8.5 10a1.2 1.2 0 100-2.4 1.2 1.2 0 000 2.4zM4.5 16l4.5-4.5 4 4 2.5-2.5 4 4',
    table: 'M4.5 5.5h15v13h-15zM4.5 10h15M4.5 14.5h15M10 5.5v13',
    undo: 'M9 8H15a4.5 4.5 0 010 9H8M9 8l-3.5 3.5M9 8L5.5 4.5',
    redo: 'M15 8H9a4.5 4.5 0 000 9h7M15 8l3.5 3.5M15 8l3.5-3.5',
    info: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 11v5M12 8v.01',
    warning: 'M12 4.5l8.5 15h-17zM12 10v4.5M12 17v.01',
    share: 'M12 15V4m0 0L8.5 7.5M12 4l3.5 3.5M5 12v6.5h14V12',
    // Editing commands (formatting bar and its "more" sheet).
    subscript: 'M4.5 5.5l8 9M12.5 5.5l-8 9M15.5 16.2a1.6 1.6 0 013 .5c0 1-1.2 1.6-3 3.3h3.2',
    superscript: 'M4.5 9.5l8 9M12.5 9.5l-8 9M15.5 4.2a1.6 1.6 0 013 .5c0 1-1.2 1.6-3 3.3h3.2',
    clearFormat: 'M5 5.5h14M12 5.5v8M9.5 19h5M4 20L20 4',
    checklist: 'M4.5 6.5L6 8l2.5-3M4.5 14.5L6 16l2.5-3M12 7h8M12 15h8',
    toc: 'M4.5 5.5h15M8.5 10h11M8.5 14.5h11M4.5 19h15',
    codeBlock: 'M4.5 4.5h15v15h-15zM10 9.5L7.5 12l2.5 2.5M14 9.5l2.5 2.5-2.5 2.5',
    rule: 'M4 12h16M7 7.5h10M7 16.5h6',
    footnote: 'M12 4v7M8.7 5.8l6.6 3.4M15.3 5.8L8.7 9.2M5 15.5h14M5 19.5h9',
    diagram: 'M9 4.5h6v4H9zM4 15.5h6v4H4zM14 15.5h6v4h-6zM12 8.5v3.5M7 15.5V12h10v3.5',
    video: 'M4.5 6.5h11v11h-11zM15.5 10.5l4-2.5v8l-4-2.5',
    math: 'M17.5 5.5H6.5L12 12l-5.5 6.5h11',
    alertBlock: 'M5 4.5h14v11h-7l-4 4v-4H5zM12 8v3.5M12 13.2v.01',
    details: 'M5.5 5.5l6 4.5-6 4.5zM14.5 7h5M14.5 13h5M5.5 19h14',
    arrowUp: 'M12 19V5M6 11l6-6 6 6',
    arrowDown: 'M12 5v14M6 13l6 6 6-6',
    minus: 'M5 12h14',
    star: 'M12 4.5l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z',
    bookmark: 'M7.5 4.5h9a1 1 0 011 1V20L12 16l-5.5 4V5.5a1 1 0 011-1z',
    sort: 'M8 5v14M8 19l-3-3M8 19l3-3M16 19V5M16 5l-3 3M16 5l3 3',
    recent: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 8v4.2l2.8 1.8',
    // Desktop chrome: external links, success toasts, panel edge handles.
    external: 'M14 5h5v5M19 5l-8 8M17.5 14v4a1.5 1.5 0 01-1.5 1.5H6A1.5 1.5 0 014.5 18V8A1.5 1.5 0 016 6.5h4',
    checkCircle: 'M12 20a8 8 0 100-16 8 8 0 000 16zM8.5 12.2l2.5 2.5 4.5-5',
    sidebarLeft: 'M4.5 5.5h15v13h-15zM9.5 5.5v13',
    sidebarRight: 'M4.5 5.5h15v13h-15zM14.5 5.5v13',
    // Screen rotation: a phone upright, on its side, and turning by itself.
    screenPortrait: 'M8.5 3.5h7A1.5 1.5 0 0117 5v14a1.5 1.5 0 01-1.5 1.5h-7A1.5 1.5 0 017 19V5a1.5 1.5 0 011.5-1.5zM11 17.5h2',
    screenLandscape: 'M5 7h14a1.5 1.5 0 011.5 1.5v7A1.5 1.5 0 0119 17H5a1.5 1.5 0 01-1.5-1.5v-7A1.5 1.5 0 015 7zM17.5 11v2',
    screenAuto: 'M9.6 4.4l10 10-5.2 5.2-10-10zM15.5 3.5a7 7 0 015 5M8.5 20.5a7 7 0 01-5-5',
    lock: 'M7 10.5h10a1 1 0 011 1V19a1 1 0 01-1 1H7a1 1 0 01-1-1v-7.5a1 1 0 011-1zM8.5 10.5V8a3.5 3.5 0 017 0v2.5',
    fullscreen: 'M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15',
    fullscreenExit: 'M9 4.5V9H4.5M19.5 9H15V4.5M15 19.5V15h4.5M4.5 15H9v4.5',
  } as const;
  export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
  let { name, size = 22, strokeWidth = 1.75 }: { name: IconName; size?: number; strokeWidth?: number } = $props();
</script>

<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={strokeWidth}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
><path d={ICONS[name]} /></svg>

<style>
  .icon { display: block; flex: none; }
</style>
