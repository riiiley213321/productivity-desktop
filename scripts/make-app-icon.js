"use strict";

/**
 * Builds the Windows application icon set from a source image.
 *
 *   node scripts/make-app-icon.js <rawRGBA-file> <width> <height> <stride> [outDir]
 *
 * The source is decoded by scripts/make-app-icon.ps1 (System.Drawing handles
 * PNG/JPEG/BMP/…) and handed over as raw BGRA rows, so this script needs no
 * image dependency and no build step.
 *
 * What it does
 *   1. removes the surrounding white background (flood fill from the corners,
 *      so the icon body itself is never touched — its soft shadow stops the fill)
 *   2. trims to the remaining content and re-centres it
 *   3. high-quality downscale (premultiplied area average — no dark/light fringe)
 *   4. writes  electron/icon.ico  (16, 24, 32, 48, 64, 128, 256)
 *              electron/icon.png  (512)
 *              electron/tray-icon.png (32, for the system tray)
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

/* --------------------------------------------------------------- input */

const argv = process.argv.slice(2);
const rawPath = argv[0];
const srcW = parseInt(argv[1], 10);
const srcH = parseInt(argv[2], 10);
const stride = parseInt(argv[3], 10) || srcW * 4;
const outDir = argv[4] || path.join(__dirname, "..", "electron");

if (!rawPath || !srcW || !srcH) {
  console.error("usage: node make-app-icon.js <rawBGRA> <width> <height> <stride> [outDir]");
  process.exit(2);
}

const raw = fs.readFileSync(rawPath);
const isBgra = true; // System.Drawing Format32bppArgb is BGRA in memory

/** Repack the strided BGRA rows into a tight RGBA buffer. */
function toRGBA(buf, w, h, st) {
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = y * st + x * 4;
      const d = (y * w + x) * 4;
      out[d] = buf[s + 2]; // R
      out[d + 1] = buf[s + 1]; // G
      out[d + 2] = buf[s]; // B
      out[d + 3] = buf[s + 3]; // A
    }
  }
  return out;
}

let pixels = toRGBA(raw, srcW, srcH, stride);

/* ------------------------------------------------- 1. background removal */

const BG_THRESHOLD = 246; // a pixel counts as background if every channel is >= this

function isBackground(p, i, thr) {
  return p[i] >= thr && p[i + 1] >= thr && p[i + 2] >= thr;
}

/** Flood fill the near-white background in from the borders (4-way). */
function removeBackground(p, w, h, thr) {
  const visited = new Uint8Array(w * h);
  const stack = [];
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const k = y * w + x;
    if (visited[k]) return;
    if (!isBackground(p, k * 4, thr)) return;
    visited[k] = 1;
    stack.push(k);
  };

  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }

  let cleared = 0;
  while (stack.length) {
    const k = stack.pop();
    p[k * 4 + 3] = 0; // transparent
    cleared++;
    const x = k % w;
    const y = (k - x) / w;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }
  return cleared;
}

const total = srcW * srcH;
const cleared = removeBackground(pixels, srcW, srcH, BG_THRESHOLD);
const clearedRatio = cleared / total;

if (clearedRatio > 0.9) {
  // The fill most likely leaked through a white icon body — keep everything opaque.
  console.warn(
    `[icon] background fill covered ${(clearedRatio * 100).toFixed(1)}% — assuming a leak, keeping the image opaque`
  );
  pixels = toRGBA(raw, srcW, srcH, stride);
} else {
  console.log(`[icon] background removed: ${(clearedRatio * 100).toFixed(1)}% of the canvas`);
}

/* ---------------------------------------------------------- 2. trimming */

function contentBounds(p, w, h) {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w, h }; // fully transparent → use as-is
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

const bounds = contentBounds(pixels, srcW, srcH);

// square it, with a small margin so the icon's soft shadow is not clipped
const side = Math.max(bounds.w, bounds.h);
const margin = Math.round(side * 0.04);
const boxSide = side + margin * 2;
const cx = bounds.x + bounds.w / 2;
const cy = bounds.y + bounds.h / 2;
const cropX = Math.round(cx - boxSide / 2);
const cropY = Math.round(cy - boxSide / 2);

