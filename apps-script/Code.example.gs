// Template Google Apps Script Web App + Multi-Tab Sidebar controller for Google Sheets
// 1. Copy into Extensions -> Apps Script -> Code.gs and set API_TOKEN
// 2. Add HTML file named "Sidebar" from apps-script/Sidebar.html
// 3. Deploy -> New deployment -> Web app (Execute as: Me | Who has access: Anyone)

const API_TOKEN = 'CHANGE_ME_TOKEN';

const CONFIG_SHEET_NAME = 'PRINT_SHEETS';
const RESERVED_SHEET_NAMES = ['PRINT_SHEETS', 'CONFIG'];
const PROP_TRIGGER = 'SN_PRINT_TRIGGER';
const PROP_HEARTBEAT = 'SN_AGENT_HEARTBEAT';
const PROP_AGENT_STATE = 'SN_AGENT_STATE';
const PROP_AUTO_PRINT = 'SN_AUTO_PRINT';
const PROP_AUTO_PRINT_TAB = 'SN_AUTO_PRINT_TAB';
const PROP_RECENT = 'SN_RECENT_BATCHES';
const PROP_SCAN_QUEUE = 'SN_SCAN_QUEUE_V1';
const CACHE_KEY_CONFIG = 'SN_PRINT_CFG_V1';
const CACHE_KEY_COLS_PREFIX = 'SN_SHEET_COLS_V1_';
const CACHE_KEY_DRAINER = 'SN_SCAN_DRAINER_V1';
const CACHE_KEY_BLOB_PREFIX = 'SN_SCAN_BLOB_V1_';
const META_CACHE_TTL_SEC = 60;
const DRAINER_LEASE_SEC = 20;
const DRAINER_BUDGET_MS = 22000;

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('SN Printer')
    .addItem('Open Print Studio', 'showSidebar')
    .addSeparator()
    .addItem('Process & Print Active Sheet', 'triggerPrintFromMenu')
    .addItem('Create New Operator Tab...', 'promptDuplicateTab')
    .addToUi();
}

function showSidebar() {
  var html = HtmlService.createHtmlOutputFromFile('Sidebar')
    .setTitle('SN Print Studio')
    .setWidth(320);
  SpreadsheetApp.getUi().showSidebar(html);
}

function triggerPrintFromMenu() {
  var activeName = SpreadsheetApp.getActiveSheet().getName();
  var state = requestPrintNow(activeName);
  var msg =
    state.counts.pendingRows > 0
      ? 'Queued "' + state.selectedTab + '": ' + state.counts.pendingRows + ' serial(s) (' + state.counts.pendingStickers + ' stickers).'
      : 'Queued "' + state.selectedTab + '" (no pending rows found).';
  SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'SN Print Studio', 4);
}

