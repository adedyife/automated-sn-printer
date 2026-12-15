import crypto from 'node:crypto';
import fs from 'node:fs';
import { colIndexToLetter, extractAllowlistedRows, formatA1Range } from './headers.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function createServiceAccountJwt(credentials) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: credentials.client_email,
      scope: SHEETS_SCOPE,
      aud: credentials.token_uri || TOKEN_URL,
      iat: now,
      exp: now + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(credentials.private_key));
  return `${signingInput}.${signature}`;
}

export class GoogleApiSheetSource {
  constructor({ sheetId, sheetTab = 'Sheet1', serviceAccountFile }) {
    if (!sheetId) {
      throw new Error('GOOGLE_SHEET_ID (or --sheet) is required for Google Sheets API mode');
    }
    if (!serviceAccountFile || !fs.existsSync(serviceAccountFile)) {
      throw new Error(
        `Google service account JSON file not found: "${serviceAccountFile || '(unset)'}"`,
      );
    }

    const creds = JSON.parse(fs.readFileSync(serviceAccountFile, 'utf8'));
    if (!creds.client_email || !creds.private_key) {
      throw new Error('Service account JSON is missing client_email or private_key');
    }

    this.sheetId = sheetId;
    this.sheetTab = sheetTab;
    this.credentials = creds;
    this.cachedToken = null;
    this.tokenExpiresAt = 0;
    this.headerCount = 0;
  }

  async getAccessToken() {
    const now = Date.now();
    if (this.cachedToken && now < this.tokenExpiresAt - 60_000) {
      return this.cachedToken;
    }

    const assertion = createServiceAccountJwt(this.credentials);
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });

    const res = await fetch(this.credentials.token_uri || TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to obtain Google OAuth token (${res.status}): ${errText}`);
    }

    const data = await res.json();
    this.cachedToken = data.access_token;
    this.tokenExpiresAt = now + (data.expires_in || 3600) * 1000;
    return this.cachedToken;
  }

  async readRows() {
    const token = await this.getAccessToken();
    const range = encodeURIComponent(formatA1Range(this.sheetTab, 'A1:Z5000'));
    const url = `${SHEETS_API_BASE}/${this.sheetId}/values/${range}?valueRenderOption=FORMATTED_VALUE`;

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google Sheets read failed (${res.status}): ${errText}`);
    }

    const json = await res.json();
    const grid = json.values || [];
    if (grid.length > 0) {
      this.headerCount = grid[0].length;
    }
    return extractAllowlistedRows(grid);
  }

  async updateStatuses(updates, cols) {
    if (!updates || updates.length === 0) return;

    const token = await this.getAccessToken();
    let statusCol = cols.status;
    let updatedAtCol = cols.updatedAt;
    const data = [];

    // Narrowly add a Status header cell if the sheet did not have one yet
    if (statusCol === -1) {
      statusCol = Math.max(this.headerCount, cols.serial + 1, cols.width + 1, cols.height + 1);
      const headerColLetter = colIndexToLetter(statusCol);
      data.push({
        range: formatA1Range(this.sheetTab, `${headerColLetter}1`),
        values: [['Status']],
      });
    }

    const statusLetter = colIndexToLetter(statusCol);
    const updatedAtLetter = updatedAtCol >= 0 ? colIndexToLetter(updatedAtCol) : null;

    for (const item of updates) {
      data.push({
        range: formatA1Range(this.sheetTab, `${statusLetter}${item.rowNumber}`),
        values: [[item.status]],
      });
      if (updatedAtLetter && item.updatedAt) {
        data.push({
          range: formatA1Range(this.sheetTab, `${updatedAtLetter}${item.rowNumber}`),
          values: [[item.updatedAt]],
        });
      }
    }

    const url = `${SHEETS_API_BASE}/${this.sheetId}/values:batchUpdate`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google Sheets status update failed (${res.status}): ${errText}`);
    }
  }
}
