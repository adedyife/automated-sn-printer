import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const CODE_PATH = path.resolve('apps-script/Code.example.gs');
const CODE_SOURCE = fs.readFileSync(CODE_PATH, 'utf8');

function createMockEnv({ nowStart = 1000, onFlushHook = null } = {}) {
  let fakeNow = nowStart;
  let uuidCounter = 0;

  const docPropsStore = new Map();
  const scriptPropsStore = new Map();
  const docCacheStore = new Map();
  const stats = {
    setValuesCalls: 0,
    clearContentCalls: 0,
    flushCalls: 0,
    flushInsideLockCalls: 0,
    headerReads: 0,
    drainerReentryCount: 0,
  };

  function makeSheet(name, initialRows = []) {
    const grid = initialRows.map((r) => r.slice());
    const formats = [];

    function ensureCell(rIdx, cIdx) {
      while (grid.length <= rIdx) grid.push([]);
      while (grid[rIdx].length <= cIdx) grid[rIdx].push('');
    }

    function getLastRow() {
      for (let r = grid.length - 1; r >= 0; r -= 1) {
        if ((grid[r] || []).some((cell) => String(cell ?? '') !== '')) {
          return r + 1;
        }
      }
      return 0;
    }

    function getLastColumn() {
      let maxC = 0;
      for (const row of grid) {
        for (let c = (row?.length || 0) - 1; c >= 0; c -= 1) {
          if (String(row[c] ?? '') !== '') {
            if (c + 1 > maxC) maxC = c + 1;
            break;
          }
        }
      }
      return maxC;
    }

    function getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getRow: () => row,
        getColumn: () => col,
        getNumRows: () => numRows,
        getNumColumns: () => numCols,
        getSheet: () => sheetObj,
        getDisplayValue: () => {
          const val = grid[row - 1]?.[col - 1] ?? '';
          return String(val);
        },
        getDisplayValues: () => {
          if (row === 1 && numRows === 1 && numCols > 1) {
            stats.headerReads += 1;
          }
          const out = [];
          for (let r = 0; r < numRows; r += 1) {
            const line = [];
            for (let c = 0; c < numCols; c += 1) {
              line.push(String(grid[row - 1 + r]?.[col - 1 + c] ?? ''));
            }
            out.push(line);
          }
          return out;
        },
        getValue: () => grid[row - 1]?.[col - 1] ?? '',
        setNumberFormat: (fmt) => {
          for (let r = 0; r < numRows; r += 1) {
            for (let c = 0; c < numCols; c += 1) {
              while (formats.length <= row - 1 + r) formats.push([]);
              formats[row - 1 + r][col - 1 + c] = fmt;
            }
          }
        },
        setValue: (v) => {
          ensureCell(row - 1, col - 1);
          grid[row - 1][col - 1] = v;
        },
        setValues: (vals) => {
          stats.setValuesCalls += 1;
          for (let r = 0; r < vals.length; r += 1) {
            for (let c = 0; c < vals[r].length; c += 1) {
              ensureCell(row - 1 + r, col - 1 + c);
              grid[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          }
        },
        clearContent: () => {
          stats.clearContentCalls += 1;
          for (let r = 0; r < numRows; r += 1) {
            for (let c = 0; c < numCols; c += 1) {
              if (grid[row - 1 + r] && col - 1 + c < grid[row - 1 + r].length) {
                grid[row - 1 + r][col - 1 + c] = '';
              }
            }
          }
        },
        getFormulas: () => {
          const out = [];
          for (let r = 0; r < numRows; r += 1) {
            const line = [];
            for (let c = 0; c < numCols; c += 1) {
              const v = String(grid[row - 1 + r]?.[col - 1 + c] ?? '');
              line.push(v.startsWith('=') ? v : '');
            }
            out.push(line);
          }
          return out;
        },
        setFormula: (f) => {
          ensureCell(row - 1, col - 1);
          grid[row - 1][col - 1] = f;
        },
      };
    }

    const sheetObj = {
      _grid: grid,
      _formats: formats,
      getName: () => name,
      getLastRow,
      getLastColumn,
      getRange,
      getDataRange: () => getRange(1, 1, Math.max(getLastRow(), 1), Math.max(getLastColumn(), 1)),
    };
    return sheetObj;
  }

  const sheets = new Map();
  const ss = {
    addSheet: (name, rows) => {
      const s = makeSheet(name, rows);
      sheets.set(name, s);
      return s;
    },
    getSheetByName: (name) => sheets.get(name) || null,
    getSheets: () => Array.from(sheets.values()),
    getActiveSheet: () => Array.from(sheets.values())[0],
  };

  ss.addSheet('PRINT_SHEETS', [
    ['SHEET_NAME', 'ENABLED', 'NOTES'],
    ['HENRY', 'YES', ''],
    ['AYOMIDE', 'YES', ''],
    ['DISABLED_TAB', 'NO', ''],
  ]);
  ss.addSheet('HENRY', [
    ['MODEL', 'SN', 'SWAP', 'REFURB', 'QUANTITY', 'HANDLED', 'UPDATED_AT', 'WIDTH', 'HEIGHT'],
  ]);
  ss.addSheet('AYOMIDE', [
    ['MODEL', 'SN', 'SWAP', 'REFURB', 'QUANTITY', 'HANDLED', 'UPDATED_AT', 'WIDTH', 'HEIGHT'],
  ]);
  ss.addSheet('DISABLED_TAB', [
    ['MODEL', 'SN', 'SWAP', 'REFURB', 'QUANTITY', 'HANDLED', 'UPDATED_AT', 'WIDTH', 'HEIGHT'],
  ]);

  function makeProps(map) {
    return {
      getProperty: (k) => (map.has(k) ? map.get(k) : null),
      setProperty: (k, v) => {
        map.set(k, String(v));
      },
    };
  }

  const cacheObj = {
    get: (k) => {
      const item = docCacheStore.get(k);
      if (!item) return null;
      if (item.expiresAt < fakeNow) {
        docCacheStore.delete(k);
        return null;
      }
      return item.val;
    },
    put: (k, v, ttlSec = 60) => {
      docCacheStore.set(k, { val: String(v), expiresAt: fakeNow + ttlSec * 1000 });
    },
    remove: (k) => {
      docCacheStore.delete(k);
    },
  };

  let lockDepth = 0;
  function makeLock() {
    return {
      waitLock: () => {
        lockDepth += 1;
      },
      releaseLock: () => {
        lockDepth = Math.max(0, lockDepth - 1);
      },
    };
  }

  const sandbox = {
    console,
    Date: class MockDate extends Date {
      static now() {
        return fakeNow;
      }
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      flush: () => {
        if (lockDepth > 0) stats.flushInsideLockCalls += 1;
        stats.flushCalls += 1;
        if (onFlushHook) onFlushHook(stats.flushCalls);
      },
    },
    PropertiesService: {
      getDocumentProperties: () => makeProps(docPropsStore),
      getScriptProperties: () => makeProps(scriptPropsStore),
    },
    CacheService: {
      getDocumentCache: () => cacheObj,
    },
    LockService: {
      getDocumentLock: makeLock,
      getScriptLock: makeLock,
    },
    Utilities: {
      getUuid: () => `uuid-${++uuidCounter}`,
      sleep: (ms) => {
        fakeNow += ms;
      },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(CODE_SOURCE, sandbox, { filename: CODE_PATH });

  return {
    ss,
    stats,
    docCacheStore,
    setNow: (ms) => {
      fakeNow = ms;
    },
    onEdit: (e) => sandbox.onEdit(e),
    enqueueAndDrainScans: (...args) => sandbox.enqueueAndDrainScans(...args),
    sortPoppedScanEntries: (popped) => sandbox.sortPoppedScanEntries(popped),
    appendRapidScans: (tabName, entries) => sandbox.appendRapidScans(tabName, entries),
  };
}

function makeCellEvent(ss, sheetName, row, col, value, oldValue) {
  const sheet = ss.getSheetByName(sheetName);
  const range = sheet.getRange(row, col, 1, 1);
  if (value !== undefined) {
    range.setValue(value);
  }
  const ev = { source: ss, range, value };
  if (oldValue !== undefined) ev.oldValue = oldValue;
  return ev;
}

test('onEdit preserves exact chronological order across alternating SWAP/REFURB scans', () => {
  const env = createMockEnv({ nowStart: 1000 });
  const scans = [
    { col: 3, sn: '83200000000001' }, // SWAP
    { col: 4, sn: '83200000000002' }, // REFURB
    { col: 3, sn: '83200000000003' }, // SWAP
    { col: 3, sn: '83200000000004' }, // SWAP
    { col: 4, sn: '83200000000005' }, // REFURB
  ];

  scans.forEach((scan, idx) => {
    env.setNow(1000 + idx * 10);
    env.onEdit(makeCellEvent(env.ss, 'HENRY', idx + 2, scan.col, scan.sn));
  });

  const henry = env.ss.getSheetByName('HENRY');
  const appended = henry._grid.slice(1).map((row) => row[1]);
  assert.deepEqual(appended, [
    '83200000000001  S',
    '83200000000002  R',
    '83200000000003  S',
    '83200000000004  S',
    '83200000000005  R',
  ]);
});

test('onEdit appends U80 serial numbers directly without adding S or R', () => {
  const env = createMockEnv({ nowStart: 2000 });
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 2, 3, 'U80123456789'));
  env.setNow(2010);
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 2, 4, 'u80987654321'));
  env.setNow(2020);
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 3, 3, '83211111111111'));

  const henry = env.ss.getSheetByName('HENRY');
  assert.deepEqual(
    henry._grid.slice(1).map((r) => r[1]),
    ['U80123456789', 'u80987654321', '83211111111111  S'],
  );
});

