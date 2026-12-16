import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendAuditEntries } from './audit.js';
import { printZpl } from './printer.js';
import { renderBatchPdf } from './render-pdf.js';
import { renderLabelPng } from './render-png.js';
import {
  parseCopies,
  parseDimensionInches,
  safeFilename,
  sanitizeSerial,
} from './sanitize.js';
import { AppsScriptSheetSource } from './sheets/apps-script.js';
import { createSheetSource } from './sheets/index.js';
import { combineBatchZpl, generateLabelZplWithFont } from './zpl.js';

function formatBatchTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function isActionableStatus(status, force) {
  if (force) return true;
  const norm = String(status ?? '').trim().toLowerCase();
  return (
    norm === '' ||
    norm === 'pending' ||
    norm === 'queued' ||
    norm === 'new' ||
    norm === 'no' ||
    norm === 'false'
  );
}

function parseRowDpi(rawDpi, defaultDpi) {
  if (!rawDpi) return { ok: true, value: defaultDpi };
  const num = Number(rawDpi);
  if (![203, 300, 600].includes(num)) {
    return { ok: false, error: `Row DPI "${rawDpi}" must be 203, 300, or 600` };
  }
  return { ok: true, value: num };
}

/**
 * Execute one pipeline pass over actionable rows in the configured sheet/CSV source.
 */
