const HEADER_ALIASES = {
  serial: ['serial', 'serialnumber', 'serialno', 'sn', 'barcode', 'terminalserial'],
  width: ['width', 'wiidth', 'widthin', 'widthinches', 'labelwidth'],
  height: ['height', 'heightin', 'heightinches', 'labelheight'],
  status: ['status', 'printstatus', 'pipelinestatus', 'handled', 'done', 'printed', 'processed'],
  copies: [
    'copies',
    'copy',
    'qty',
    'quantity',
    'numberofcopies',
    'noofcopies',
    'numcopies',
    'count',
    'printcopies',
  ],
  updatedAt: ['updatedat', 'processedat', 'printedat', 'timestamp'],
  dpi: ['dpi', 'printerdpi', 'resolution'],
};

function normalizeHeader(cell) {
  return String(cell ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Convert zero-based column index to A1 column letter (0 -> A, 25 -> Z, 26 -> AA).
 */
export function colIndexToLetter(colIdx) {
  let n = colIdx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Map known column indices from a header row.
 * Privacy rule: only allowlisted column indices are extracted; all other columns are ignored.
 */
export function detectColumns(headerRow) {
  if (!Array.isArray(headerRow) || headerRow.length === 0) {
    throw new Error('Sheet is missing a header row');
  }

  const cols = {
    serial: -1,
    width: -1,
    height: -1,
    status: -1,
    copies: -1,
    updatedAt: -1,
    dpi: -1,
  };

  headerRow.forEach((cell, idx) => {
    const norm = normalizeHeader(cell);
    if (!norm) return;
    for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
      if (cols[key] === -1 && aliases.includes(norm)) {
        cols[key] = idx;
      }
    }
  });

  const missing = [];
  if (cols.serial === -1) missing.push('SerialNumber');
  if (cols.width === -1) missing.push('Width');
  if (cols.height === -1) missing.push('Height');

  if (missing.length > 0) {
    throw new Error(
      `Required column(s) not found in header row: ${missing.join(', ')}. Found headers: [${headerRow.join(', ')}]`,
    );
  }

  return cols;
}

/**
 * Extract strictly allowlisted fields from raw grid rows (row 0 = header).
 * Any extra columns (e.g. merchant PII) are never read or retained.
 */
export function extractAllowlistedRows(gridRows) {
  if (!Array.isArray(gridRows) || gridRows.length === 0) {
    return { cols: null, rows: [] };
  }

  const cols = detectColumns(gridRows[0]);
  const rows = [];

  for (let i = 1; i < gridRows.length; i += 1) {
    const row = gridRows[i] || [];
    const rawSerial = row[cols.serial] ?? '';
    const rawWidth = row[cols.width] ?? '';
    const rawHeight = row[cols.height] ?? '';
    const rawStatus = cols.status >= 0 ? (row[cols.status] ?? '') : '';
    const rawCopies = cols.copies >= 0 ? (row[cols.copies] ?? '') : '';
    const rawUpdatedAt = cols.updatedAt >= 0 ? (row[cols.updatedAt] ?? '') : '';
    const rawDpi = cols.dpi >= 0 ? (row[cols.dpi] ?? '') : '';

    // Skip completely blank lines
    if (
      String(rawSerial).trim() === '' &&
      String(rawWidth).trim() === '' &&
      String(rawHeight).trim() === ''
    ) {
      continue;
    }

    rows.push({
      rowNumber: i + 1, // 1-based sheet row number
      rawSerial: String(rawSerial),
      rawWidth: String(rawWidth),
      rawHeight: String(rawHeight),
      status: String(rawStatus).trim(),
      rawCopies: String(rawCopies),
      updatedAt: String(rawUpdatedAt).trim(),
      rawDpi: String(rawDpi).trim(),
    });
  }

  return { cols, rows };
}

/**
 * Format an A1 range safely, quoting tab names that contain spaces or special characters.
 */
export function formatA1Range(tabName, a1) {
  const safeTab = /^[A-Za-z0-9_]+$/.test(tabName)
    ? tabName
    : `'${String(tabName).replace(/'/g, "''")}'`;
  return `${safeTab}!${a1}`;
}