function promptDuplicateTab() {
  var ui = SpreadsheetApp.getUi();
  var activeName = SpreadsheetApp.getActiveSheet().getName();
  var resp = ui.prompt(
    'Create Operator Tab',
    'Enter a name for the new tab (duplicates "' + activeName + '" headers & formatting):',
    ui.ButtonSet.OK_CANCEL,
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var name = String(resp.getResponseText() || '').trim();
  if (!name) return;
  duplicateTabForUser(activeName, name);
  SpreadsheetApp.getActiveSpreadsheet().toast('Created tab "' + name + '" and added it to PRINT_SHEETS.', 'SN Print Studio', 4);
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

function readTriggerQueue() {
  var raw = readJsonProp(PROP_TRIGGER, { queue: [] });
  if (Array.isArray(raw.queue)) {
    return raw.queue.filter(function (x) { return Boolean(x); });
  }
  if (raw && raw.requested) {
    return [raw.tab || 'Sheet1'];
  }
  return [];
}

function writeTriggerQueue(queue) {
  writeJsonProp(PROP_TRIGGER, {
    queue: queue,
    requestedAt: queue.length > 0 ? new Date().toISOString() : '',
  });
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
    swap: ['swap', 'swapsn', 'swapserial'],
    refurb: ['refurb', 'refurbsn', 'refurbserial', 'refurbished'],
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

  var cols = { serial: -1, swap: -1, refurb: -1, width: -1, height: -1, copies: -1, status: -1, updatedAt: -1 };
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

function getConfigMap(ss) {
  var cfgSheet = ss.getSheetByName(CONFIG_SHEET_NAME);
  if (!cfgSheet) return { hasConfigSheet: false, map: {} };

  var values = cfgSheet.getDataRange().getDisplayValues();
  var map = {};
  if (values.length > 1) {
    var nameCol = 0;
    var enabledCol = 1;
    var header = values[0];
    for (var c = 0; c < header.length; c += 1) {
      var norm = normalizeHeaderName(header[c]);
      if (norm === 'sheetname' || norm === 'sheet' || norm === 'tab') nameCol = c;
      if (norm === 'enabled' || norm === 'active') enabledCol = c;
    }

    for (var r = 1; r < values.length; r += 1) {
      var tabName = String(values[r][nameCol] || '').trim();
      if (!tabName) continue;
      var enabledRaw = String(values[r][enabledCol] || '').trim().toLowerCase();
      var enabled =
        enabledRaw !== 'no' &&
        enabledRaw !== 'false' &&
        enabledRaw !== 'disabled' &&
        enabledRaw !== '0';
      map[tabName.toLowerCase()] = { name: tabName, enabled: enabled };
    }
  }

  return { hasConfigSheet: true, map: map };
}

function invalidateSheetMetaCache(sheetName) {
  try {
    var cache = CacheService.getDocumentCache();
    if (!cache) return;
    cache.remove(CACHE_KEY_CONFIG);
    if (sheetName) {
      cache.remove(CACHE_KEY_COLS_PREFIX + sheetName);
    }
  } catch (_) {}
}

function getCachedConfigMap(ss) {
  try {
    var cache = CacheService.getDocumentCache();
    if (cache) {
      var cached = cache.get(CACHE_KEY_CONFIG);
      if (cached) return JSON.parse(cached);
      var fresh = getConfigMap(ss);
      cache.put(CACHE_KEY_CONFIG, JSON.stringify(fresh), META_CACHE_TTL_SEC);
      return fresh;
    }
  } catch (_) {}
  return getConfigMap(ss);
}

function getCachedSheetColumns(sheet) {
  var sheetName = sheet.getName();
  var cacheKey = CACHE_KEY_COLS_PREFIX + sheetName;
  try {
    var cache = CacheService.getDocumentCache();
    if (cache) {
      var cached = cache.get(cacheKey);
      if (cached) return JSON.parse(cached);
    }
  } catch (_) {}

  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) {
    return { serial: -1, swap: -1, refurb: -1, width: -1, height: -1, copies: -1, status: -1, updatedAt: -1 };
  }
  var headerRow = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var cols = detectSheetColumns(headerRow);
  try {
    var cacheWrite = CacheService.getDocumentCache();
    if (cacheWrite) {
      cacheWrite.put(cacheKey, JSON.stringify(cols), META_CACHE_TTL_SEC);
    }
  } catch (_) {}
  return cols;
}

function isConfiguredPrintSheetFast(ss, sheetName) {
  if (!sheetName) return false;
  if (RESERVED_SHEET_NAMES.indexOf(sheetName.toUpperCase()) !== -1) return false;
  var cfg = getCachedConfigMap(ss);
  if (cfg.hasConfigSheet) {
    var entry = cfg.map[sheetName.toLowerCase()];
    return Boolean(entry && entry.enabled);
  }
  return true;
}

function formatScannedSerial(rawVal, suffix) {
  var trimmed = String(rawVal || '').trim();
  if (!trimmed) return '';
  if (/^U80/i.test(trimmed)) {
    return trimmed;
  }
  var re = new RegExp('\\s+' + suffix + '$', 'i');
  var base = trimmed.replace(re, '').trim();
  if (!base) return '';
  return base + '  ' + suffix;
}

function findNextSnRow(sheet, snCol1Based, knownLastRow) {
  var rawLast = typeof knownLastRow === 'number' ? knownLastRow : sheet.getLastRow();
  if (rawLast < 2) return 2;
  var vals = sheet.getRange(2, snCol1Based, rawLast - 1, 1).getDisplayValues();
  for (var i = vals.length - 1; i >= 0; i -= 1) {
    if (String(vals[i][0] || '').trim() !== '') {
      return i + 2 + 1;
    }
  }
  return 2;
}

function readScanQueueState(docProps) {
  var raw = docProps.getProperty(PROP_SCAN_QUEUE);
  if (!raw) return { seq: 0, items: [] };
  try {
    var parsed = JSON.parse(raw);
    return {
      seq: Number(parsed && parsed.seq) || 0,
      items: Array.isArray(parsed && parsed.items) ? parsed.items : [],
    };
  } catch (_) {
    return { seq: 0, items: [] };
  }
}

function writeScanQueueState(docProps, state) {
  docProps.setProperty(PROP_SCAN_QUEUE, JSON.stringify(state));
}

function sortPoppedScanEntries(popped) {
  var sorted = popped.slice().sort(function (a, b) {
    return (a.t - b.t) || (a.q - b.q);
  });

  var groups = {};
  for (var i = 0; i < sorted.length; i += 1) {
    var item = sorted[i];
    if (typeof item.c !== 'number' || typeof item.r !== 'number') continue;
    var gk = item.n + '|' + item.c;
    if (!groups[gk]) groups[gk] = [];
    groups[gk].push(i);
  }

  for (var gkKey in groups) {
    var idxs = groups[gkKey];
    if (idxs.length < 2) continue;
    var sub = [];
    for (var gi = 0; gi < idxs.length; gi += 1) {
      sub.push(sorted[idxs[gi]]);
    }
    sub.sort(function (a, b) {
      return (a.r - b.r) || (a.t - b.t) || (a.q - b.q);
    });
    for (var gj = 0; gj < idxs.length; gj += 1) {
      sorted[idxs[gj]] = sub[gj];
    }
  }

  return sorted;
}

function drainScanQueue(ss, drainerId, budgetDeadlineMs) {
  var docProps = PropertiesService.getDocumentProperties();
  var cache = CacheService.getDocumentCache();
  var lock = LockService.getDocumentLock();
  var deadline = budgetDeadlineMs || (Date.now() + DRAINER_BUDGET_MS);
  var restartDrain = false;
  var isFirstBatch = true;

  try {
    while (Date.now() < deadline) {
      if (isFirstBatch) {
        isFirstBatch = false;
        Utilities.sleep(180);
      }

      var popped = [];
      lock.waitLock(15000);
      try {
        var qState = readScanQueueState(docProps);
        if (qState.items.length > 0) {
          popped = qState.items;
          writeScanQueueState(docProps, { seq: qState.seq, items: [] });
        }
      } finally {
        lock.releaseLock();
      }

      if (popped.length === 0) {
        Utilities.sleep(150);
        var drainedAll = false;
        lock.waitLock(15000);
        try {
          var recheck = readScanQueueState(docProps);
          if (recheck.items.length > 0) {
            popped = recheck.items;
            writeScanQueueState(docProps, { seq: recheck.seq, items: [] });
          } else {
            if (cache && cache.get(CACHE_KEY_DRAINER) === drainerId) {
              cache.remove(CACHE_KEY_DRAINER);
            }
            drainedAll = true;
          }
        } finally {
          lock.releaseLock();
        }
        if (drainedAll) return;
      }

      popped = sortPoppedScanEntries(popped);

      var bySheet = {};
      var sheetOrder = [];
      for (var i = 0; i < popped.length; i += 1) {
        var entry = popped[i];
        var serials = null;
        if (entry.k && cache) {
          var blobJson = cache.get(entry.k);
          if (blobJson) {
            try {
              serials = JSON.parse(blobJson);
            } catch (_) {
              serials = null;
            }
            cache.remove(entry.k);
          }
        } else if (Array.isArray(entry.v)) {
          serials = entry.v;
        }
        if (!serials || serials.length === 0) continue;

        if (!bySheet[entry.n]) {
          bySheet[entry.n] = [];
          sheetOrder.push(entry.n);
        }
        for (var j = 0; j < serials.length; j += 1) {
          bySheet[entry.n].push(serials[j]);
        }
      }

      for (var sIdx = 0; sIdx < sheetOrder.length; sIdx += 1) {
        var targetName = sheetOrder[sIdx];
        var sheetSerials = bySheet[targetName];
        if (!sheetSerials || sheetSerials.length === 0) continue;

        var sheet = ss.getSheetByName(targetName);
        if (!sheet) continue;

        var cols = getCachedSheetColumns(sheet);
        if (cols.serial === -1) continue;

        var lastRow = sheet.getLastRow();
        var snCol1 = cols.serial + 1;
        var targetRow = findNextSnRow(sheet, snCol1, lastRow);
        var values2D = [];
        for (var vi = 0; vi < sheetSerials.length; vi += 1) {
          values2D.push([sheetSerials[vi]]);
        }

        var targetRange = sheet.getRange(targetRow, snCol1, values2D.length, 1);
        targetRange.setNumberFormat('@');
        targetRange.setValues(values2D);

        if (targetRow <= lastRow) {
          var overlapCount = Math.min(values2D.length, lastRow - targetRow + 1);
          if (cols.status >= 0) {
            sheet.getRange(targetRow, cols.status + 1, overlapCount, 1).clearContent();
          }
          if (cols.updatedAt >= 0) {
            sheet.getRange(targetRow, cols.updatedAt + 1, overlapCount, 1).clearContent();
          }
        }
      }

      SpreadsheetApp.flush();
      if (cache) {
        cache.put(CACHE_KEY_DRAINER, drainerId, DRAINER_LEASE_SEC);
      }
    }
  } finally {
    try {
      lock.waitLock(15000);
      try {
        var remaining = readScanQueueState(docProps);
        if (remaining.items.length > 0 && Date.now() < deadline + 3000) {
          if (cache) {
            var currentOwner = cache.get(CACHE_KEY_DRAINER);
            if (!currentOwner || currentOwner === drainerId) {
              cache.put(CACHE_KEY_DRAINER, drainerId, DRAINER_LEASE_SEC);
              restartDrain = true;
            }
          }
        } else if (cache && cache.get(CACHE_KEY_DRAINER) === drainerId) {
          cache.remove(CACHE_KEY_DRAINER);
        }
      } finally {
        lock.releaseLock();
      }
    } catch (_) {}
  }

  if (restartDrain && Date.now() < deadline + 3000) {
    drainScanQueue(ss, drainerId, deadline);
  }
}

function enqueueAndDrainScans(ss, eventTimeMs, sheetName, formattedItems, sourceMeta) {
  var docProps = PropertiesService.getDocumentProperties();
  var cache = CacheService.getDocumentCache();
  var drainerId = Utilities.getUuid();
  var lock = LockService.getDocumentLock();
  var shouldDrain = false;

  lock.waitLock(15000);
  try {
    var qState = readScanQueueState(docProps);
    var nextSeq = qState.seq + 1;
    var entry;
    if (formattedItems.length > 40 && cache) {
      var blobKey = CACHE_KEY_BLOB_PREFIX + nextSeq + '_' + eventTimeMs + '_' + Math.floor(Math.random() * 100000);
      cache.put(blobKey, JSON.stringify(formattedItems), 300);
      entry = { t: eventTimeMs, q: nextSeq, n: sheetName, k: blobKey };
    } else {
      entry = { t: eventTimeMs, q: nextSeq, n: sheetName, v: formattedItems };
    }
    if (sourceMeta && typeof sourceMeta.col === 'number' && typeof sourceMeta.row === 'number') {
      entry.c = sourceMeta.col;
      entry.r = sourceMeta.row;
    }
    qState.seq = nextSeq;
    qState.items.push(entry);
    writeScanQueueState(docProps, qState);

    if (!cache || !cache.get(CACHE_KEY_DRAINER)) {
      if (cache) {
        cache.put(CACHE_KEY_DRAINER, drainerId, DRAINER_LEASE_SEC);
      }
      shouldDrain = true;
    }
  } finally {
    lock.releaseLock();
  }

  if (shouldDrain) {
    drainScanQueue(ss, drainerId);
  }
}

function appendRapidScans(tabName, entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: true, appended: 0, state: getSidebarState(tabName) };
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var targetName = String(tabName || '').trim();
  if (!targetName || !isConfiguredPrintSheetFast(ss, targetName)) {
    throw new Error('Sheet "' + (targetName || '(none)') + '" is not enabled in PRINT_SHEETS.');
  }

  var sheet = ss.getSheetByName(targetName);
  if (!sheet) {
    throw new Error('Sheet tab "' + targetName + '" was not found.');
  }

  var cols = getCachedSheetColumns(sheet);
  if (cols.serial === -1) {
    throw new Error('Column SN was not found on "' + targetName + '".');
  }

  var snRows = [];
  var swapRows = [];
  var refurbRows = [];
  for (var i = 0; i < entries.length; i += 1) {
    var item = entries[i];
    if (!item) continue;
    var raw = String(item.raw || '').trim();
    if (!raw) continue;
    var mode = String(item.mode || 'SWAP').toUpperCase() === 'REFURB' ? 'REFURB' : 'SWAP';
    var snVal = formatScannedSerial(raw, mode === 'REFURB' ? 'R' : 'S');
    if (!snVal) continue;
    snRows.push([snVal]);
    if (mode === 'REFURB') {
      refurbRows.push([raw]);
    } else {
      swapRows.push([raw]);
    }
  }

  if (snRows.length === 0) {
    return { ok: true, appended: 0, state: getSidebarState(targetName) };
  }

  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var lastRow = sheet.getLastRow();
    var snCol1 = cols.serial + 1;
    var targetSnRow = findNextSnRow(sheet, snCol1, lastRow);
    var snRange = sheet.getRange(targetSnRow, snCol1, snRows.length, 1);
    snRange.setNumberFormat('@');
    snRange.setValues(snRows);

    if (targetSnRow <= lastRow) {
      var overlapCount = Math.min(snRows.length, lastRow - targetSnRow + 1);
      if (cols.status >= 0) {
        sheet.getRange(targetSnRow, cols.status + 1, overlapCount, 1).clearContent();
      }
      if (cols.updatedAt >= 0) {
        sheet.getRange(targetSnRow, cols.updatedAt + 1, overlapCount, 1).clearContent();
      }
    }

    if (cols.swap >= 0 && swapRows.length > 0) {
      var swapCol1 = cols.swap + 1;
      var targetSwapRow = findNextSnRow(sheet, swapCol1, lastRow);
      var swapRange = sheet.getRange(targetSwapRow, swapCol1, swapRows.length, 1);
      swapRange.setNumberFormat('@');
      swapRange.setValues(swapRows);
    }

    if (cols.refurb >= 0 && refurbRows.length > 0) {
      var refurbCol1 = cols.refurb + 1;
      var targetRefurbRow = findNextSnRow(sheet, refurbCol1, lastRow);
      var refurbRange = sheet.getRange(targetRefurbRow, refurbCol1, refurbRows.length, 1);
      refurbRange.setNumberFormat('@');
      refurbRange.setValues(refurbRows);
    }

    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  return { ok: true, appended: snRows.length, state: getSidebarState(targetName) };
}

function onEdit(e) {
  var eventTimeMs = Date.now();
  if (!e || !e.range) return;

  var range = e.range;
  var sheet = range.getSheet();
  var sheetName = sheet.getName();
  var upperName = sheetName.toUpperCase();
  if (upperName === CONFIG_SHEET_NAME) {
    invalidateSheetMetaCache();
    return;
  }
  if (RESERVED_SHEET_NAMES.indexOf(upperName) !== -1) return;

  var startRow = range.getRow();
  var numRows = range.getNumRows();
  if (startRow === 1) {
    invalidateSheetMetaCache(sheetName);
  }
  if (startRow + numRows - 1 < 2) return;

  var ss = e.source || SpreadsheetApp.getActiveSpreadsheet();
  if (!isConfiguredPrintSheetFast(ss, sheetName)) return;

  var cols = getCachedSheetColumns(sheet);
  if (cols.serial === -1 || (cols.swap === -1 && cols.refurb === -1)) return;

  var swapCol1 = cols.swap >= 0 ? cols.swap + 1 : -1;
  var refurbCol1 = cols.refurb >= 0 ? cols.refurb + 1 : -1;
  var startCol = range.getColumn();
  var numCols = range.getNumColumns();
  var endCol = startCol + numCols - 1;

  var touchesSwap = swapCol1 >= startCol && swapCol1 <= endCol;
  var touchesRefurb = refurbCol1 >= startCol && refurbCol1 <= endCol;
  if (!touchesSwap && !touchesRefurb) return;

  var formattedItems = [];
  if (numRows === 1 && numCols === 1) {
    if (e.value === undefined && e.oldValue !== undefined) return;
    var singleText = '';
    if (e.value !== undefined) {
      var rawSingle = String(e.value);
      singleText = /e\+/i.test(rawSingle) ? String(range.getDisplayValue() || '') : rawSingle;
    } else {
      singleText = String(range.getDisplayValue() || '');
    }
    var trimmedNew = singleText.trim();
    var trimmedOld = e.oldValue === undefined || e.oldValue === null ? '' : String(e.oldValue).trim();
    if (!trimmedNew || trimmedNew === trimmedOld) return;

    var singleSuffix = startCol === swapCol1 ? 'S' : 'R';
    var singleLines = trimmedNew.split(/\r?\n/);
    for (var si = 0; si < singleLines.length; si += 1) {
      var singleFormatted = formatScannedSerial(singleLines[si], singleSuffix);
      if (singleFormatted) formattedItems.push(singleFormatted);
    }
  } else {
    var displayValues = range.getDisplayValues();
    for (var r = 0; r < numRows; r += 1) {
      var sheetRow = startRow + r;
      if (sheetRow < 2) continue;

      for (var c = 0; c < numCols; c += 1) {
        var sheetCol = startCol + c;
        var suffix = '';
        if (sheetCol === swapCol1) {
          suffix = 'S';
        } else if (sheetCol === refurbCol1) {
          suffix = 'R';
        } else {
          continue;
        }

        var cellText = String(displayValues[r][c] || '').trim();
        if (!cellText) continue;

        var lines = cellText.split(/\r?\n/);
        for (var li = 0; li < lines.length; li += 1) {
          var formatted = formatScannedSerial(lines[li], suffix);
          if (formatted) formattedItems.push(formatted);
        }
      }
    }
  }

  if (formattedItems.length === 0) return;

  enqueueAndDrainScans(
    ss,
    eventTimeMs,
    sheetName,
    formattedItems,
    numRows === 1 && numCols === 1 ? { col: startCol, row: startRow } : null,
  );
}

function analyzeSheet(sheet) {
  var values = sheet.getDataRange().getDisplayValues();
  if (values.length === 0) return { valid: false };

  var cols = detectSheetColumns(values[0]);
  if (cols.serial === -1 || cols.width === -1 || cols.height === -1) {
    return { valid: false };
  }

  var pendingItems = [];
  var pendingStickers = 0;
  var handledRows = 0;
  var errorRows = 0;

  for (var r = 1; r < values.length; r += 1) {
    var row = values[r];
    var sn = String(row[cols.serial] || '').trim();
    var w = String(row[cols.width] || '').trim();
    var h = String(row[cols.height] || '').trim();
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

  return {
    valid: true,
    pendingItems: pendingItems,
    pendingStickers: pendingStickers,
    handledRows: handledRows,
    errorRows: errorRows,
  };
}

function getConfigurableSheets(ss) {
  var cfg = getConfigMap(ss);
  var allSheets = ss.getSheets();
  var printable = [];

  for (var i = 0; i < allSheets.length; i += 1) {
    var sheet = allSheets[i];
    var name = sheet.getName();
    if (RESERVED_SHEET_NAMES.indexOf(name.toUpperCase()) !== -1) continue;

    var cfgEntry = cfg.map[name.toLowerCase()];
    if (cfgEntry && !cfgEntry.enabled) continue;

    var stats = analyzeSheet(sheet);
    if (!stats.valid) continue;

    printable.push({
      name: name,
      pendingRows: stats.pendingItems.length,
      pendingStickers: stats.pendingStickers,
      handledRows: stats.handledRows,
      errorRows: stats.errorRows,
      inConfig: Boolean(cfgEntry),
      pendingItems: stats.pendingItems,
    });
  }

  return printable;
}

function resolveTabChoice(printableSheets, preferredName, activeName) {
  var names = printableSheets.map(function (s) { return s.name; });
  if (preferredName && names.indexOf(preferredName) !== -1) return preferredName;
  if (activeName && names.indexOf(activeName) !== -1) return activeName;
  return names.length > 0 ? names[0] : '';
}

function getTargetSheet(tabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (tabName) {
    var named = ss.getSheetByName(tabName);
    if (named) return named;
  }
  return ss.getSheets()[0];
}

function getSidebarState(selectedTabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var printable = getConfigurableSheets(ss);
  var activeName = ss.getActiveSheet().getName();
  var selectedTab = resolveTabChoice(printable, selectedTabName, activeName);

  var selectedInfo = null;
  var summaries = [];
  for (var i = 0; i < printable.length; i += 1) {
    var s = printable[i];
    if (s.name === selectedTab) selectedInfo = s;
    summaries.push({
      name: s.name,
      pendingRows: s.pendingRows,
      pendingStickers: s.pendingStickers,
      handledRows: s.handledRows,
      errorRows: s.errorRows,
      inConfig: s.inConfig,
    });
  }

  var heartbeat = readJsonProp(PROP_HEARTBEAT, {});
  var agentState = readJsonProp(PROP_AGENT_STATE, { status: 'idle', message: '' });
  var queue = readTriggerQueue();
  var autoPrint = PropertiesService.getScriptProperties().getProperty(PROP_AUTO_PRINT) === 'true';
  var autoPrintTab = PropertiesService.getScriptProperties().getProperty(PROP_AUTO_PRINT_TAB) || '';
  var recentBatches = readJsonProp(PROP_RECENT, []);

  var online = false;
  if (heartbeat.lastSeenIso) {
    var ageMs = Date.now() - new Date(heartbeat.lastSeenIso).getTime();
    online = ageMs >= -5000 && ageMs <= 25000;
  }

  return {
    ok: true,
    selectedTab: selectedTab,
    sheets: summaries,
    queuedTabs: queue,
    triggerRequested: queue.length > 0,
    autoPrint: autoPrint,
    autoPrintTab: autoPrintTab,
    agent: {
      online: online,
      status: agentState.status || 'idle',
      message: agentState.message || '',
      hostname: heartbeat.hostname || '',
      printerTarget: heartbeat.printerTarget || '',
      dpi: heartbeat.dpi || '',
      lastSeenIso: heartbeat.lastSeenIso || '',
    },
    counts: selectedInfo
      ? {
          pendingRows: selectedInfo.pendingRows,
          pendingStickers: selectedInfo.pendingStickers,
          handledRows: selectedInfo.handledRows,
          errorRows: selectedInfo.errorRows,
        }
      : { pendingRows: 0, pendingStickers: 0, handledRows: 0, errorRows: 0 },
    pendingItems: selectedInfo ? selectedInfo.pendingItems : [],
    recentBatches: recentBatches,
  };
}

function requestPrintNow(tabName) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var chosen = '';
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var printable = getConfigurableSheets(ss);
    chosen = resolveTabChoice(printable, tabName, ss.getActiveSheet().getName());
    if (!chosen) {
      throw new Error('No printable sheet tab found. Ensure headers include SN, WIDTH, and HEIGHT.');
    }

    var queue = readTriggerQueue();
    if (queue.indexOf(chosen) === -1) {
      queue.push(chosen);
    }
    writeTriggerQueue(queue);
    writeJsonProp(PROP_AGENT_STATE, {
      status: 'queued',
      message: 'Queued "' + chosen + '" for printing',
    });
  } finally {
    lock.releaseLock();
  }
  return getSidebarState(chosen);
}

