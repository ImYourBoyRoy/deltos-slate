#!/usr/bin/env node
// ./scripts/android-icons.mjs
/**
 * Render the Android launcher and splash artwork from the canonical `icon.png`.
 *
 * `pnpm tauri icon` writes an adaptive foreground that fills ~85% of the
 * 108dp canvas, so launcher masks (circle, squircle, teardrop) and the Android
 * 12 splash circle crop it. This script instead pads the same artwork into the
 * 66dp safe zone and writes one reviewable resource tree under
 * `src-tauri/mobile-android/res/`, which `scripts/android-versions.mjs` copies
 * into the (git-ignored, generated) Android project.
 *
 *   node scripts/android-icons.mjs          # regenerate the committed PNGs
 *   node scripts/android-icons.mjs --check  # fail when they are stale
 *
 * Rendering uses headless Chromium (already a dev dependency for the browser
 * gates), so the output depends on the Chromium build only through resampling.
 * `--check` therefore compares geometry (file set and PNG dimensions), not bytes.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Background behind the foreground in the adaptive icon (matches the artwork's deep navy). */
export const ICON_BACKGROUND = '#0B1020';
/** Densities: launcher size in px for a 48dp legacy icon, adaptive layers are 108dp. */
export const DENSITIES = [
  { name: 'mdpi', scale: 1 },
  { name: 'hdpi', scale: 1.5 },
  { name: 'xhdpi', scale: 2 },
  { name: 'xxhdpi', scale: 3 },
  { name: 'xxxhdpi', scale: 4 },
];
/** Height of the visible document artwork as a fraction of the 108dp adaptive canvas (safe zone is 61%). */
export const ARTWORK_HEIGHT = 0.56;

const root = new URL('../', import.meta.url);
const resRoot = new URL('src-tauri/mobile-android/res/', root);

const ADAPTIVE_XML = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
`;

const BACKGROUND_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${ICON_BACKGROUND}</color>
</resources>
`;

/**
 * Themed-icon layer (Android 13+): the document silhouette with its text lines
 * and branch mark cut out. Vector, so it stays crisp at every density.
 */
const MONOCHROME_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#FF000000"
        android:fillType="evenOdd"
        android:pathData="M39,28 H64 L76,40 V74 A6,6 0 0 1 70,80 H39 A6,6 0 0 1 33,74 V34 A6,6 0 0 1 39,28 Z M40.2,36 H52 A1.3,1.3 0 0 1 52,38.6 H40.2 A1.3,1.3 0 0 1 40.2,36 Z M40.2,42 H59 A1.3,1.3 0 0 1 59,44.6 H40.2 A1.3,1.3 0 0 1 40.2,42 Z M40.2,48 H52 A1.3,1.3 0 0 1 52,50.6 H40.2 A1.3,1.3 0 0 1 40.2,48 Z M66,58 A3,3 0 1 1 66,64 A3,3 0 1 1 66,58 Z M66,70 A3,3 0 1 1 66,76 A3,3 0 1 1 66,70 Z" />
</vector>
`;

/**
 * Splash icon: the blank slate the launch animation starts from (index.html, #launch), same shape,
 * same 148dp box, centred in the 288dp splash canvas, so the web page takes over without a jump.
 */
const SPLASH_ICON_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt"
    android:width="288dp" android:height="288dp" android:viewportWidth="288" android:viewportHeight="288">
  <group android:translateX="70" android:translateY="70" android:scaleX="0.11802" android:scaleY="0.11802">
    <path android:pathData="M250 38H845Q866 38 881 53L1131 303Q1147 319 1147 342V1076A138 138 0 0 1 1009 1214H250A130 130 0 0 1 120 1084V168A130 130 0 0 1 250 38Z" android:strokeWidth="12">
      <aapt:attr name="android:fillColor">
        <gradient android:type="linear" android:startX="120" android:startY="38" android:endX="480" android:endY="1214">
          <item android:offset="0" android:color="#FF111A2E" /><item android:offset="0.55" android:color="#FF0A0F1E" /><item android:offset="1" android:color="#FF050F33" />
        </gradient>
      </aapt:attr>
      <aapt:attr name="android:strokeColor">
        <gradient android:type="linear" android:startX="120" android:startY="38" android:endX="120" android:endY="1214">
          <item android:offset="0" android:color="#FF5F7BB4" /><item android:offset="0.5" android:color="#FF2B4478" /><item android:offset="1" android:color="#FF1C2B4D" />
        </gradient>
      </aapt:attr>
    </path>
    <path android:pathData="M865 48V240Q865 316 941 316H1138Z">
      <aapt:attr name="android:fillColor">
        <gradient android:type="linear" android:startX="865" android:startY="48" android:endX="1056" android:endY="316">
          <item android:offset="0" android:color="#FFA9BBDF" /><item android:offset="1" android:color="#FF5F7197" />
        </gradient>
      </aapt:attr>
    </path>
  </group>
</vector>
`;

function write(relative, data) {
  const target = new URL(relative, resRoot);
  mkdirSync(new URL('./', target), { recursive: true });
  writeFileSync(target, data);
}