test('coalesces 30 rapid out-of-order scans into minimal batch writes in strict timestamp order', () => {
  let injectedBurst = false;
  let env;
  env = createMockEnv({
    nowStart: 1000,
    onFlushHook: () => {
      if (injectedBurst) return;
      injectedBurst = true;

      // Simulate 29 scans arriving out of lock/enqueue order while drainer is active
      const outOfOrderTimestamps = [];
      for (let i = 2; i <= 30; i += 1) {
        outOfOrderTimestamps.push(i);
      }
      // Scramble arrival order (reverse adjacent pairs & stride)
      const scrambled = [
        ...outOfOrderTimestamps.filter((_, idx) => idx % 2 === 1).reverse(),
        ...outOfOrderTimestamps.filter((_, idx) => idx % 2 === 0),
      ];

      for (const scanNum of scrambled) {
        const isSwap = scanNum % 2 === 0;
        const ts = 1000 + scanNum * 5;
        env.setNow(ts);
        env.onEdit(
          makeCellEvent(
            env.ss,
            'HENRY',
            scanNum + 1,
            isSwap ? 3 : 4,
            `8320000000${String(scanNum).padStart(4, '0')}`,
          ),
        );
      }
    },
  });

  // Trigger scan #1 which starts the drainer; scans #2..#30 enqueue mid-drain
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 2, 3, '83200000000001'));

  const henry = env.ss.getSheetByName('HENRY');
  const actual = henry._grid.slice(1).map((r) => r[1]);
  assert.equal(actual.length, 30);

  const expected = [];
  for (let i = 1; i <= 30; i += 1) {
    const suffix = i === 1 || i % 2 === 0 ? 'S' : 'R';
    expected.push(`8320000000${String(i).padStart(4, '0')}  ${suffix}`);
  }
  assert.deepEqual(actual, expected);

  // All 29 burst scans should have coalesced into 1 extra batch (total 2 setValues calls, not 30!)
  assert.equal(env.stats.setValuesCalls, 2);
  assert.equal(env.stats.flushInsideLockCalls, 0);
});

