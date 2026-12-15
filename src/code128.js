/**
 * Pure-JS ISO/IEC 15417 Code 128 encoder (Auto Code Set B + Code Set C optimization).
 * Used for exact module-count sizing in ZPL/PNG and direct crisp vector drawing in PDF.
 */

export const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const CODE_C = 99;
const CODE_B = 100;
const START_B = 104;
const START_C = 105;
const STOP = 106;

function countConsecutiveDigits(str, index) {
  let count = 0;
  while (index + count < str.length) {
    const code = str.charCodeAt(index + count);
    if (code < 48 || code > 57) break;
    count += 1;
  }
  return count;
}

function validateCodeBText(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('Cannot encode empty text in Code 128');
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch < 32 || ch > 127) {
      throw new Error(`Unsupported character code ${ch} at index ${i} for Code 128`);
    }
  }
}

/**
 * Optimal Code 128 encoding using Code Set B and Code Set C (matching standard ^BCN,,,A printers).
 */
export function encodeCode128(text) {
  validateCodeBText(text);

  const codes = [];
  let i = 0;
  const startDigits = countConsecutiveDigits(text, 0);
  let mode;

  // Use Start C if entire text is 2 digits, or starts with 4+ digits.
  if ((text.length === 2 && startDigits === 2) || startDigits >= 4) {
    mode = 'C';
    codes.push(START_C);
  } else {
    mode = 'B';
    codes.push(START_B);
  }

  while (i < text.length) {
    const digits = countConsecutiveDigits(text, i);

    if (mode === 'C') {
      if (digits >= 2) {
        codes.push(Number(text.slice(i, i + 2)));
        i += 2;
      } else {
        codes.push(CODE_B);
        mode = 'B';
      }
    } else {
      // Switch from B to C when 4+ digits remain (or 2 digits at the very end saves nothing, 4+ saves >= 1 symbol)
      const isAtEnd = i + digits === text.length;
      if (digits >= 4 && (digits % 2 === 0 || digits >= 6 || !isAtEnd)) {
        // If odd digit count at start of run, emit 1 Code B digit first so remaining even run stays in C
        if (digits % 2 === 1) {
          codes.push(text.charCodeAt(i) - 32);
          i += 1;
        }
        codes.push(CODE_C);
        mode = 'C';
      } else {
        codes.push(text.charCodeAt(i) - 32);
        i += 1;
      }
    }
  }

  // Modulo 103 check character
  let checksum = codes[0];
  for (let idx = 1; idx < codes.length; idx += 1) {
    checksum += codes[idx] * idx;
  }
  codes.push(checksum % 103);
  codes.push(STOP);

  const modules = [];
  const bars = [];
  let cursor = 0;

  for (const symbol of codes) {
    const pattern = CODE128_PATTERNS[symbol];
    for (let j = 0; j < pattern.length; j += 1) {
      const width = Number(pattern[j]);
      modules.push(width);
      if (j % 2 === 0) {
        bars.push({ x: cursor, width });
      }
      cursor += width;
    }
  }

  return {
    codes,
    modules,
    totalModules: cursor,
    bars,
  };
}

/**
 * Convert optimal Code 128 symbols into ZPL II ^BC Mode N invocation string
 * so Zebra printers use the exact same module count (no Code B expansion).
 */
export function encodeCode128ToZplFd(text) {
  const { codes } = encodeCode128(text);
  // Exclude trailing Modulo 103 check digit and Stop (106); printer adds both automatically.
  const payload = codes.slice(0, -2);
  let mode = 'B';
  let out = '';

  for (const code of payload) {
    if (code === START_C) {
      out += '>;';
      mode = 'C';
    } else if (code === START_B) {
      out += '>:';
      mode = 'B';
    } else if (mode !== 'C' && code === CODE_C) {
      out += '>5';
      mode = 'C';
    } else if (mode !== 'B' && code === CODE_B) {
      out += '>6';
      mode = 'B';
    } else if (mode === 'C') {
      out += String(code).padStart(2, '0');
    } else {
      const ch = String.fromCharCode(code + 32);
      out += ch === '>' ? '>0' : ch;
    }
  }

  return out;
}

/**
 * Resolve paper canvas size and template origin (in inches) from margins and alignment.
 */
export function resolveTemplatePlacement({
  widthIn,
  heightIn,
  paperWidthIn = 0,
  paperHeightIn = 0,
  marginLeftIn = null,
  marginTopIn = null,
  align = 'center',
}) {
  const effectivePaperW = Math.max(paperWidthIn || widthIn, widthIn);
  const effectivePaperH = Math.max(paperHeightIn || heightIn, heightIn);

  let templateOriginXIn = 0;
  if (marginLeftIn !== null && marginLeftIn !== undefined && Number.isFinite(marginLeftIn)) {
    const maxMarginX = Math.max(0, effectivePaperW - widthIn);
    templateOriginXIn = Math.min(Math.max(0, marginLeftIn), maxMarginX);
  } else if (align === 'center') {
    templateOriginXIn = Math.max(0, (effectivePaperW - widthIn) / 2);
  }

  let templateOriginYIn = 0;
  if (marginTopIn !== null && marginTopIn !== undefined && Number.isFinite(marginTopIn)) {
    const maxMarginY = Math.max(0, effectivePaperH - heightIn);
    templateOriginYIn = Math.min(Math.max(0, marginTopIn), maxMarginY);
  } else {
    templateOriginYIn = Math.max(0, (effectivePaperH - heightIn) / 2);
  }

  return {
    effectivePaperW,
    effectivePaperH,
    templateOriginXIn,
    templateOriginYIn,
  };
}

/**
 * Shared layout sizing metrics in device dots (for ZPL or raster PNG).
 */
export function computeLayoutMetrics(totalModules, widthDots, heightDots, options = {}) {
  const moduleDots = Math.min(10, Math.floor(widthDots / (totalModules + 20)));
  if (moduleDots < 1) {
    return {
      fits: false,
      moduleDots: 0,
      requiredMinDots: totalModules + 20,
    };
  }

  const barcodeWidthDots = totalModules * moduleDots;
  const barcodeX = Math.round((widthDots - barcodeWidthDots) / 2);
  const topMargin = Math.max(6, Math.round(heightDots * 0.085));
  const barHeight = Math.max(24, Math.round(heightDots * 0.56));
  const gap =
    options.gapDots !== undefined
      ? Math.max(2, Math.round(options.gapDots))
      : Math.max(4, Math.round(heightDots * 0.05));
  const textY = topMargin + barHeight + gap;
  const fontH =
    options.fontHDots !== undefined
      ? Math.max(12, Math.round(options.fontHDots))
      : Math.max(14, Math.round(heightDots * 0.19));

  return {
    fits: true,
    moduleDots,
    barcodeWidthDots,
    barcodeX,
    topMargin,
    barHeight,
    gap,
    textY,
    fontH,
  };
}