export async function runOnce(config, logger = console, runtimeOpts = {}) {
  const source = runtimeOpts.source || createSheetSource(config);
  const { cols, rows } =
    runtimeOpts.preloadedGrid && typeof source.parseGrid === 'function'
      ? source.parseGrid(runtimeOpts.preloadedGrid)
      : await source.readRows();

  if (!cols || rows.length === 0) {
    logger.log('No data rows found in sheet.');
    return {
      processed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      totalStickers: 0,
      batchDir: null,
    };
  }

  const actionable = rows.filter((r) => isActionableStatus(r.status, config.force));
  if (actionable.length === 0) {
    logger.log(`All ${rows.length} row(s) are already processed. Nothing to do.`);
    return {
      processed: 0,
      succeeded: 0,
      failed: 0,
      skipped: rows.length,
      totalStickers: 0,
      batchDir: null,
    };
  }

  const nowIso = new Date().toISOString();
  const batchId = `batch-${formatBatchTimestamp()}`;
  const batchDir = path.join(config.outputDir, batchId);
  const zplDir = path.join(batchDir, 'zpl');
  const pngDir = path.join(batchDir, 'png');

  const seenSerials = new Set();
  const validItems = [];
  const statusUpdates = [];
  const auditEntries = [];
  let failedCount = 0;

  for (const row of actionable) {
    const serialRes = sanitizeSerial(row.rawSerial);
    const widthRes = parseDimensionInches(row.rawWidth, 'Width');
    const heightRes = parseDimensionInches(row.rawHeight, 'Height');
    const copiesRes = parseCopies(row.rawCopies);
    const dpiRes = parseRowDpi(row.rawDpi, config.zplDpi);

    const errors = [];
    if (!serialRes.ok) errors.push(serialRes.error);
    if (!widthRes.ok) errors.push(widthRes.error);
    if (!heightRes.ok) errors.push(heightRes.error);
    if (!copiesRes.ok) errors.push(copiesRes.error);
    if (!dpiRes.ok) errors.push(dpiRes.error);

    if (errors.length === 0 && !config.allowDuplicates && seenSerials.has(serialRes.value)) {
      errors.push(`Duplicate serial "${serialRes.value}" in batch`);
    }

    if (errors.length > 0) {
      failedCount += 1;
      const errStatus = `Error: ${errors.join('; ')}`;
      logger.warn(`Row ${row.rowNumber}: ${errStatus}`);
      statusUpdates.push({
        rowNumber: row.rowNumber,
        status: errStatus,
        updatedAt: nowIso,
      });
      auditEntries.push({
        timestamp: nowIso,
        batchId,
        rowNumber: row.rowNumber,
        serialNumber: serialRes.ok ? serialRes.value : '(invalid)',
        widthIn: widthRes.ok ? widthRes.value : '',
        heightIn: heightRes.ok ? heightRes.value : '',
        copies: copiesRes.ok ? copiesRes.value : '',
        dpi: dpiRes.ok ? dpiRes.value : config.zplDpi,
        status: errStatus,
      });
      continue;
    }

    seenSerials.add(serialRes.value);

    // Pre-generate ZPL so any geometry error (e.g. label too narrow) is caught per row
    try {
      const zpl = await generateLabelZplWithFont({
        serial: serialRes.value,
        widthIn: widthRes.value,
        heightIn: heightRes.value,
        paperWidthIn: config.paperWidthIn,
        paperHeightIn: config.paperHeightIn,
        marginLeftIn: config.marginLeftIn,
        marginTopIn: config.marginTopIn,
        align: config.templateAlign,
        fontSizePt: config.fontSizePt,
        textOffsetYIn: config.textOffsetYIn,
        textOffsetXIn: config.textOffsetXIn,
        fontMode: config.fontMode,
        dpi: dpiRes.value,
        copies: copiesRes.value,
        offsetXIn: config.offsetXIn,
        offsetYIn: config.offsetYIn,
      });

      validItems.push({
        rowNumber: row.rowNumber,
        serial: serialRes.value,
        widthIn: widthRes.value,
        heightIn: heightRes.value,
        paperWidthIn: config.paperWidthIn,
        paperHeightIn: config.paperHeightIn,
        marginLeftIn: config.marginLeftIn,
        marginTopIn: config.marginTopIn,
        align: config.templateAlign,
        fontSizePt: config.fontSizePt,
        textOffsetYIn: config.textOffsetYIn,
        textOffsetXIn: config.textOffsetXIn,
        copies: copiesRes.value,
        dpi: dpiRes.value,
        zpl,
      });
    } catch (err) {
      failedCount += 1;
      const errStatus = `Error: ${err.message}`;
      logger.warn(`Row ${row.rowNumber} (${serialRes.value}): ${errStatus}`);
      statusUpdates.push({
        rowNumber: row.rowNumber,
        status: errStatus,
        updatedAt: nowIso,
      });
      auditEntries.push({
        timestamp: nowIso,
        batchId,
        rowNumber: row.rowNumber,
        serialNumber: serialRes.value,
        widthIn: widthRes.value,
        heightIn: heightRes.value,
        copies: copiesRes.value,
        dpi: dpiRes.value,
        status: errStatus,
      });
    }
  }

  let printed = false;
  let batchZplPath = '';
  let batchPdfPath = '';

  if (validItems.length > 0 && !config.dryRun) {
    fs.mkdirSync(zplDir, { recursive: true });
    fs.mkdirSync(pngDir, { recursive: true });

    const zplList = [];
    for (const item of validItems) {
      const base = `${safeFilename(item.serial)}_r${item.rowNumber}`;
      const zplFile = path.join(zplDir, `${base}.zpl`);
      const pngFile = path.join(pngDir, `${base}.png`);

      fs.writeFileSync(zplFile, item.zpl, 'utf8');
      const pngBuf = await renderLabelPng({
        serial: item.serial,
        widthIn: item.widthIn,
        heightIn: item.heightIn,
        paperWidthIn: item.paperWidthIn,
        paperHeightIn: item.paperHeightIn,
        marginLeftIn: item.marginLeftIn,
        marginTopIn: item.marginTopIn,
        align: item.align,
        fontSizePt: item.fontSizePt,
        textOffsetYIn: item.textOffsetYIn,
        textOffsetXIn: item.textOffsetXIn,
        dpi: config.pngDpi,
      });
      fs.writeFileSync(pngFile, pngBuf);

      item.zplFile = path.relative(config.outputDir, zplFile);
      item.pngFile = path.relative(config.outputDir, pngFile);
      zplList.push(item.zpl);
    }

    const batchZpl = combineBatchZpl(zplList);
    batchZplPath = path.join(batchDir, 'batch.zpl');
    fs.writeFileSync(batchZplPath, batchZpl, 'utf8');

    batchPdfPath = path.join(batchDir, 'batch-labels.pdf');
    await renderBatchPdf(validItems, batchPdfPath);

    if (config.printerTarget) {
      await printZpl(batchZpl, config.printerTarget);
      printed = true;
      logger.log(`Sent ${validItems.length} label job(s) to printer ${config.printerTarget}`);
    }
  }

  const successStatus = config.dryRun ? 'DryRun' : printed ? 'Printed' : 'Generated';
  for (const item of validItems) {
    statusUpdates.push({
      rowNumber: item.rowNumber,
      status: successStatus,
      updatedAt: nowIso,
    });
    auditEntries.push({
      timestamp: nowIso,
      batchId,
      rowNumber: item.rowNumber,
      serialNumber: item.serial,
      widthIn: item.widthIn,
      heightIn: item.heightIn,
      copies: item.copies,
      dpi: item.dpi,
      status: successStatus,
      zplFile: item.zplFile || '',
      pngFile: item.pngFile || '',
    });
  }

  const activeTab = runtimeOpts.targetTab || config.sheetTab;
  const totalStickers = validItems.reduce((sum, item) => sum + item.copies, 0);
  const batchSummary = {
    timestamp: nowIso,
    batchId,
    sheetTab: activeTab,
    hostname: os.hostname(),
    succeeded: validItems.length,
    failed: failedCount,
    totalStickers,
    status: failedCount > 0 && validItems.length === 0 ? 'error' : 'ok',
    summary:
      validItems.length > 0
        ? `${printed ? 'Printed' : 'Generated'} ${validItems.length} serial(s), ${totalStickers} sticker(s)${failedCount ? ` (${failedCount} failed)` : ''}`
        : `${failedCount} row(s) failed validation`,
  };

  if (!config.dryRun && config.writeStatus && statusUpdates.length > 0) {
    await source.updateStatuses(statusUpdates, cols, batchSummary, activeTab);
  }

  if (!config.dryRun && auditEntries.length > 0) {
    appendAuditEntries(config.outputDir, auditEntries);
  }

  logger.log(
    `Layout: paper ${config.paperWidthIn || 'auto'}x${config.paperHeightIn || 'auto'} in | marginLeft=${config.marginLeftIn ?? 'auto'} in | align=${config.templateAlign} | offsetX=${config.offsetXIn} in | ZPL ${config.zplDpi} DPI`,
  );
  logger.log(
    `Batch ${batchId}: ${validItems.length} ${successStatus.toLowerCase()} (${totalStickers} sticker(s)), ${failedCount} failed, ${rows.length - actionable.length} skipped.`,
  );
  if (validItems.length > 0 && !config.dryRun) {
    logger.log(`Output directory: ${batchDir}`);
    logger.log(`Batch ZPL: ${batchZplPath}`);
    logger.log(`Batch PDF: ${batchPdfPath}`);
  }

  return {
    batchId,
    batchDir: validItems.length > 0 && !config.dryRun ? batchDir : null,
    batchZplPath,
    batchPdfPath,
    processed: actionable.length,
    succeeded: validItems.length,
    failed: failedCount,
    skipped: rows.length - actionable.length,
    totalStickers,
    printed,
  };
}

