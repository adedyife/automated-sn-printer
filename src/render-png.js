import bwipjs from 'bwip-js';
import { PNG } from 'pngjs';
import { encodeCode128, resolveTemplatePlacement } from './code128.js';
import { BWIP_YU_GOTHIC_NAME, ensureBwipYuGothicFont } from './fonts.js';

function createWhiteCanvas(width, height) {
  const png = new PNG({ width, height });
  png.data.fill(255);
  return png;
}

function blitIntoRegion(canvas, sprite, regionX, regionY, regionW, regionH) {
  const startX = regionX + Math.max(0, Math.floor((regionW - sprite.width) / 2));
  const startY = regionY + Math.max(0, Math.floor((regionH - sprite.height) / 2));

  for (let y = 0; y < sprite.height; y += 1) {
    const dstY = startY + y;
    if (dstY < 0 || dstY >= canvas.height) continue;
    for (let x = 0; x < sprite.width; x += 1) {
      const dstX = startX + x;
      if (dstX < 0 || dstX >= canvas.width) continue;
      const srcIdx = (y * sprite.width + x) << 2;
      const dstIdx = (dstY * canvas.width + dstX) << 2;
      canvas.data[dstIdx] = sprite.data[srcIdx];
      canvas.data[dstIdx + 1] = sprite.data[srcIdx + 1];
      canvas.data[dstIdx + 2] = sprite.data[srcIdx + 2];
      canvas.data[dstIdx + 3] = sprite.data[srcIdx + 3];
    }
  }
}

/**
 * Render an exact physical-dimension PNG label at target DPI (default 300 DPI).
 * Matches BarTender margins, Yu Gothic UI Semibold 8pt font, and +0.036 in vertical text offset.
 */
export async function renderLabelPng({
  serial,
  widthIn,
  heightIn,
  paperWidthIn = 0,
  paperHeightIn = 0,
  marginLeftIn = 0,
  marginTopIn = 0,
  align = 'center',
  fontSizePt = 8,
  textOffsetYIn = 0.036,
  textOffsetXIn = 0,
  dpi = 300,
}) {
  const { effectivePaperW, effectivePaperH, templateOriginXIn, templateOriginYIn } =
    resolveTemplatePlacement({
      widthIn,
      heightIn,
      paperWidthIn,
      paperHeightIn,
      marginLeftIn,
      marginTopIn,
      align,
    });

  const canvasW = Math.round(effectivePaperW * dpi);
  const canvasH = Math.round(effectivePaperH * dpi);
  const templateW = Math.round(widthIn * dpi);
  const templateH = Math.round(heightIn * dpi);
  const templateX = Math.round(templateOriginXIn * dpi);
  const templateY = Math.round(templateOriginYIn * dpi);

  const { totalModules } = encodeCode128(serial);
  const hasYuGothic = ensureBwipYuGothicFont(bwipjs);

  let scaleX = Math.max(1, Math.floor(templateW / (totalModules + 20)));
  const pxPerMmAtScale1 = 72 / 25.4;

  let barHeightRatio = 0.56;
  let effectiveFontPt = fontSizePt;
  let sprite = null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const targetBarPx = Math.max(18, Math.round(templateH * barHeightRatio));
    const bwipHeightMm = targetBarPx / (pxPerMmAtScale1 * scaleX);
    const textSizePt = Math.max(4, (effectiveFontPt * (dpi / 72)) / scaleX);
    // BWIPP uses Cartesian Y-up coordinates, so negative textyoffset creates downward gap below bars
    const textYOffset = -((textOffsetYIn * dpi) / scaleX);
    const textXOffset = (textOffsetXIn * dpi) / scaleX;

    const bwipOpts = {
      bcid: 'code128',
      text: serial,
      scaleX,
      scaleY: scaleX,
      height: bwipHeightMm,
      includetext: true,
      textxalign: 'center',
      textsize: textSizePt,
      textyoffset: textYOffset,
      textxoffset: textXOffset,
      backgroundcolor: 'FFFFFF',
      barcolor: '000000',
      paddingwidth: 0,
      paddingheight: 0,
    };

    if (hasYuGothic) {
      bwipOpts.textfont = BWIP_YU_GOTHIC_NAME;
    }

    const rawBuf = await bwipjs.toBuffer(bwipOpts);
    const parsed = PNG.sync.read(rawBuf);
    const fitsWidth = parsed.width <= Math.floor(templateW * 0.94);
    const fitsHeight = parsed.height <= Math.floor(templateH * 0.92);

    sprite = parsed;
    if (fitsWidth && fitsHeight) {
      break;
    }

    if (!fitsWidth && scaleX > 1) {
      scaleX -= 1;
    }
    if (!fitsHeight) {
      barHeightRatio *= 0.88;
      effectiveFontPt *= 0.95;
    }
  }

  const canvas = createWhiteCanvas(canvasW, canvasH);
  blitIntoRegion(canvas, sprite, templateX, templateY, templateW, templateH);
  return PNG.sync.write(canvas);
}
