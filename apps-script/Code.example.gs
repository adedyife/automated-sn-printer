// Template Google Apps Script Web App + Sidebar controller for Google Sheets
// 1. Copy into Extensions -> Apps Script -> Code.gs and set API_TOKEN
// 2. Add HTML file named "Sidebar" from apps-script/Sidebar.html
// 3. Deploy -> New deployment -> Web app (Execute as: Me | Who has access: Anyone)

const API_TOKEN = 'CHANGE_ME_TOKEN';

const PROP_TRIGGER = 'SN_PRINT_TRIGGER';
const PROP_HEARTBEAT = 'SN_AGENT_HEARTBEAT';
const PROP_AGENT_STATE = 'SN_AGENT_STATE';
const PROP_AUTO_PRINT = 'SN_AUTO_PRINT';
const PROP_RECENT = 'SN_RECENT_BATCHES';

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('SN Printer')
    .addItem('Open Print Studio', 'showSidebar')
    .addSeparator()
    .addItem('Process & Print Queue', 'triggerPrintFromMenu')
    .addToUi();
}

function showSidebar() {
  var html = HtmlService.createHtmlOutputFromFile('Sidebar')
    .setTitle('SN Print Studio')
    .setWidth(320);
  SpreadsheetApp.getUi().showSidebar(html);
}

function triggerPrintFromMenu() {
  var state = requestPrintNow();
  var msg =
    state.counts.pendingRows > 0
      ? 'Queued ' + state.counts.pendingRows + ' serial(s) (' + state.counts.pendingStickers + ' stickers) for Zebra ZT411.'
      : 'No pending rows found in Sheet1.';
  SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'SN Print Studio', 4);
}

