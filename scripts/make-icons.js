"use strict";

/**
 * Generates the desktop widget tray/app icons with zero dependencies:
 * electron/tray.png (32x32) and electron/icon.png (256x256).
 * Run with:  npm run icons
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

/* ------------------------------ PNG encoder ------------------------------ */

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

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* --------------------------- raster primitives --------------------------- */

function makeCanvas(size) {
  return { size: size, px: Buffer.alloc(size * size * 4, 0) };
}

function blend(c, x, y, r, g, b, a) {
  const s = c.size;
  if (x < 0 || y < 0 || x >= s || y >= s || a <= 0) return;
  const i = (y * s + x) * 4;
  const sa = a / 255;
  c.px[i] = Math.round(c.px[i] * (1 - sa) + r * sa);
  c.px[i + 1] = Math.round(c.px[i + 1] * (1 - sa) + g * sa);
  c.px[i + 2] = Math.round(c.px[i + 2] * (1 - sa) + b * sa);
  c.px[i + 3] = Math.max(c.px[i + 3], a);
}

function inRoundedRect(x, y, w, h, rad) {
  if (x < 0 || y < 0 || x >= w || y >= h) return false;
  const r = Math.min(rad, w / 2, h / 2);
  const cx = Math.min(Math.max(x + 0.5, r), w - r);
  const cy = Math.min(Math.max(y + 0.5, r), h - r);
  const dx = x + 0.5 - cx;
  const dy = y + 0.5 - cy;
  return dx * dx + dy * dy <= r * r;
}

function fillRounded(c, rad, r, g, b, a) {
  for (let y = 0; y < c.size; y++) {
    for (let x = 0; x < c.size; x++) {
      if (inRoundedRect(x, y, c.size, c.size, rad)) blend(c, x, y, r, g, b, a);
    }
  }
}

function fillRect(c, x0, y0, x1, y1, r, g, b, a) {
  for (let y = Math.round(y0); y < Math.round(y1); y++) {
    for (let x = Math.round(x0); x < Math.round(x1); x++) blend(c, x, y, r, g, b, a);
  }
}

function fillCircle(c, cx, cy, rad, r, g, b, a) {
  for (let y = Math.round(cy - rad); y <= Math.round(cy + rad); y++) {
    for (let x = Math.round(cx - rad); x <= Math.round(cx + rad); x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= rad * rad) blend(c, x, y, r, g, b, a);
    }
  }
}

/* ------------------------------- the icon -------------------------------- */

function drawIcon(size) {
  const c = makeCanvas(size);

  // lavender circle-ish rounded square (#A9A3E8) — matches the widget accent
  fillRounded(c, size * 0.26, 169, 163, 232, 255);

  // white list marks
  const barH = Math.max(1, size * 0.072);
  const barX0 = size * 0.35;
  const barX1 = size * 0.74;
  const dotX = size * 0.26;
  const dotR = Math.max(0.9, size * 0.04);

  [0.32, 0.5, 0.68].forEach((t) => {
    const cy = size * t;
    fillRect(c, barX0, cy - barH / 2, barX1, cy + barH / 2, 255, 255, 255, 255);
    fillCircle(c, dotX, cy, dotR, 255, 255, 255, 255);
  });

  return c;
}

/* ------------------------------ write files ------------------------------ */

const outDir = path.join(__dirname, "..", "electron");
fs.mkdirSync(outDir, { recursive: true });

let allOk = true;

function writePng(name, size) {
  const canvas = drawIcon(size);
  const buf = encodePNG(size, size, canvas.px);
  fs.writeFileSync(path.join(outDir, name), buf);

  const sigOk = buf
    .slice(0, 8)
    .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);

  let off = 8;
  let idat = null;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    if (type === "IDAT") idat = buf.slice(off + 8, off + 8 + len);
    off += 12 + len;
  }
  const raw = idat ? zlib.inflateSync(idat) : null;
  const expected = (size * 4 + 1) * size;
  const ok = sigOk && w === size && h === size && !!raw && raw.length === expected;
  if (!ok) allOk = false;

  console.log(
    `${name}: ${buf.length} bytes | sig=${sigOk} | ${w}x${h} | inflated=${raw ? raw.length : 0}/${expected} | ok=${ok}`
  );
  return buf;
}

/** Wrap a 256x256 PNG inside a Vista+ .ico container (PNG-compressed entry). */
function writeIco(name, png256) {
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0); // reserved
  dir.writeUInt16LE(1, 2); // type: icon
  dir.writeUInt16LE(1, 4); // one image

  const entry = Buffer.alloc(16);
  entry[0] = 0; // width 256 → 0
  entry[1] = 0; // height 256 → 0
  entry[2] = 0; // palette
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4); // colour planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(png256.length, 8); // size of image data
  entry.writeUInt32LE(22, 12); // offset (6 + 16)

  const ico = Buffer.concat([dir, entry, png256]);
  fs.writeFileSync(path.join(outDir, name), ico);
  console.log(`${name}: ${ico.length} bytes | embedded png=${png256.length} | ok=${ico.readUInt16LE(2) === 1 && ico.readUInt32LE(12 + 0) > 0}`);
}

const png32 = writePng("tray.png", 32);
const png256 = writePng("icon.png", 256);
writeIco("icon.ico", png256);

console.log(allOk ? "icons generated OK" : "icon generation FAILED");
process.exit(allOk ? 0 : 1);