test('spills bulk multi-row pastes (>40 items) through CacheService and writes in one batch', () => {
  const env = createMockEnv({ nowStart: 5000 });
  const henry = env.ss.getSheetByName('HENRY');

  const bulkRange = henry.getRange(2, 3, 60, 1);
  const pasteVals = Array.from({ length: 60 }, (_, idx) => [`832999000${String(idx + 1).padStart(3, '0')}`]);
  bulkRange.setValues(pasteVals);
  const callsBefore = env.stats.setValuesCalls;

  env.onEdit({ source: env.ss, range: bulkRange });

  const actual = henry._grid.slice(1).map((r) => r[1]);
  assert.equal(actual.length, 60);
  assert.equal(actual[0], '832999000001  S');
  assert.equal(actual[59], '832999000060  S');
  assert.equal(env.stats.setValuesCalls - callsBefore, 1);
});

test('gates PRINT_SHEETS, invalidates metadata cache on config edit, and ignores delete/noop edits', () => {
  const env = createMockEnv({ nowStart: 6000 });

  // Disabled tab should be ignored (SN remains empty)
  env.onEdit(makeCellEvent(env.ss, 'DISABLED_TAB', 2, 3, '83200000000099'));
  assert.equal(env.ss.getSheetByName('DISABLED_TAB')._grid[1]?.[1] || '', '');

  // Enable DISABLED_TAB in PRINT_SHEETS and fire onEdit on PRINT_SHEETS to invalidate cache
  const cfgRange = env.ss.getSheetByName('PRINT_SHEETS').getRange(4, 2, 1, 1);
  cfgRange.setValue('YES');
  env.onEdit({ source: env.ss, range: cfgRange });

  // Now DISABLED_TAB should process
  env.onEdit(makeCellEvent(env.ss, 'DISABLED_TAB', 2, 3, '83200000000099'));
  assert.equal(env.ss.getSheetByName('DISABLED_TAB')._grid[1][1], '83200000000099  S');

  // Deleting a cell (value: undefined, oldValue set) should NOT append into SN
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 2, 3, undefined, '83200000000099'));
  assert.equal(env.ss.getSheetByName('HENRY')._grid[1]?.[1] || '', '');

  // Unchanged re-submit (value === oldValue) should NOT append into SN
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 2, 3, '83200000000099', '83200000000099'));
  assert.equal(env.ss.getSheetByName('HENRY')._grid[1]?.[1] || '', '');
});