function readJsonProp(key, fallback) {
  var raw = PropertiesService.getScriptProperties().getProperty(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function writeJsonProp(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(value));
}

function normalizeHeaderName(cell) {
  return String(cell || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function detectSheetColumns(headerRow) {
  var aliases = {
    serial: ['serial', 'serialnumber', 'serialno', 'sn', 'barcode', 'terminalserial'],
    width: ['width', 'wiidth', 'widthin', 'widthinches', 'labelwidth'],
    height: ['height', 'heightin', 'heightinches', 'labelheight'],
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
    status: ['status', 'printstatus', 'pipelinestatus', 'handled', 'done', 'printed', 'processed'],
    updatedAt: ['updatedat', 'processedat', 'printedat', 'timestamp'],
  };

  var cols = { serial: -1, width: -1, height: -1, copies: -1, status: -1, updatedAt: -1 };
  for (var c = 0; c < headerRow.length; c += 1) {
    var norm = normalizeHeaderName(headerRow[c]);
    if (!norm) continue;
    for (var key in aliases) {
      if (cols[key] === -1 && aliases[key].indexOf(norm) !== -1) {
        cols[key] = c;
      }
    }
  }
  return cols;
}

function isRowActionable(statusText) {
  var s = String(statusText || '').trim().toLowerCase();
  return s === '' || s === 'pending' || s === 'queued' || s === 'new' || s === 'no' || s === 'false';
}

function getTargetSheet(tabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (tabName) {
    var named = ss.getSheetByName(tabName);
    if (named) return named;
  }
  return ss.getSheets()[0];
}

function getSidebarState() {
  var sheet = getTargetSheet('Sheet1');
  var values = sheet.getDataRange().getDisplayValues();

  var pendingItems = [];
  var pendingStickers = 0;
  var handledRows = 0;
  var errorRows = 0;

  if (values.length > 1) {
    var cols = detectSheetColumns(values[0]);
    for (var r = 1; r < values.length; r += 1) {
      var row = values[r];
      var sn = cols.serial >= 0 ? String(row[cols.serial] || '').trim() : '';
      var w = cols.width >= 0 ? String(row[cols.width] || '').trim() : '';
      var h = cols.height >= 0 ? String(row[cols.height] || '').trim() : '';
      if (!sn && !w && !h) continue;

      var statusVal = cols.status >= 0 ? String(row[cols.status] || '').trim() : '';
      var rawQty = cols.copies >= 0 ? String(row[cols.copies] || '').trim() : '';
      var parsedQty = parseInt(rawQty, 10);
      var copies = !isNaN(parsedQty) && parsedQty >= 1 ? parsedQty : 1;

      if (isRowActionable(statusVal)) {
        pendingStickers += copies;
        pendingItems.push({
          rowNumber: r + 1,
          sn: sn || '(missing SN)',
          width: w || '?',
          height: h || '?',
          copies: copies,
        });
      } else if (statusVal.toLowerCase().indexOf('error') === 0) {
        errorRows += 1;
      } else {
        handledRows += 1;
      }
    }
  }

  var heartbeat = readJsonProp(PROP_HEARTBEAT, {});
  var agentState = readJsonProp(PROP_AGENT_STATE, { status: 'idle', message: '' });
  var trigger = readJsonProp(PROP_TRIGGER, { requested: false });
  var autoPrint = PropertiesService.getScriptProperties().getProperty(PROP_AUTO_PRINT) === 'true';
  var recentBatches = readJsonProp(PROP_RECENT, []);

  var online = false;
  if (heartbeat.lastSeenIso) {
    var ageMs = Date.now() - new Date(heartbeat.lastSeenIso).getTime();
    online = ageMs >= -5000 && ageMs <= 25000;
  }

  return {
    ok: true,
    triggerRequested: Boolean(trigger.requested),
    autoPrint: autoPrint,
    agent: {
      online: online,
      status: agentState.status || 'idle',
      message: agentState.message || '',
      hostname: heartbeat.hostname || '',
      printerTarget: heartbeat.printerTarget || '',
      dpi: heartbeat.dpi || '',
      lastSeenIso: heartbeat.lastSeenIso || '',
    },
    counts: {
      pendingRows: pendingItems.length,
      pendingStickers: pendingStickers,
      handledRows: handledRows,
      errorRows: errorRows,
    },
    pendingItems: pendingItems,
    recentBatches: recentBatches,
  };
}

function requestPrintNow() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    writeJsonProp(PROP_TRIGGER, { requested: true, requestedAt: new Date().toISOString() });
    writeJsonProp(PROP_AGENT_STATE, { status: 'queued', message: 'Print requested from Sheet' });
  } finally {
    lock.releaseLock();
  }
  return getSidebarState();
}

function cancelPendingTrigger() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    writeJsonProp(PROP_TRIGGER, { requested: false });
    writeJsonProp(PROP_AGENT_STATE, { status: 'idle', message: 'Trigger cancelled' });
  } finally {
    lock.releaseLock();
  }
  return getSidebarState();
}

function setAutoPrintMode(enabled) {
  PropertiesService.getScriptProperties().setProperty(PROP_AUTO_PRINT, enabled ? 'true' : 'false');
  return getSidebarState();
}

function reprintSelectedRows() {
  var sheet = getTargetSheet('Sheet1');
  var rangeList = sheet.getActiveRangeList();
  if (!rangeList) {
    return { requeued: 0, state: getSidebarState() };
  }

  var headerRow = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var cols = detectSheetColumns(headerRow);
  if (cols.status === -1) {
    return { requeued: 0, state: getSidebarState() };
  }

  var rowsToClear = {};
  var ranges = rangeList.getRanges();
  for (var i = 0; i < ranges.length; i += 1) {
    var startRow = ranges[i].getRow();
    var numRows = ranges[i].getNumRows();
    for (var r = startRow; r < startRow + numRows; r += 1) {
      if (r >= 2) rowsToClear[r] = true;
    }
  }

  var count = 0;
  for (var rowKey in rowsToClear) {
    var rowNum = Number(rowKey);
    var snVal = cols.serial >= 0 ? String(sheet.getRange(rowNum, cols.serial + 1).getValue() || '').trim() : '';
    if (!snVal) continue;
    sheet.getRange(rowNum, cols.status + 1).setValue('');
    count += 1;
  }

  if (count > 0) {
    requestPrintNow();
  }

  return { requeued: count, state: getSidebarState() };
}

