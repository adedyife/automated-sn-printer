import fs from 'node:fs';
import bwipjs from 'bwip-js';
import { PNG } from 'pngjs';

export const YU_GOTHIC_TTC_PATH = 'C:/Windows/Fonts/YuGothB.ttc';
export const YU_GOTHIC_FACE_INDEX = 2; // Yu Gothic UI Semibold
export const YU_GOTHIC_PS_NAME = 'YuGothicUI-Semibold';
export const BWIP_YU_GOTHIC_NAME = 'YuGothicUISemibold';

let cachedTtfBuffer = null;
let loadedIntoBwip = false;

/**
 * Extract a standalone .ttf Buffer from a Windows TrueType Collection (.ttc) buffer.
 */
export function extractTtfFromTtc(ttcBuffer, faceIndex = YU_GOTHIC_FACE_INDEX) {
  if (ttcBuffer.toString('ascii', 0, 4) !== 'ttcf') {
    return ttcBuffer;
  }
  const numFonts = ttcBuffer.readUInt32BE(8);
  if (faceIndex < 0 || faceIndex >= numFonts) {
    throw new Error(`Font face index ${faceIndex} out of bounds (collection has ${numFonts} fonts)`);
  }

  const faceOffset = ttcBuffer.readUInt32BE(12 + faceIndex * 4);
  const numTables = ttcBuffer.readUInt16BE(faceOffset + 4);
  const tables = [];

  for (let i = 0; i < numTables; i += 1) {
    const entry = faceOffset + 12 + i * 16;
    tables.push({
      tag: ttcBuffer.toString('ascii', entry, entry + 4),
      checksum: ttcBuffer.readUInt32BE(entry + 4),
      offset: ttcBuffer.readUInt32BE(entry + 8),
      length: ttcBuffer.readUInt32BE(entry + 12),
    });
  }

  const headerSize = 12 + numTables * 16;
  let totalSize = headerSize;
  for (const t of tables) {
    totalSize += (t.length + 3) & ~3;
  }

  const out = Buffer.alloc(totalSize);
  ttcBuffer.copy(out, 0, faceOffset, faceOffset + 12);

  let cursor = headerSize;
  for (let i = 0; i < numTables; i += 1) {
    const t = tables[i];
    const entry = 12 + i * 16;
    out.write(t.tag, entry, 4, 'ascii');
    out.writeUInt32BE(t.checksum, entry + 4);
    out.writeUInt32BE(cursor, entry + 8);
    out.writeUInt32BE(t.length, entry + 12);
    ttcBuffer.copy(out, cursor, t.offset, t.offset + t.length);
    cursor += (t.length + 3) & ~3;
  }

  return out;
}

/**
 * Load Yu Gothic UI Semibold .ttf bytes if present on this Windows machine.
 */
export function getYuGothicSemiboldTtf() {
  if (cachedTtfBuffer !== null) {
    return cachedTtfBuffer || null;
  }
  if (!fs.existsSync(YU_GOTHIC_TTC_PATH)) {
    cachedTtfBuffer = false;
    return null;
  }
  const ttc = fs.readFileSync(YU_GOTHIC_TTC_PATH);
  cachedTtfBuffer = extractTtfFromTtc(ttc, YU_GOTHIC_FACE_INDEX);
  return cachedTtfBuffer;
}

/**
 * Register Yu Gothic UI Semibold in bwip-js once per process. Returns true if available.
 */
export function ensureBwipYuGothicFont(bwip = bwipjs) {
  if (loadedIntoBwip) return true;
  const ttf = getYuGothicSemiboldTtf();
  if (!ttf) return false;
  bwip.loadFont(BWIP_YU_GOTHIC_NAME, 100, 100, ttf);
  loadedIntoBwip = true;
  return true;
}