export function textResources() {
  return {
    'mipmap-anydpi-v26/ic_launcher.xml': ADAPTIVE_XML,
    'mipmap-anydpi-v26/ic_launcher_round.xml': ADAPTIVE_XML,
    'values/ic_launcher_background.xml': BACKGROUND_XML,
    'drawable/ic_launcher_monochrome.xml': MONOCHROME_XML,
    'drawable/ic_splash_icon.xml': SPLASH_ICON_XML,
  };
}

/** Canvas script run in the page: returns { name -> base64 PNG } for every raster resource. */
async function renderRasters(page, iconDataUrl) {
  return page.evaluate(
    async ({ iconDataUrl, densities, background, artworkHeight }) => {
      const image = new Image();
      image.src = iconDataUrl;
      await image.decode();
      // The artwork's visible bounds (the source has a faint glow to its edge).
      const probe = document.createElement('canvas');
      probe.width = image.naturalWidth;
      probe.height = image.naturalHeight;
      const probeContext = probe.getContext('2d', { willReadFrequently: true });
      probeContext.drawImage(image, 0, 0);
      const { data, width, height } = probeContext.getImageData(0, 0, probe.width, probe.height);
      let minX = width;
      let minY = height;
      let maxX = 0;
      let maxY = 0;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (data[(y * width + x) * 4 + 3] > 200) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      const art = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
      const out = {};
      const toBase64 = (canvas) => canvas.toDataURL('image/png').split(',')[1];
      /** @returns {[HTMLCanvasElement, CanvasRenderingContext2D]} */
      const make = (size) => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        return [canvas, context];
      };
      const drawArt = (context, size, heightFraction) => {
        const scale = (size * heightFraction) / art.h;
        const w = art.w * scale;
        const h = art.h * scale;
        context.drawImage(image, art.x, art.y, art.w, art.h, (size - w) / 2, (size - h) / 2, w, h);
      };
      for (const { name, scale } of densities) {
        // Adaptive foreground: 108dp, artwork inside the safe zone, transparent elsewhere.
        const layer = Math.round(108 * scale);
        let [canvas, context] = make(layer);
        drawArt(context, layer, artworkHeight);
        out[`mipmap-${name}/ic_launcher_foreground.png`] = toBase64(canvas);
        // Legacy launcher icons (API 24-25): 48dp, artwork on the navy rounded square / circle.
        const legacy = Math.round(48 * scale);
        for (const [file, round] of [['ic_launcher', false], ['ic_launcher_round', true]]) {
          [canvas, context] = make(legacy);
          context.fillStyle = background;
          context.beginPath();
          if (round) context.arc(legacy / 2, legacy / 2, legacy / 2, 0, Math.PI * 2);
          else context.roundRect(0, 0, legacy, legacy, legacy * 0.22);
          context.fill();
          drawArt(context, legacy, 0.72);
          out[`mipmap-${name}/${file}.png`] = toBase64(canvas);
        }
      }
      return out;
    },
    { iconDataUrl, densities: DENSITIES, background: ICON_BACKGROUND, artworkHeight: ARTWORK_HEIGHT },
  );
}

export async function generate() {
  const { chromium } = await import('playwright');
  const icon = readFileSync(new URL('icon.png', root));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const rasters = await renderRasters(page, `data:image/png;base64,${icon.toString('base64')}`);
    for (const [relative, base64] of Object.entries(rasters)) write(relative, Buffer.from(base64, 'base64'));
    for (const [relative, text] of Object.entries(textResources())) write(relative, text);
    return [...Object.keys(rasters), ...Object.keys(textResources())];
  } finally {
    await browser.close();
  }
}

function pngSize(file) {
  const bytes = readFileSync(file);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

/** Stale when a resource is missing, its text differs, or a PNG has the wrong dimensions. */
export function check() {
  const problems = [];
  for (const [relative, text] of Object.entries(textResources())) {
    const target = new URL(relative, resRoot);
    if (!existsSync(target) || readFileSync(target, 'utf8').replace(/\r\n/g, '\n') !== text) problems.push(relative);
  }
  for (const { name, scale } of DENSITIES) {
    const expected = [
      ['ic_launcher_foreground', Math.round(108 * scale)],
      ['ic_launcher', Math.round(48 * scale)],
      ['ic_launcher_round', Math.round(48 * scale)],
    ];
    for (const [file, size] of expected) {
      const relative = `mipmap-${name}/${file}.png`;
      const target = new URL(relative, resRoot);
      if (!existsSync(target)) problems.push(relative);
      else if (pngSize(target).join('x') !== `${size}x${size}`) problems.push(`${relative} (size)`);
    }
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const problems = check();
    if (problems.length) {
      console.error(`Android icon resources are stale: ${problems.join(', ')}\nRun: node scripts/android-icons.mjs`);
      process.exit(1);
    }
    console.log('Android icon resources are current.');
  } else {
    const written = await generate();
    console.log(`Wrote ${written.length} Android icon resources under src-tauri/mobile-android/res/.`);
  }
}