function cancelPendingTrigger(tabName) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var queue = readTriggerQueue();
    if (tabName) {
      queue = queue.filter(function (item) { return item !== tabName; });
    } else {
      queue = [];
    }
    writeTriggerQueue(queue);
    writeJsonProp(PROP_AGENT_STATE, {
      status: queue.length > 0 ? 'queued' : 'idle',
      message: queue.length > 0 ? 'Queued: ' + queue.join(', ') : 'Trigger cancelled',
    });
  } finally {
    lock.releaseLock();
  }
  return getSidebarState(tabName);
}

function setAutoPrintMode(enabled, tabName) {
  var props = PropertiesService.getScriptProperties();
  props.setProperty(PROP_AUTO_PRINT, enabled ? 'true' : 'false');
  if (tabName) {
    props.setProperty(PROP_AUTO_PRINT_TAB, tabName);
  }
  return getSidebarState(tabName);
}

function duplicateTabForUser(sourceTabName, newTabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cleanName = String(newTabName || '').trim();
  if (!cleanName) {
    throw new Error('Please enter a name for the new tab.');
  }
  if (RESERVED_SHEET_NAMES.indexOf(cleanName.toUpperCase()) !== -1) {
    throw new Error('"' + cleanName + '" is a reserved configuration tab name.');
  }
  if (ss.getSheetByName(cleanName)) {
    throw new Error('A sheet named "' + cleanName + '" already exists.');
  }

  var printable = getConfigurableSheets(ss);
  var baseName = resolveTabChoice(printable, sourceTabName, ss.getActiveSheet().getName());
  var sourceSheet = getTargetSheet(baseName);
  var copy = sourceSheet.copyTo(ss).setName(cleanName);

  if (copy.getLastRow() > 1 && copy.getLastColumn() > 0) {
    var copyLastCol = copy.getLastColumn();
    var row2Formulas = copy.getRange(2, 1, 1, copyLastCol).getFormulas()[0];
    copy.getRange(2, 1, copy.getLastRow() - 1, copyLastCol).clearContent();
    for (var fc = 0; fc < row2Formulas.length; fc += 1) {
      if (row2Formulas[fc]) {
        copy.getRange(2, fc + 1).setFormula(row2Formulas[fc]);
      }
    }
  }

  var cfgSheet = ss.getSheetByName(CONFIG_SHEET_NAME);
  if (!cfgSheet) {
    cfgSheet = ss.insertSheet(CONFIG_SHEET_NAME);
    cfgSheet.getRange(1, 1, 1, 3).setValues([['SHEET_NAME', 'ENABLED', 'NOTES']]);
  }
  cfgSheet.appendRow([cleanName, 'YES', 'Duplicated from ' + sourceSheet.getName()]);
  invalidateSheetMetaCache(cleanName);

  ss.setActiveSheet(copy);
  return getSidebarState(cleanName);
}

