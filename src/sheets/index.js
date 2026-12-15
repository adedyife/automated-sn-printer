import { execFileSync } from 'node:child_process';
import { AppsScriptSheetSource } from './apps-script.js';
import { CsvSheetSource } from './csv-source.js';
import { GoogleApiSheetSource } from './google-api.js';
import { GsheetsCliSource } from './gsheets-cli.js';

function isGsheetsCliAvailable() {
  try {
    execFileSync('gsheets', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function createSheetSource(config) {
  if (config.csvPath || config.source === 'csv') {
    return new CsvSheetSource({ csvPath: config.csvPath });
  }

  if (config.source === 'apps-script') {
    return new AppsScriptSheetSource({
      webAppUrl: config.appsScriptUrl,
      token: config.appsScriptToken,
      sheetTab: config.sheetTab,
    });
  }

  if (config.source === 'google-api') {
    return new GoogleApiSheetSource({
      sheetId: config.sheetId,
      sheetTab: config.sheetTab,
      serviceAccountFile: config.serviceAccountFile,
    });
  }

  if (config.source === 'gsheets-cli') {
    return new GsheetsCliSource({
      sheetId: config.sheetId,
      sheetTab: config.sheetTab,
    });
  }

  if (config.source !== 'auto') {
    throw new Error(
      `Unknown sheet source "${config.source}". Use auto, apps-script, google-api, gsheets-cli, or csv.`,
    );
  }

  if (config.appsScriptUrl) {
    return new AppsScriptSheetSource({
      webAppUrl: config.appsScriptUrl,
      token: config.appsScriptToken,
      sheetTab: config.sheetTab,
    });
  }

  if (config.serviceAccountFile) {
    return new GoogleApiSheetSource({
      sheetId: config.sheetId,
      sheetTab: config.sheetTab,
      serviceAccountFile: config.serviceAccountFile,
    });
  }

  if (config.sheetId && isGsheetsCliAvailable()) {
    return new GsheetsCliSource({
      sheetId: config.sheetId,
      sheetTab: config.sheetTab,
    });
  }

  throw new Error(
    'No sheet source configured for standalone PowerShell. Set GOOGLE_APPS_SCRIPT_URL in .env (see apps-script/SN-PRINTER-WebApp.gs), or set GOOGLE_SERVICE_ACCOUNT_FILE, or pass --csv <file>.',
  );
}
