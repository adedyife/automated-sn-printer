import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Extract a Google Spreadsheet ID from either a raw ID or a full sheets URL.
 */
export function extractSpreadsheetId(input) {
  if (!input) return '';
  const trimmed = String(input).trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  return trimmed;
}

/**
 * Load simple KEY=VALUE pairs from a .env file without mutating existing process.env keys.
 * When envPath is omitted, checks process.cwd() first and falls back to the repository root.
 */
export function loadDotEnv(envPath) {
  let targetPath = envPath;
  if (!targetPath) {
    const cwdEnv = path.resolve(process.cwd(), '.env');
    targetPath = fs.existsSync(cwdEnv) ? cwdEnv : path.join(PROJECT_ROOT, '.env');
  }
  if (!fs.existsSync(targetPath)) return {};
  const loaded = {};
  const text = fs.readFileSync(targetPath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.search(/\s+#/);
      if (commentIdx !== -1) {
        value = value.slice(0, commentIdx).trim();
      }
    }
    loaded[key] = value;
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return loaded;
}

/**
 * Parse CLI arguments into positional args and flag values.
 */
export function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const name = token.slice(2, eqIdx);
      flags[name] = token.slice(eqIdx + 1);
      continue;
    }

    const name = token.slice(2);
    const next = argv[i + 1];
    const isBooleanFlag =
      name === 'dry-run' ||
      name === 'force' ||
      name === 'no-write-status' ||
      name === 'no-printer' ||
      name === 'allow-duplicates' ||
      name === 'help' ||
      name === 'json';

    if (isBooleanFlag || next === undefined || next.startsWith('--')) {
      flags[name] = true;
    } else {
      flags[name] = next;
      i += 1;
    }
  }

  return { positionals, flags };
}

function parseNumberSetting(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid numeric configuration value: "${raw}"`);
  }
  return num;
}

function parseOptionalNumberSetting(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const num = Number(String(raw).trim());
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid numeric configuration value: "${raw}"`);
  }
  return num;
}