function reprintSelectedRows(tabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var activeSheet = ss.getActiveSheet();
  var targetName = tabName || activeSheet.getName();

  if (activeSheet.getName() !== targetName) {
    var targetSheet = ss.getSheetByName(targetName);
    if (targetSheet) ss.setActiveSheet(targetSheet);
    return {
      requeued: 0,
      switchedSheet: true,
      state: getSidebarState(targetName),
    };
  }

  var rangeList = activeSheet.getActiveRangeList();
  if (!rangeList) {
    return { requeued: 0, state: getSidebarState(targetName) };
  }

  var headerRow = activeSheet.getRange(1, 1, 1, activeSheet.getLastColumn()).getDisplayValues()[0];
  var cols = detectSheetColumns(headerRow);
  if (cols.status === -1) {
    return { requeued: 0, state: getSidebarState(targetName) };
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
    var snVal = cols.serial >= 0 ? String(activeSheet.getRange(rowNum, cols.serial + 1).getValue() || '').trim() : '';
    if (!snVal) continue;
    activeSheet.getRange(rowNum, cols.status + 1).setValue('');
    count += 1;
  }

  if (count > 0) {
    requestPrintNow(targetName);
  }

  return { requeued: count, state: getSidebarState(targetName) };
}

function clearErrorRows(tabName) {
  var sheet = getTargetSheet(tabName);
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

  return { cleared: cleared, state: getSidebarState(sheet.getName()) };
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
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'poll') {
      var nowIso = new Date().toISOString();
      writeJsonProp(PROP_HEARTBEAT, {
        hostname: params.hostname || '',
        printerTarget: params.printer || '',
        dpi: params.dpi || '',
        lastSeenIso: nowIso,
      });

      var queue = readTriggerQueue();
      var autoPrint = PropertiesService.getScriptProperties().getProperty(PROP_AUTO_PRINT) === 'true';
      var autoPrintTab = PropertiesService.getScriptProperties().getProperty(PROP_AUTO_PRINT_TAB) || '';
      var triggerRequested = queue.length > 0;
      var targetTab = '';

      if (triggerRequested) {
        targetTab = queue[0];
      } else if (autoPrint) {
        var printable = getConfigurableSheets(ss);
        for (var i = 0; i < printable.length; i += 1) {
          if (printable[i].name === autoPrintTab && printable[i].pendingRows > 0) {
            targetTab = printable[i].name;
            break;
          }
        }
        if (!targetTab) {
          for (var j = 0; j < printable.length; j += 1) {
            if (printable[j].pendingRows > 0) {
              targetTab = printable[j].name;
              break;
            }
          }
        }
      }

      var shouldProcess = Boolean(targetTab);
      var targetSheet = shouldProcess ? ss.getSheetByName(targetTab) : null;

      return jsonResponse({
        ok: true,
        shouldProcess: Boolean(targetSheet),
        targetTab: targetTab,
        triggerRequested: triggerRequested,
        autoPrint: autoPrint,
        values: targetSheet ? targetSheet.getDataRange().getDisplayValues() : null,
      });
    }

    var sheet = getTargetSheet(params.tab || 'Sheet1');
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
    var targetTab = body.tab || 'Sheet1';

    if (action === 'agent-status') {
      var queue = readTriggerQueue();
      if (body.clearTrigger) {
        queue = body.tab
          ? queue.filter(function (item) { return item !== body.tab; })
          : [];
        writeTriggerQueue(queue);
      }
      writeJsonProp(PROP_AGENT_STATE, {
        status: body.status === 'idle' && queue.length > 0 ? 'queued' : (body.status || 'idle'),
        message: body.message || '',
        updatedAt: new Date().toISOString(),
      });
      if (body.lastBatch) {
        appendRecentBatch(body.lastBatch);
      }
      return jsonResponse({ ok: true });
    }

    var sheet = getTargetSheet(targetTab);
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
      var remaining = readTriggerQueue().filter(function (item) { return item !== targetTab; });
      writeTriggerQueue(remaining);
      writeJsonProp(PROP_AGENT_STATE, {
        status: remaining.length > 0 ? 'queued' : 'idle',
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
