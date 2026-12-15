import {
  computeLayoutMetrics,
  encodeCode128,
  encodeCode128ToZplFd,
  resolveTemplatePlacement,
} from './code128.js';
import { renderTextGraphicForZpl } from './fonts.js';

function prepareZplGeometry(options) {
  const {
    serial,
    widthIn,
    heightIn,
    paperWidthIn = 0,
    paperHeightIn = 0,
    marginLeftIn = null,
    marginTopIn = null,
    align = 'center',
    dpi = 203,
    offsetXIn = 0,
    offsetYIn = 0,
    fontSizePt = 8,
    textOffsetYIn = 0.036,
    textOffsetXIn = 0,
  } = options;

  const { totalModules } = encodeCode128(serial);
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

  const pw = Math.round(effectivePaperW * dpi);
  const ll = Math.round(effectivePaperH * dpi);
  const templateW = Math.round(widthIn * dpi);
  const templateH = Math.round(heightIn * dpi);
  const templateX = Math.round(templateOriginXIn * dpi);
  const templateY = Math.round(templateOriginYIn * dpi);

  const lhX = Math.round(offsetXIn * dpi);
  const lhY = Math.round(offsetYIn * dpi);
  const gapDots = Math.round(textOffsetYIn * dpi);
  const fontHDots = Math.round((fontSizePt / 72) * dpi);
  const textOffsetXDots = Math.round(textOffsetXIn * dpi);

  const metrics = computeLayoutMetrics(totalModules, templateW, templateH, {
    gapDots,
    fontHDots,
  });

  if (!metrics.fits) {
    const minWidthIn = (metrics.requiredMinDots / dpi).toFixed(2);
    throw new Error(
      `Label width ${widthIn} in (${templateW} dots at ${dpi} DPI) is too narrow for "${serial}" (${totalModules} modules). Minimum width is ~${minWidthIn} in.`,
    );
  }

  return {
    serial,
    dpi,
    pw,
    ll,
    templateW,
    templateH,
    templateX,
    templateY,
    lhX,
    lhY,
    fontSizePt,
    textOffsetXDots,
    metrics,
  };
}

/**
 * Generate raw ZPL synchronously using Zebra's built-in ^A0N font.
 * Preserves Zebra ZT411CN thermal-transfer ribbon mode (never emits ^MTD).
 */
export function generateLabelZpl(options) {
  const { copies = 1 } = options;
  const geo = prepareZplGeometry(options);
  const {
    serial,
    pw,
    ll,
    templateW,
    templateH,
    templateX,
    templateY,
    lhX,
    lhY,
    textOffsetXDots,
    metrics,
  } = geo;

  let { moduleDots, barcodeX, topMargin, barHeight, textY, fontH } = metrics;

  const maxTextWidth = templateW * 0.88;
  const estTextWidth = serial.length * fontH * 0.56;
  let fontW = fontH;
  if (estTextWidth > maxTextWidth) {
    const scale = maxTextWidth / estTextWidth;
    fontH = Math.max(12, Math.floor(fontH * scale));
    fontW = Math.max(12, Math.floor(fontW * scale));
  }

  const bottomLimit = templateH - Math.max(4, Math.round(templateH * 0.04));
  if (textY + fontH > bottomLimit) {
    const overflow = textY + fontH - bottomLimit;
    barHeight = Math.max(20, barHeight - overflow);
    textY = topMargin + barHeight + metrics.gap;
  }

  const absBarcodeX = Math.max(0, templateX + barcodeX);
  const absBarcodeY = Math.max(0, templateY + topMargin);
  const absTextX = Math.max(0, templateX + textOffsetXDots);
  const absTextY = Math.max(0, templateY + textY);
  const zplBarcodeData = encodeCode128ToZplFd(serial);

  const lines = [
    '^XA',
    '^CI28',
    `^PW${pw}`,
    `^LL${ll}`,
    `^LH0,${lhY >= 0 ? lhY : 0}`,
    `^LS${lhX}`,
    ...(lhY < 0 ? [`^LT${Math.max(-120, lhY)}`] : []),
    `^FO${absBarcodeX},${absBarcodeY}`,
    `^BY${moduleDots},2.5,${barHeight}`,
    `^BCN,${barHeight},N,N,N,N`,
    `^FD${zplBarcodeData}^FS`,
    `^FO${absTextX},${absTextY}`,
    `^A0N,${fontH},${fontW}`,
    `^FB${templateW},1,0,C`,
    `^FD${serial}^FS`,
    `^PQ${copies}`,
    '^XZ',
  ];

  return `${lines.join('\n')}\n`;
}

/**
 * Generate raw ZPL rendering the exact Windows TrueType font (Yu Gothic UI Semibold) as a ^GFA bitmap,
 * falling back cleanly to ^A0N if fontMode is 'zpl' or the font file is unavailable.
 */
export async function generateLabelZplWithFont(options) {
  const { fontMode = 'truetype', copies = 1 } = options;
  if (fontMode === 'zpl') {
    return generateLabelZpl(options);
  }

  const geo = prepareZplGeometry(options);
  const {
    serial,
    dpi,
    pw,
    ll,
    templateW,
    templateH,
    templateX,
    templateY,
    lhX,
    lhY,
    fontSizePt,
    textOffsetXDots,
    metrics,
  } = geo;

  const graphic = await renderTextGraphicForZpl({
    text: serial,
    fontSizePt,
    dpi,
    maxWidthDots: Math.round(templateW * 0.92),
  });

  if (!graphic) {
    return generateLabelZpl(options);
  }

  let { moduleDots, barcodeX, topMargin, barHeight, textY } = metrics;
  const bottomLimit = templateH - Math.max(4, Math.round(templateH * 0.04));
  if (textY + graphic.height > bottomLimit) {
    const overflow = textY + graphic.height - bottomLimit;
    barHeight = Math.max(20, barHeight - overflow);
    textY = topMargin + barHeight + metrics.gap;
  }

  const absBarcodeX = Math.max(0, templateX + barcodeX);
  const absBarcodeY = Math.max(0, templateY + topMargin);
  const absTextX = Math.max(0, templateX + Math.round((templateW - graphic.width) / 2) + textOffsetXDots);
  const absTextY = Math.max(0, templateY + textY);
  const zplBarcodeData = encodeCode128ToZplFd(serial);

  const lines = [
    '^XA',
    '^CI28',
    `^PW${pw}`,
    `^LL${ll}`,
    `^LH0,${lhY >= 0 ? lhY : 0}`,
    `^LS${lhX}`,
    ...(lhY < 0 ? [`^LT${Math.max(-120, lhY)}`] : []),
    `^FO${absBarcodeX},${absBarcodeY}`,
    `^BY${moduleDots},2.5,${barHeight}`,
    `^BCN,${barHeight},N,N,N,N`,
    `^FD${zplBarcodeData}^FS`,
    `^FO${absTextX},${absTextY}`,
    `^GFA,${graphic.totalBytes},${graphic.totalBytes},${graphic.bytesPerRow},${graphic.hex}^FS`,
    `^PQ${copies}`,
    '^XZ',
  ];

  return `${lines.join('\n')}\n`;
}

/**
 * Combine multiple ZPL label scripts into one continuous thermal print stream.
 */
export function combineBatchZpl(zplStrings) {
  return zplStrings.map((s) => s.trimEnd()).join('\n') + '\n';
}