function rowHasInk(png, y) {
  for (let x = 0; x < png.width; x += 1) {
    const idx = (y * png.width + x) << 2;
    const luma = (png.data[idx] + png.data[idx + 1] + png.data[idx + 2]) / 3;
    if (luma < 240) return true;
  }
  return false;
}

function cropTextBounds(png) {
  let y = 0;
  // 1. Skip leading whitespace
  while (y < png.height && !rowHasInk(png, y)) y += 1;
  // 2. Skip top dummy barcode band
  while (y < png.height && rowHasInk(png, y)) y += 1;
  // 3. Skip blank gap between dummy bar and text
  while (y < png.height && !rowHasInk(png, y)) y += 1;

  if (y >= png.height) return null;

  const minY = y;
  let maxY = minY;
  let minX = png.width;
  let maxX = -1;

  for (let py = minY; py < png.height; py += 1) {
    let rowInk = false;
    for (let px = 0; px < png.width; px += 1) {
      const idx = (py * png.width + px) << 2;
      const luma = (png.data[idx] + png.data[idx + 1] + png.data[idx + 2]) / 3;
      if (luma < 240) {
        rowInk = true;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
      }
    }
    if (rowInk) {
      maxY = py;
    }
  }

  if (maxX < minX) return null;
  return { minX, maxX, minY, maxY };
}

/**
 * Render exact Yu Gothic UI Semibold text into a 1-bit ZPL ^GFA graphic bitmap.
 */
export async function renderTextGraphicForZpl({
  text,
  fontSizePt = 8,
  dpi = 600,
  maxWidthDots,
}) {
  if (!ensureBwipYuGothicFont(bwipjs)) {
    return null;
  }

  let effectivePt = fontSizePt;
  let parsed = null;
  let bounds = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    // BWIPP enforces textsize < 25, so lift scale and divide textsize proportionally to keep exact px height
    const totalTextPx = (effectivePt * dpi) / 72;
    const scale = Math.max(1, Math.ceil(totalTextPx / 20));
    const textSizePt = totalTextPx / scale;
    const textYOffset = -Math.max(4, Math.ceil(24 / scale));

    const rawBuf = await bwipjs.toBuffer({
      bcid: 'code128',
      text,
      scale,
      height: 0.5,
      includetext: true,
      textfont: BWIP_YU_GOTHIC_NAME,
      textsize: textSizePt,
      textyoffset: textYOffset,
      backgroundcolor: 'FFFFFF',
      barcolor: '000000',
      paddingwidth: 0,
      paddingheight: 0,
    });

    parsed = PNG.sync.read(rawBuf);
    bounds = cropTextBounds(parsed);
    if (!bounds) return null;

    const cropW = bounds.maxX - bounds.minX + 1;
    if (!maxWidthDots || cropW <= maxWidthDots) {
      break;
    }
    effectivePt = effectivePt * (maxWidthDots / cropW);
  }

  const width = bounds.maxX - bounds.minX + 1;
  const height = bounds.maxY - bounds.minY + 1;
  const bytesPerRow = Math.ceil(width / 8);
  const totalBytes = bytesPerRow * height;

  const hexRows = [];
  for (let y = 0; y < height; y += 1) {
    const py = bounds.minY + y;
    let rowHex = '';
    for (let byteIdx = 0; byteIdx < bytesPerRow; byteIdx += 1) {
      let byteVal = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        const x = byteIdx * 8 + bit;
        if (x < width) {
          const px = bounds.minX + x;
          const idx = (py * parsed.width + px) << 2;
          const luma = (parsed.data[idx] + parsed.data[idx + 1] + parsed.data[idx + 2]) / 3;
          if (luma < 160) {
            byteVal |= 1 << (7 - bit);
          }
        }
      }
      rowHex += byteVal.toString(16).toUpperCase().padStart(2, '0');
    }
    hexRows.push(rowHex);
  }

  return {
    width,
    height,
    bytesPerRow,
    totalBytes,
    hex: hexRows.join(''),
  };
}