/**
 * Listen for Sidebar "Process & Print Queue" button clicks (and optional Auto-Print)
 * while publishing live laptop/printer heartbeats to the Google Sheet Sidebar.
 */
export async function runAgent(config, logger = console) {
  const source = createSheetSource(config);
  if (!(source instanceof AppsScriptSheetSource)) {
    throw new Error(
      'Agent mode requires GOOGLE_APPS_SCRIPT_URL in .env so the Google Sheet Sidebar can trigger this laptop.',
    );
  }

  const hostname = os.hostname();
  const printerLabel = config.printerTarget || 'File-Only (No Printer)';
  let running = false;
  let stopped = false;

  const tick = async () => {
    if (running || stopped) return;
    running = true;
    let targetTab = config.sheetTab;
    try {
      const poll = await source.pollAgent({
        hostname,
        printerTarget: printerLabel,
        dpi: config.zplDpi,
      });

      if (!poll.shouldProcess) return;

      targetTab = poll.targetTab || config.sheetTab;
      const reason = poll.triggerRequested ? 'Sidebar button triggered' : 'Auto-Print enabled';
      logger.log(`[agent] ${reason} for "${targetTab}" — checking pending rows...`);
      await source.reportAgentStatus({
        status: 'printing',
        message: `Processing "${targetTab}"...`,
        tab: targetTab,
      });

      const result = await runOnce(config, logger, {
        source,
        targetTab,
        preloadedGrid: poll.values,
      });

      if (result.processed === 0) {
        await source.reportAgentStatus({
          status: 'idle',
          message: `"${targetTab}" queue is clear`,
          clearTrigger: true,
          tab: targetTab,
        });
      }
    } catch (err) {
      logger.error(`[agent] Error: ${err.message}`);
      try {
        await source.reportAgentStatus({
          status: 'error',
          message: err.message,
          clearTrigger: true,
          tab: targetTab,
          lastBatch: {
            timestamp: new Date().toISOString(),
            sheetTab: targetTab,
            hostname: os.hostname(),
            status: 'error',
            summary: `Error: ${err.message}`,
          },
        });
      } catch (reportErr) {
        logger.error(`[agent] Could not report error back to Sheet: ${reportErr.message}`);
      }
    } finally {
      running = false;
    }
  };

  logger.log(`SN Printer Agent online (${hostname})`);
  logger.log(`  Printer: ${printerLabel} (${config.zplDpi} DPI)`);
  logger.log(`  Polling Sidebar every ${config.agentPollSec}s... Press Ctrl+C to stop.`);

  await tick();
  const timer = setInterval(tick, config.agentPollSec * 1000);
  const stopHandler = () => {
    stopped = true;
    clearInterval(timer);
    logger.log('SN Printer Agent stopped.');
    process.exit(0);
  };

  process.on('SIGINT', stopHandler);
  process.on('SIGTERM', stopHandler);
}

/**
 * Poll the sheet on a fixed interval without overlapping concurrent runs.
 */
export async function watchPipeline(config, logger = console) {
  let running = false;
  let stopped = false;

  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      await runOnce(config, logger);
    } catch (err) {
      logger.error(`[watch] Poll error: ${err.message}`);
    } finally {
      running = false;
    }
  };

  logger.log(
    `Watching sheet every ${config.watchIntervalSec}s (ZPL ${config.zplDpi} DPI, PNG ${config.pngDpi} DPI)... Press Ctrl+C to stop.`,
  );
  await tick();

  const timer = setInterval(tick, config.watchIntervalSec * 1000);
  const stopHandler = () => {
    stopped = true;
    clearInterval(timer);
    logger.log('Watch mode stopped.');
    process.exit(0);
  };

  process.on('SIGINT', stopHandler);
  process.on('SIGTERM', stopHandler);
}