test('sortPoppedScanEntries restores same-column cold-start inversion while preserving cross-column interleaving', () => {
  const env = createMockEnv({ nowStart: 7000 });
  const input = [
    { t: 100, q: 1, n: 'HENRY', c: 3, r: 3, v: ['83200000000012  S'] }, // C3 arrived first
    { t: 120, q: 2, n: 'HENRY', c: 4, r: 2, v: ['83200000000014  R'] }, // D2 next
    { t: 150, q: 3, n: 'HENRY', c: 3, r: 4, v: ['U800000000013'] },     // C4
    { t: 400, q: 4, n: 'HENRY', c: 3, r: 2, v: ['83200000000011  S'] }, // C2 cold-start arrived late
  ];

  const restored = env.sortPoppedScanEntries(input);
  assert.deepEqual(
    restored.map((item) => item.v[0]),
    ['83200000000011  S', '83200000000014  R', '83200000000012  S', 'U800000000013'],
  );
});

test('appendRapidScans writes 50 interleaved SWAP/REFURB/U80 scans in exact order with 1 batch write per column', () => {
  const env = createMockEnv({ nowStart: 8000 });
  const entries = [];
  const expectedSn = [];
  const expectedSwap = [];
  const expectedRefurb = [];

  for (let i = 1; i <= 50; i += 1) {
    const mode = i % 3 === 0 ? 'REFURB' : 'SWAP';
    const isU80 = i % 7 === 0;
    const raw = isU80
      ? `U80000000${String(i).padStart(4, '0')}`
      : `832000000${String(i).padStart(4, '0')}`;
    entries.push({ mode, raw });
    if (isU80) {
      expectedSn.push(raw);
    } else {
      expectedSn.push(`${raw}  ${mode === 'REFURB' ? 'R' : 'S'}`);
    }
    if (mode === 'REFURB') {
      expectedRefurb.push(raw);
    } else {
      expectedSwap.push(raw);
    }
  }

  const res = env.appendRapidScans('HENRY', entries);
  assert.equal(res.ok, true);
  assert.equal(res.appended, 50);

  const henry = env.ss.getSheetByName('HENRY');
  assert.deepEqual(henry._grid.slice(1).map((r) => r[1]), expectedSn);
  assert.deepEqual(
    henry._grid.slice(1, 1 + expectedSwap.length).map((r) => r[2]),
    expectedSwap,
  );
  assert.deepEqual(
    henry._grid.slice(1, 1 + expectedRefurb.length).map((r) => r[3]),
    expectedRefurb,
  );
  // Strictly 3 setValues calls total: SN, SWAP, REFURB
  assert.equal(env.stats.setValuesCalls, 3);
});

test('formatScannedSerial / onEdit replaces existing trailing S or R suffix instead of doubling it', () => {
  const env = createMockEnv({ nowStart: 9000 });
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 2, 4, '83260306401567  S'));
  env.onEdit(makeCellEvent(env.ss, 'HENRY', 3, 3, '83260306401568 R'));

  const henry = env.ss.getSheetByName('HENRY');
  assert.equal(henry._grid[1][1], '83260306401567  R');
  assert.equal(henry._grid[2][1], '83260306401568  S');
});
