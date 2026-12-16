import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { resolveConfig } from '../src/config.js';
import * as configModule from '../src/config.js';
import { runOnce } from '../src/pipeline.js';
import { formatPowerShellError, runPowerShell } from '../src/printer.js';

const quietLogger = {
  log: () => {},
  warn: () => {},
  error: () => {},
};

test('end-to-end CSV pipeline generates ZPL, exact-size PNG, PDF, updates status, and strips PII', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barcode-pipeline-'));
  try {
    const csvPath = path.join(tmpDir, 'sheet.csv');
    const outDir = path.join(tmpDir, 'output');

    // Include an extra PII column ("PhoneNumber") and an invalid row to verify privacy & per-row error handling
    const csvContent = [
      'SerialNumber,Width,Height,Copies,PhoneNumber,Status,UpdatedAt',
      '83250829431679 S,1.693,0.591,1,+2348012345678,,',
      'POS-99887766,2.0,0.75,2,+2348099999999,,',
      'BAD^ZPL,2.0,0.75,1,+2348011111111,,',
    ].join('\n') + '\n';
    fs.writeFileSync(csvPath, csvContent, 'utf8');

    const config = resolveConfig(
      {
        csv: csvPath,
        output: outDir,
        dpi: '203',
        'png-dpi': '300',
      },
      tmpDir,
    );

    const result = await runOnce(config, quietLogger);
    assert.equal(result.processed, 3);
    assert.equal(result.succeeded, 2);
    assert.equal(result.failed, 1);
    assert.ok(result.batchDir && fs.existsSync(result.batchDir));

    // Verify batch.zpl uses fixed 2.559 in paper width (519 dots at 203 DPI), Mode N, and strips PII
    const batchZpl = fs.readFileSync(result.batchZplPath, 'utf8');
    assert.match(batchZpl, /\^PW519\b/);
    assert.match(batchZpl, /\^LS0\b/);
    assert.match(batchZpl, /\^BCN,\d+,N,N,N,N\b/);
    assert.match(batchZpl, /\^FD>;83250829431679>6 S\^FS/);
    assert.match(batchZpl, /\^FD>:POS->599887766\^FS/);
    assert.equal(batchZpl.includes('BAD^ZPL'), false);
    assert.equal(batchZpl.includes('+234'), false);

    // Verify PNG exact pixel dimensions (2.56 * 300 = 768, 0.591 * 300 = 177) with 0.433 in L/R margins
    const pngPath = path.join(result.batchDir, 'png', '83250829431679_S_r2.png');
    assert.ok(fs.existsSync(pngPath));
    const parsedPng = PNG.sync.read(fs.readFileSync(pngPath));
    assert.equal(parsedPng.width, 768);
    assert.equal(parsedPng.height, 177);

    // Verify left margin (x < 120) and right margin (x > 648) stay pure white
    for (let y = 0; y < parsedPng.height; y += 10) {
      for (let x = 0; x < 120; x += 20) {
        const idx = (y * parsedPng.width + x) << 2;
        assert.equal(parsedPng.data[idx], 255);
        assert.equal(parsedPng.data[idx + 1], 255);
        assert.equal(parsedPng.data[idx + 2], 255);
      }
      for (let x = 648; x < parsedPng.width; x += 20) {
        const idx = (y * parsedPng.width + x) << 2;
        assert.equal(parsedPng.data[idx], 255);
        assert.equal(parsedPng.data[idx + 1], 255);
        assert.equal(parsedPng.data[idx + 2], 255);
      }
    }

    // Verify multi-page vector PDF header & non-empty size (1 + 2 = 3 pages)
    assert.ok(fs.existsSync(result.batchPdfPath));
    const pdfBuf = fs.readFileSync(result.batchPdfPath);
    assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
    assert.ok(pdfBuf.length > 500);

    // Verify privacy-safe audit log never contains PII
    const auditLog = fs.readFileSync(path.join(outDir, 'audit-log.csv'), 'utf8');
    assert.match(auditLog, /83250829431679 S/);
    assert.equal(auditLog.includes('2348012345678'), false);
    assert.equal(auditLog.includes('PhoneNumber'), false);

    // Verify CSV Status write-back
    const updatedCsv = fs.readFileSync(csvPath, 'utf8');
    assert.match(updatedCsv, /83250829431679 S,1\.693,0\.591,1,\+2348012345678,Generated,/);
    assert.match(updatedCsv, /BAD\^ZPL,2\.0,0\.75,1,\+2348011111111,Error:/);

    // Verify second run skips already-processed rows (idempotency)
    const secondRun = await runOnce(config, quietLogger);
    assert.equal(secondRun.processed, 0);
    assert.equal(secondRun.skipped, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supports SN PRINTER schema (MODEL, SN, WIIDTH/WIDTH, HEIGHT, HANDLED, UPDATED_AT)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-printer-schema-'));
  try {
    const csvPath = path.join(tmpDir, 'sn-printer.csv');
    const outDir = path.join(tmpDir, 'output');

    const csvContent = [
      'MODEL,SN,NUMBER OF COPIES,WIIDTH ,HEIGHT,HANDLED,UPDATED_AT',
      'AISINO A90,83250829431679 S,3,1.693,0.591,NO,',
      'PAX A920,83250829448429 S,,1.693,0.591,FALSE,',
      'NEXGO N5,SN202600041928 A,5,1.693,0.591,YES,2026-12-15T10:00:00Z',
    ].join('\n') + '\n';
    fs.writeFileSync(csvPath, csvContent, 'utf8');

    const config = resolveConfig(
      {
        csv: csvPath,
        output: outDir,
      },
      tmpDir,
    );

    const result = await runOnce(config, quietLogger);
    assert.equal(result.processed, 2);
    assert.equal(result.succeeded, 2);
    assert.equal(result.skipped, 1);
    assert.equal(result.totalStickers, 4);

    const batchZpl = fs.readFileSync(result.batchZplPath, 'utf8');
    assert.match(batchZpl, /\^PQ3\b/);

    const updatedCsv = fs.readFileSync(csvPath, 'utf8');
    assert.match(updatedCsv, /AISINO A90,83250829431679 S,3,1\.693,0\.591,Generated,/);
    assert.match(updatedCsv, /PAX A920,83250829448429 S,,1\.693,0\.591,Generated,/);
    assert.match(updatedCsv, /NEXGO N5,SN202600041928 A,5,1\.693,0\.591,YES,2026-12-15T10:00:00Z/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supports QUANTITY column alias for multi-label print runs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantity-col-'));
  try {
    const csvPath = path.join(tmpDir, 'qty.csv');
    const outDir = path.join(tmpDir, 'output');
    fs.writeFileSync(
      csvPath,
      'SN,QUANTITY,WIDTH,HEIGHT,HANDLED\n83251211434414,4,1.693,0.591,\n',
      'utf8',
    );
    const config = resolveConfig({ csv: csvPath, output: outDir }, tmpDir);
    const result = await runOnce(config, quietLogger);
    assert.equal(result.totalStickers, 4);
    assert.match(fs.readFileSync(result.batchZplPath, 'utf8'), /\^PQ4\b/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveConfig rejects out-of-range MARGIN_LEFT_IN with clear inches message', () => {
  assert.throws(
    () =>
      resolveConfig(
        {
          'paper-width': '2.559',
          'margin-left': '30',
        },
        os.tmpdir(),
      ),
    /MARGIN_LEFT_IN \(30\) must be in INCHES/i,
  );
});

test('loadDotEnv and default resolveConfig fall back cleanly to repo root .env when cwd has no .env', () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barcode-empty-cwd-'));
  const prevCwd = process.cwd();
  const prevKeys = new Set(Object.keys(process.env));
  try {
    process.chdir(emptyDir);
    if (typeof configModule.loadDotEnv === 'function') {
      assert.doesNotThrow(() => configModule.loadDotEnv());
    }
    const cfg = resolveConfig({ csv: path.join(emptyDir, 'dummy.csv') });
    assert.ok(cfg);
  } finally {
    process.chdir(prevCwd);
    for (const key of Object.keys(process.env)) {
      if (!prevKeys.has(key)) {
        delete process.env[key];
      }
    }
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('runOnce rejects and never marks rows Printed when printerTarget fails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barcode-fail-print-'));
  try {
    const csvPath = path.join(tmpDir, 'sheet.csv');
    const outDir = path.join(tmpDir, 'output');
    fs.writeFileSync(
      csvPath,
      'SerialNumber,Width,Height,Status,UpdatedAt\n83260306401567  S,1.693,0.591,,\n',
      'utf8',
    );

    const config = resolveConfig(
      {
        csv: csvPath,
        output: outDir,
        dpi: '203',
        printer: process.platform === 'win32'
          ? 'win://NonExistent_Printer_Test_99999'
          : 'tcp://127.0.0.1:1',
      },
      tmpDir,
    );

    let caughtError = null;
    try {
      await runOnce(config, quietLogger);
    } catch (err) {
      caughtError = err;
    }
    assert.ok(caughtError, 'runOnce must reject on a failing printer target');
    assert.match(
      caughtError.message,
      /Printer 'NonExistent_Printer_Test_99999' not found|Failed to open printer|Print job .* failed|did not complete|ECONNREFUSED|timeout/i,
    );
    assert.equal(/CLIXML|-EncodedCommand|<Objs/i.test(caughtError.message), false);

    const csvAfter = fs.readFileSync(csvPath, 'utf8');
    assert.equal(/\bPrinted\b/i.test(csvAfter), false);
    const auditPath = path.join(outDir, 'audit-log.csv');
    if (fs.existsSync(auditPath)) {
      const auditAfter = fs.readFileSync(auditPath, 'utf8');
      assert.equal(/,Printed,/i.test(auditAfter), false);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('formatPowerShellError extracts clean message from CLIXML stderr without progress XML or stack noise', () => {
  const sampleClixml = [
    '#< CLIXML',
    '<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">',
    '<Obj S="progress" RefId="0"><MS><S N="Activity">Preparing modules for first use.</S></MS></Obj>',
    '<S S="Error">Printer &apos;ZDesigner ZT411-600dpi ZPL&apos; on USB001 is unresponsive._x000D__x000A_</S>',
    '<S S="Error">At line:17 char:5_x000D__x000A_</S>',
    '<S S="Error">+     throw "Printer ..."_x000D__x000A_</S>',
    '<S S="Error">    + CategoryInfo          : OperationStopped: (:String) [], RuntimeException_x000D__x000A_</S>',
    '</Objs>',
  ].join('');

  const formatted = formatPowerShellError(
    sampleClixml,
    'Command failed: powershell.exe -NoProfile -NonInteractive -EncodedCommand JABFAHI=',
  );

  assert.equal(formatted, "Printer 'ZDesigner ZT411-600dpi ZPL' on USB001 is unresponsive.");
  assert.equal(/CLIXML|<Obj|At line:|-EncodedCommand/i.test(formatted), false);
});

test(
  'runPowerShell exits 0 even after SilentlyContinue sets $? = $false before script completion',
  { skip: process.platform !== 'win32' },
  async () => {
    const script = `
$ErrorActionPreference = 'Stop'
while ($true) {
  $missing = Get-Item 'C:\\__nonexistent_path_99999__' -ErrorAction SilentlyContinue
  if (-not $missing) { break }
}
Write-Output 'PRINT_CONFIRMED:42'
`.trim();

    const { stdout } = await runPowerShell(script);
    assert.match(stdout, /PRINT_CONFIRMED:42/);
  },
);
