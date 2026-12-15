import fs from 'node:fs';
import { extractAllowlistedRows } from './headers.js';

/**
 * RFC-4180 CSV parser preserving exact cell positions.
 */
export function parseCsv(text) {
  const rows = [];
  let currentRow = [];
  let field = '';
  let inQuotes = false;

  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = '';
    } else if (ch === '\n') {
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  // Drop trailing empty line from final newline
  if (rows.length > 0 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
    rows.pop();
  }

  return rows;
}

function formatCsvCell(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeCsv(grid) {
  return grid.map((row) => row.map(formatCsvCell).join(',')).join('\n') + '\n';
}

export class CsvSheetSource {
  constructor({ csvPath }) {
    if (!csvPath) {
      throw new Error('--csv <path> is required when using CSV mode');
    }
    if (!fs.existsSync(csvPath)) {
      throw new Error(`CSV file not found: "${csvPath}"`);
    }
    this.csvPath = csvPath;
    this.rawGrid = [];
  }

  async readRows() {
    const content = fs.readFileSync(this.csvPath, 'utf8');
    this.rawGrid = parseCsv(content);
    return extractAllowlistedRows(this.rawGrid);
  }

  async updateStatuses(updates, cols) {
    if (!updates || updates.length === 0) return;

    const content = fs.readFileSync(this.csvPath, 'utf8');
    const grid = parseCsv(content);
    if (grid.length === 0) return;

    let statusCol = cols.status;
    if (statusCol === -1) {
      statusCol = grid[0].length;
      grid[0][statusCol] = 'Status';
    }
    const updatedAtCol = cols.updatedAt;

    for (const item of updates) {
      const idx = item.rowNumber - 1;
      if (!grid[idx]) continue;
      while (grid[idx].length <= statusCol) {
        grid[idx].push('');
      }
      grid[idx][statusCol] = item.status;

      if (updatedAtCol >= 0 && item.updatedAt) {
        while (grid[idx].length <= updatedAtCol) {
          grid[idx].push('');
        }
        grid[idx][updatedAtCol] = item.updatedAt;
      }
    }

    fs.writeFileSync(this.csvPath, serializeCsv(grid), 'utf8');
  }
}
