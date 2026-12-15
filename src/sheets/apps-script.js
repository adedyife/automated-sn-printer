import { extractAllowlistedRows } from './headers.js';

export class AppsScriptSheetSource {
  constructor({ webAppUrl, token = '', sheetTab = 'Sheet1' }) {
    if (!webAppUrl) {
      throw new Error('GOOGLE_APPS_SCRIPT_URL (or --apps-script-url) is required for Apps Script mode');
    }
    this.webAppUrl = String(webAppUrl).trim();
    this.token = String(token || '').trim();
    this.sheetTab = sheetTab;
    this.headerCount = 0;
  }

  parseGrid(values) {
    const grid = Array.isArray(values) ? values : [];
    if (grid.length > 0) {
      this.headerCount = grid[0].length;
    }
    return extractAllowlistedRows(grid);
  }

  async readRows() {
    const url = new URL(this.webAppUrl);
    url.searchParams.set('action', 'read');
    url.searchParams.set('tab', this.sheetTab);
    if (this.token) {
      url.searchParams.set('token', this.token);
    }

    const res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow',
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Apps Script read failed (${res.status}): ${errText}`);
    }

    const json = await res.json();
    if (!json || !json.ok) {
      throw new Error(`Apps Script read error: ${json?.error || 'Unknown error'}`);
    }

    return this.parseGrid(json.values);
  }

  async pollAgent({ hostname = '', printerTarget = '', dpi = '' } = {}) {
    const url = new URL(this.webAppUrl);
    url.searchParams.set('action', 'poll');
    url.searchParams.set('tab', this.sheetTab);
    if (this.token) url.searchParams.set('token', this.token);
    if (hostname) url.searchParams.set('hostname', hostname);
    if (printerTarget) url.searchParams.set('printer', printerTarget);
    if (dpi) url.searchParams.set('dpi', String(dpi));

    const res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow',
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Apps Script poll failed (${res.status}): ${errText}`);
    }

    const json = await res.json();
    if (!json || !json.ok) {
      throw new Error(`Apps Script poll error: ${json?.error || 'Unknown error'}`);
    }

    return {
      shouldProcess: Boolean(json.shouldProcess),
      targetTab: json.targetTab || this.sheetTab,
      triggerRequested: Boolean(json.triggerRequested),
      autoPrint: Boolean(json.autoPrint),
      values: json.values || null,
    };
  }

  async reportAgentStatus({ status = 'idle', message = '', lastBatch = null, clearTrigger = false, tab = '' } = {}) {
    const payload = {
      action: 'agent-status',
      token: this.token,
      tab: tab || this.sheetTab,
      status,
      message,
      clearTrigger,
      lastBatch,
    };

    const res = await fetch(this.webAppUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      redirect: 'follow',
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Apps Script agent-status failed (${res.status}): ${errText}`);
    }

    const json = await res.json();
    if (!json || !json.ok) {
      throw new Error(`Apps Script agent-status error: ${json?.error || 'Unknown error'}`);
    }
  }

  async updateStatuses(updates, cols, batchSummary = null, tabOverride = null) {
    if (!updates || updates.length === 0) return;

    const payload = {
      action: 'update',
      token: this.token,
      tab: tabOverride || this.sheetTab,
      statusCol: cols.status,
      updatedAtCol: cols.updatedAt,
      headerCount: this.headerCount,
      batchSummary,
      updates: updates.map((u) => ({
        rowNumber: u.rowNumber,
        status: u.status,
        updatedAt: u.updatedAt,
      })),
    };

    const res = await fetch(this.webAppUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      redirect: 'follow',
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Apps Script status update failed (${res.status}): ${errText}`);
    }

    const json = await res.json();
    if (!json || !json.ok) {
      throw new Error(`Apps Script status update error: ${json?.error || 'Unknown error'}`);
    }
  }
}
