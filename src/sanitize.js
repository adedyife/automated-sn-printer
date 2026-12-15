const SERIAL_REGEX = /^[A-Za-z0-9][A-Za-z0-9 \-]{0,46}[A-Za-z0-9]$/;

export const WIDTH_MIN_IN = 0.5;
export const WIDTH_MAX_IN = 8.0;
export const HEIGHT_MIN_IN = 0.25;
export const HEIGHT_MAX_IN = 12.0;

/**
 * Sanitize and validate a serial number strictly per compliance rules:
 * alphanumeric characters, internal spaces, and hyphens only (no ZPL ^ or ~, no control chars).
 */
export function sanitizeSerial(raw) {
  if (raw === undefined || raw === null) {
    return { ok: false, error: 'Serial number is empty' };
  }

  const trimmed = String(raw).trim();
  if (!trimmed) {
    return { ok: false, error: 'Serial number is empty' };
  }

  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, error: 'Serial number contains invalid control characters' };
  }

  if (/[\^~]/.test(trimmed)) {
    return { ok: false, error: 'Serial number contains forbidden ZPL control characters (^ or ~)' };
  }

  if (/\s{3,}/.test(trimmed)) {
    return { ok: false, error: 'Serial number contains 3 or more consecutive spaces' };
  }

  if (!SERIAL_REGEX.test(trimmed)) {
    return {
      ok: false,
      error: 'Serial number must be 2-48 alphanumeric characters (spaces/hyphens allowed internally)',
    };
  }

  return { ok: true, value: trimmed };
}

/**
 * Parse a dimension cell value into inches.
 * Bare numbers default to inches; explicit "in", "\"", "mm", and "cm" suffixes are converted cleanly.
 */
export function parseDimensionInches(raw, fieldName = 'Dimension') {
  if (raw === undefined || raw === null) {
    return { ok: false, error: `${fieldName} is missing` };
  }

  const text = String(raw).trim();
  if (!text) {
    return { ok: false, error: `${fieldName} is empty` };
  }

  const match = text.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(in|inches|inch|"|mm|cm)?$/i);
  if (!match) {
    return { ok: false, error: `${fieldName} "${text}" is not a valid number` };
  }

  const numeric = Number(match[1]);
  const unit = (match[2] || 'in').toLowerCase();

  if (!Number.isFinite(numeric) || numeric <= 0) {
    return { ok: false, error: `${fieldName} must be greater than 0` };
  }

  let inches = numeric;
  if (unit === 'mm') {
    inches = numeric / 25.4;
  } else if (unit === 'cm') {
    inches = numeric / 2.54;
  }

  const isWidth = fieldName.toLowerCase().includes('width');
  const min = isWidth ? WIDTH_MIN_IN : HEIGHT_MIN_IN;
  const max = isWidth ? WIDTH_MAX_IN : HEIGHT_MAX_IN;

  if (inches < min || inches > max) {
    return {
      ok: false,
      error: `${fieldName} (${inches.toFixed(3)} in) must be between ${min} and ${max} inches`,
    };
  }

  return { ok: true, value: Number(inches.toFixed(4)) };
}

/**
 * Parse optional Copies/Qty column (defaults to 1, bounds 1-500).
 */
export function parseCopies(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: true, value: 1 };
  }
  const num = Number(String(raw).trim());
  if (!Number.isInteger(num) || num < 1 || num > 500) {
    return { ok: false, error: `Copies "${raw}" must be an integer between 1 and 500` };
  }
  return { ok: true, value: num };
}

/**
 * Produce a safe filesystem basename from a validated serial number.
 */
export function safeFilename(serial) {
  return String(serial)
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_-]/g, '');
}
