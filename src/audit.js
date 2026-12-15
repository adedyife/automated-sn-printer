import fs from 'node:fs';
import path from 'node:path';

const AUDIT_HEADER =
  'timestamp,batch_id,row_number,serial_number,width_in,height_in,copies,dpi,status,zpl_file,png_file\n';

function csvEscape(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Append privacy-safe audit entries to output/audit-log.csv.
 * Only sanitized serial numbers, label geometry, and pipeline status are ever recorded.
 */
export function appendAuditEntries(outputDir, entries) {
  if (!entries || entries.length === 0) return;

  fs.mkdirSync(outputDir, { recursive: true });
  const auditPath = path.join(outputDir, 'audit-log.csv');

  const needsHeader = !fs.existsSync(auditPath) || fs.statSync(auditPath).size === 0;
  const lines = [];
  if (needsHeader) {
    lines.push(AUDIT_HEADER.trimEnd());
  }

  for (const entry of entries) {
    lines.push(
      [
        entry.timestamp,
        entry.batchId,
        entry.rowNumber,
        entry.serialNumber,
        entry.widthIn,
        entry.heightIn,
        entry.copies,
        entry.dpi,
        entry.status,
        entry.zplFile || '',
        entry.pngFile || '',
      ]
        .map(csvEscape)
        .join(','),
    );
  }

  fs.appendFileSync(auditPath, `${lines.join('\n')}\n`, 'utf8');
}