function parsePaperDimension(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const text = String(raw).trim().toLowerCase();
  if (text === 'auto' || text === 'row' || text === '0') return 0;
  const num = Number(text);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid paper dimension configuration value: "${raw}"`);
  }
  return num;
}

/**
 * Build runtime configuration from .env, environment variables, and CLI flags.
 */
export function resolveConfig(flags = {}, cwd) {
  let effectiveCwd = cwd;
  if (cwd) {
    loadDotEnv(path.resolve(cwd, '.env'));
  } else {
    loadDotEnv();
    effectiveCwd = fs.existsSync(path.resolve(process.cwd(), '.env'))
      ? process.cwd()
      : PROJECT_ROOT;
  }

  const sheetRaw = flags.sheet ?? process.env.GOOGLE_SHEET_ID ?? '';
  const zplDpi = parseNumberSetting(flags.dpi ?? process.env.ZPL_DPI, 203);
  if (![203, 300, 600].includes(zplDpi)) {
    throw new Error(`Unsupported ZPL DPI "${zplDpi}". Expected 203, 300, or 600.`);
  }

  const pngDpi = parseNumberSetting(flags['png-dpi'] ?? process.env.PNG_DPI, 300);
  if (pngDpi < 72 || pngDpi > 1200) {
    throw new Error(`Unsupported PNG DPI "${pngDpi}". Expected 72–1200.`);
  }

  const offsetXIn = parseNumberSetting(flags['offset-x'] ?? process.env.ZPL_OFFSET_X_IN, 0);
  const offsetYIn = parseNumberSetting(flags['offset-y'] ?? process.env.ZPL_OFFSET_Y_IN, 0);
  const paperWidthIn = parsePaperDimension(
    flags['paper-width'] ?? process.env.PAPER_WIDTH_IN,
    2.559,
  );
  const paperHeightIn = parsePaperDimension(
    flags['paper-height'] ?? process.env.PAPER_HEIGHT_IN,
    0.591,
  );
  const marginTopIn = parseOptionalNumberSetting(flags['margin-top'] ?? process.env.MARGIN_TOP_IN);
  const marginBottomIn = parseOptionalNumberSetting(
    flags['margin-bottom'] ?? process.env.MARGIN_BOTTOM_IN,
  );
  const marginLeftIn = parseOptionalNumberSetting(flags['margin-left'] ?? process.env.MARGIN_LEFT_IN);
  const marginRightIn = parseOptionalNumberSetting(
    flags['margin-right'] ?? process.env.MARGIN_RIGHT_IN,
  );

  if (
    marginLeftIn !== null &&
    (marginLeftIn < 0 || (paperWidthIn > 0 && marginLeftIn >= paperWidthIn))
  ) {
    throw new Error(
      `MARGIN_LEFT_IN (${marginLeftIn}) must be in INCHES between 0 and < PAPER_WIDTH_IN (${paperWidthIn}). Example: 0.0, 0.2, or 0.433.`,
    );
  }
  if (
    marginTopIn !== null &&
    (marginTopIn < 0 || (paperHeightIn > 0 && marginTopIn >= paperHeightIn))
  ) {
    throw new Error(
      `MARGIN_TOP_IN (${marginTopIn}) must be in INCHES between 0 and < PAPER_HEIGHT_IN (${paperHeightIn}). Example: 0.0 or 0.05.`,
    );
  }
  const templateAlign = String(flags.align ?? process.env.TEMPLATE_ALIGN ?? 'center')
    .trim()
    .toLowerCase();
  if (!['left', 'center'].includes(templateAlign)) {
    throw new Error(`Unsupported template alignment "${templateAlign}". Expected "left" or "center".`);
  }

  const fontName = String(flags['font-name'] ?? process.env.TEXT_FONT_NAME ?? 'Yu Gothic UI Semibold').trim();
  const fontSizePt = parseNumberSetting(flags['font-size'] ?? process.env.TEXT_FONT_SIZE_PT, 8);
  const textOffsetYIn = parseNumberSetting(flags['text-offset-y'] ?? process.env.TEXT_OFFSET_Y_IN, 0.036);
  const textOffsetXIn = parseNumberSetting(flags['text-offset-x'] ?? process.env.TEXT_OFFSET_X_IN, 0);
  const fontMode = String(flags['font-mode'] ?? process.env.TEXT_FONT_MODE ?? 'truetype')
    .trim()
    .toLowerCase();
  if (!['truetype', 'zpl'].includes(fontMode)) {
    throw new Error(`Unsupported text font mode "${fontMode}". Expected "truetype" or "zpl".`);
  }

  const watchIntervalSec = Math.max(
    3,
    parseNumberSetting(flags.interval ?? process.env.WATCH_INTERVAL_SEC, 15),
  );
  const agentPollSec = Math.max(
    2,
    parseNumberSetting(flags['poll-sec'] ?? process.env.AGENT_POLL_SEC, 3),
  );

  const outputDirRaw = flags.output ?? process.env.OUTPUT_DIR ?? './output';
  const outputDir = path.resolve(effectiveCwd, outputDirRaw);

  const csvPath = flags.csv ? path.resolve(effectiveCwd, flags.csv) : '';
  const serviceAccountRaw = flags['service-account'] ?? process.env.GOOGLE_SERVICE_ACCOUNT_FILE ?? '';
  const serviceAccountFile = serviceAccountRaw ? path.resolve(effectiveCwd, serviceAccountRaw) : '';
  const appsScriptUrl = String(flags['apps-script-url'] ?? process.env.GOOGLE_APPS_SCRIPT_URL ?? '').trim();
  const appsScriptToken = String(
    flags['apps-script-token'] ?? process.env.GOOGLE_APPS_SCRIPT_TOKEN ?? '',
  ).trim();

  const source = csvPath
    ? 'csv'
    : (flags.source ?? process.env.SHEET_SOURCE ?? 'auto').toLowerCase();

  return {
    cwd: effectiveCwd,
    source,
    sheetId: extractSpreadsheetId(sheetRaw),
    sheetTab: flags.tab ?? process.env.GOOGLE_SHEET_TAB ?? 'Sheet1',
    serviceAccountFile,
    appsScriptUrl,
    appsScriptToken,
    csvPath,
    zplDpi,
    pngDpi,
    offsetXIn,
    offsetYIn,
    paperWidthIn,
    paperHeightIn,
    marginTopIn,
    marginBottomIn,
    marginLeftIn,
    marginRightIn,
    templateAlign,
    fontName,
    fontSizePt,
    textOffsetYIn,
    textOffsetXIn,
    fontMode,
    outputDir,
    watchIntervalSec,
    agentPollSec,
    printerTarget: flags['no-printer']
      ? ''
      : flags.printer === true
        ? ''
        : (flags.printer ?? process.env.PRINTER_TARGET ?? ''),
    dryRun: Boolean(flags['dry-run']),
    force: Boolean(flags.force),
    writeStatus: !Boolean(flags['no-write-status']),
    allowDuplicates: Boolean(flags['allow-duplicates']),
  };
}