function sample(p, w, h, x, y) {
  const xx = Math.min(w - 1, Math.max(0, x));
  const yy = Math.min(h - 1, Math.max(0, y));
  const i = (yy * w + xx) * 4;
  return [p[i], p[i + 1], p[i + 2], p[i + 3]];
}

/** Premultiplied area-average resize (crop box → square target). */
function resizeCrop(p, w, h, ox, oy, srcSide, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy0 = oy + Math.floor((y * srcSide) / dh);
    const sy1 = oy + Math.max(Math.floor((y * srcSide) / dh) + 1, Math.floor(((y + 1) * srcSide) / dh));
    for (let x = 0; x < dw; x++) {
      const sx0 = ox + Math.floor((x * srcSide) / dw);
      const sx1 = ox + Math.max(Math.floor((x * srcSide) / dw) + 1, Math.floor(((x + 1) * srcSide) / dw));

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const px = sample(p, w, h, sx, sy);
          const al = px[3] / 255;
          r += px[0] * al;
          g += px[1] * al;
          b += px[2] * al;
          a += px[3];
          n++;
        }
      }
      const o = (y * dw + x) * 4;
      const aAvg = a / n;
      const aNorm = aAvg / 255;
      const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
      out[o] = aNorm > 0 ? clamp(r / n / aNorm) : 0;
      out[o + 1] = aNorm > 0 ? clamp(g / n / aNorm) : 0;
      out[o + 2] = aNorm > 0 ? clamp(b / n / aNorm) : 0;
      out[o + 3] = clamp(aAvg);
    }
  }
  return out;
}

/* ------------------------------------------------------- 3. PNG encoder */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

function encodePNG(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const st = size * 4;
  const rawRows = Buffer.alloc((st + 1) * size);
  for (let y = 0; y < size; y++) {
    rawRows[y * (st + 1)] = 0; // filter none
    rgba.copy(rawRows, y * (st + 1) + 1, y * st, (y + 1) * st);
  }
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(rawRows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* -------------------------------------------------------- 4. ICO writer */

/** Multi-size .ico with PNG-compressed entries (Windows Vista+). */
function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  let offset = 6 + entries.length * 16;
  const dirs = entries.map((e) => {
    const d = Buffer.alloc(16);
    d[0] = e.size >= 256 ? 0 : e.size; // 0 means 256
    d[1] = e.size >= 256 ? 0 : e.size;
    d[2] = 0; // palette
    d[3] = 0; // reserved
    d.writeUInt16LE(1, 4); // colour planes
    d.writeUInt16LE(32, 6); // bits per pixel
    d.writeUInt32LE(e.png.length, 8);
    d.writeUInt32LE(offset, 12);
    offset += e.png.length;
    return d;
  });

  return Buffer.concat([header, ...dirs, ...entries.map((e) => e.png)]);
}

/* --------------------------------------------------------------- build */

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

fs.mkdirSync(outDir, { recursive: true });

console.log(`[icon] source ${srcW}x${srcH} → content ${bounds.w}x${bounds.h} at (${bounds.x},${bounds.y}), square ${boxSide}px`);

const entries = [];
for (const size of ICO_SIZES) {
  const px = resizeCrop(pixels, srcW, srcH, cropX, cropY, boxSide, size, size);
  entries.push({ size, png: encodePNG(size, px) });
}

const iconPng = encodePNG(512, resizeCrop(pixels, srcW, srcH, cropX, cropY, boxSide, 512, 512));
const trayPng = encodePNG(32, resizeCrop(pixels, srcW, srcH, cropX, cropY, boxSide, 32, 32));
const ico = buildIco(entries);

fs.writeFileSync(path.join(outDir, "icon.png"), iconPng);
fs.writeFileSync(path.join(outDir, "tray-icon.png"), trayPng);
fs.writeFileSync(path.join(outDir, "icon.ico"), ico);

console.log(`[icon] icon.png      512x512  ${iconPng.length} bytes`);
console.log(`[icon] tray-icon.png  32x32   ${trayPng.length} bytes`);
console.log(
  `[icon] icon.ico       ${ICO_SIZES.join(",")}  ${ico.length} bytes (${entries.length} entries)`
);
console.log("[icon] done");
