import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { colIndexToLetter, extractAllowlistedRows, formatA1Range } from './headers.js';

const execFileAsync = promisify(execFile);

function parseGsheetsJsonOutput(stdout) {
  const parsed = JSON.parse(stdout);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.values)) return parsed.values;
  if (parsed && Array.isArray(parsed.rows)) return parsed.rows;
  throw new Error('Unexpected JSON structure from gsheets CLI');
}

export class GsheetsCliSource {
  constructor({ sheetId, sheetTab = 'Sheet1' }) {
    if (!sheetId) {
      throw new Error('GOOGLE_SHEET_ID (or --sheet) is required for gsheets CLI mode');
    }
    this.sheetId = sheetId;
    this.sheetTab = sheetTab;
    this.headerCount = 0;
  }

  async readRows() {
    const range = formatA1Range(this.sheetTab, 'A1:Z5000');
    const { stdout } = await execFileAsync('gsheets', [
      'readonly',
      'read',
      this.sheetId,
      range,
      '--json',
    ]);
    const grid = parseGsheetsJsonOutput(stdout);
    if (grid.length > 0) {
      this.headerCount = grid[0].length;
    }
    return extractAllowlistedRows(grid);
  }

  async updateStatuses(updates, cols) {
    if (!updates || updates.length === 0) return;

    let statusCol = cols.status;
    const ops = [];

    if (statusCol === -1) {
      statusCol = Math.max(this.headerCount, cols.serial + 1, cols.width + 1, cols.height + 1);
      const headerLetter = colIndexToLetter(statusCol);
      ops.push({
        op: 'write',
        range: formatA1Range(this.sheetTab, `${headerLetter}1`),
        data: [['Status']],
      });
    }

    const statusLetter = colIndexToLetter(statusCol);
    const updatedAtLetter = cols.updatedAt >= 0 ? colIndexToLetter(cols.updatedAt) : null;

    for (const item of updates) {
      ops.push({
        op: 'write',
        range: formatA1Range(this.sheetTab, `${statusLetter}${item.rowNumber}`),
        data: [[item.status]],
      });
      if (updatedAtLetter && item.updatedAt) {
        ops.push({
          op: 'write',
          range: formatA1Range(this.sheetTab, `${updatedAtLetter}${item.rowNumber}`),
          data: [[item.updatedAt]],
        });
      }
    }

    const tempFile = path.join(os.tmpdir(), `gsheets-batch-${Date.now()}-${process.pid}.json`);
    fs.writeFileSync(tempFile, JSON.stringify(ops, null, 2), 'utf8');
    try {
      await execFileAsync('gsheets', ['mutate', 'batch', this.sheetId, '-f', tempFile]);
    } finally {
      if (fs.existsSync(tempFile)) {
        fs.unlinkSync(tempFile);
      }
    }
  }
}