function clearErrorRows() {
  var sheet = getTargetSheet('Sheet1');
  var values = sheet.getDataRange().getDisplayValues();
  var cleared = 0;

  if (values.length > 1) {
    var cols = detectSheetColumns(values[0]);
    if (cols.status >= 0) {
      for (var r = 1; r < values.length; r += 1) {
        var statusVal = String(values[r][cols.status] || '').trim();
        if (statusVal.toLowerCase().indexOf('error') === 0) {
          sheet.getRange(r + 1, cols.status + 1).setValue('');
          cleared += 1;
        }
      }
    }
  }

  return { cleared: cleared, state: getSidebarState() };
}

function appendRecentBatch(entry) {
  var list = readJsonProp(PROP_RECENT, []);
  list.unshift(entry);
  if (list.length > 5) list = list.slice(0, 5);
  writeJsonProp(PROP_RECENT, list);
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    if (params.token !== API_TOKEN) {
      return jsonResponse({ ok: false, error: 'Unauthorized' });
    }

    var action = params.action || 'read';
    var sheet = getTargetSheet(params.tab || 'Sheet1');

    if (action === 'poll') {
      var nowIso = new Date().toISOString();
      writeJsonProp(PROP_HEARTBEAT, {
        hostname: params.hostname || '',
        printerTarget: params.printer || '',
        dpi: params.dpi || '',
        lastSeenIso: nowIso,
      });

      var trigger = readJsonProp(PROP_TRIGGER, { requested: false });
      var autoPrint = PropertiesService.getScriptProperties().getProperty(PROP_AUTO_PRINT) === 'true';
      var triggerRequested = Boolean(trigger.requested);
      var shouldProcess = triggerRequested || autoPrint;

      return jsonResponse({
        ok: true,
        shouldProcess: shouldProcess,
        triggerRequested: triggerRequested,
        autoPrint: autoPrint,
        values: shouldProcess ? sheet.getDataRange().getDisplayValues() : null,
      });
    }

    var values = sheet.getDataRange().getDisplayValues();
    return jsonResponse({ ok: true, values: values });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    var bodyText = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var body = JSON.parse(bodyText);
    if (body.token !== API_TOKEN) {
      return jsonResponse({ ok: false, error: 'Unauthorized' });
    }

    var action = body.action || 'update';
    if (action === 'agent-status') {
      if (body.clearTrigger) {
        writeJsonProp(PROP_TRIGGER, { requested: false });
      }
      writeJsonProp(PROP_AGENT_STATE, {
        status: body.status || 'idle',
        message: body.message || '',
        updatedAt: new Date().toISOString(),
      });
      if (body.lastBatch) {
        appendRecentBatch(body.lastBatch);
      }
      return jsonResponse({ ok: true });
    }

    var sheet = getTargetSheet(body.tab || 'Sheet1');
    var updates = Array.isArray(body.updates) ? body.updates : [];
    var statusCol = typeof body.statusCol === 'number' ? body.statusCol : -1;
    var updatedAtCol = typeof body.updatedAtCol === 'number' ? body.updatedAtCol : -1;

    if (statusCol === -1) {
      var lastCol = Math.max(sheet.getLastColumn(), Number(body.headerCount || 0));
      statusCol = lastCol;
      sheet.getRange(1, statusCol + 1).setValue('Status');
    }

    for (var i = 0; i < updates.length; i += 1) {
      var item = updates[i];
      var rowNum = Number(item.rowNumber);
      if (!rowNum || rowNum < 2) continue;
      sheet.getRange(rowNum, statusCol + 1).setValue(String(item.status || ''));
      if (updatedAtCol >= 0 && item.updatedAt) {
        sheet.getRange(rowNum, updatedAtCol + 1).setValue(String(item.updatedAt));
      }
    }

    if (body.batchSummary) {
      writeJsonProp(PROP_TRIGGER, { requested: false });
      writeJsonProp(PROP_AGENT_STATE, {
        status: 'idle',
        message: body.batchSummary.summary || 'Ready',
        updatedAt: new Date().toISOString(),
      });
      appendRecentBatch(body.batchSummary);
    }

    return jsonResponse({ ok: true, updated: updates.length });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try {
      lock.releaseLock();
    } catch (_) {}
  }
}
