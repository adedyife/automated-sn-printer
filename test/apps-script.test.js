import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { AppsScriptSheetSource } from '../src/sheets/apps-script.js';

test('AppsScriptSheetSource reads rows, strips PII, follows 302 POST redirects, and validates token', async () => {
  const token = 'secret-test-token';
  const grid = [
    ['MODEL', 'SN', 'WIDTH', 'HEIGHT', 'HANDLED', 'UPDATED_AT'],
    ['MF960B', '83251211434414', '1.693', '0.591', '', ''],
  ];
  let capturedPost = null;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && reqUrl.pathname === '/exec') {
      if (reqUrl.searchParams.get('token') !== token) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, values: grid }));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/exec') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        capturedPost = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (capturedPost.token !== token) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
          return;
        }
        // Simulate Google Apps Script's 302 redirect to script.googleusercontent.com
        res.writeHead(302, { Location: '/result' });
        res.end();
      });
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/result') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, updated: capturedPost?.updates?.length || 0 }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/exec`;

  try {
    const source = new AppsScriptSheetSource({
      webAppUrl: baseUrl,
      token,
      sheetTab: 'Sheet1',
    });

    const { cols, rows } = await source.readRows();
    assert.equal(cols.serial, 1);
    assert.equal(cols.width, 2);
    assert.equal(cols.height, 3);
    assert.equal(cols.status, 4);
    assert.equal(cols.updatedAt, 5);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].rawSerial, '83251211434414');
    assert.equal('model' in rows[0], false);

    await source.updateStatuses(
      [{ rowNumber: 2, status: 'Generated', updatedAt: '2026-12-15T12:20:00Z' }],
      cols,
    );

    assert.equal(capturedPost.token, token);
    assert.equal(capturedPost.statusCol, 4);
    assert.equal(capturedPost.updatedAtCol, 5);
    assert.equal(capturedPost.updates[0].rowNumber, 2);
    assert.equal(capturedPost.updates[0].status, 'Generated');

    const badSource = new AppsScriptSheetSource({
      webAppUrl: baseUrl,
      token: 'wrong-token',
      sheetTab: 'Sheet1',
    });
    await assert.rejects(() => badSource.readRows(), /Unauthorized/);
  } finally {
    server.close();
  }
});

test('AppsScriptSheetSource supports multi-tab Sidebar agent poll, heartbeat, and tab-scoped status reporting', async () => {
  const token = 'agent-token';
  const calls = [];
  let triggerActive = true;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && reqUrl.searchParams.get('action') === 'poll') {
      calls.push({
        type: 'poll',
        hostname: reqUrl.searchParams.get('hostname'),
        printer: reqUrl.searchParams.get('printer'),
        dpi: reqUrl.searchParams.get('dpi'),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          shouldProcess: triggerActive,
          targetTab: triggerActive ? 'Tunde' : '',
          triggerRequested: triggerActive,
          autoPrint: false,
          values: triggerActive
            ? [
                ['SN', 'QUANTITY', 'WIDTH', 'HEIGHT', 'HANDLED'],
                ['83251211434414', '2', '1.693', '0.591', ''],
              ]
            : null,
        }),
      );
      return;
    }

    if (req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        calls.push({ type: body.action, body });
        if (body.clearTrigger || body.batchSummary) {
          triggerActive = false;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/exec`;

  try {
    const source = new AppsScriptSheetSource({
      webAppUrl: baseUrl,
      token,
      sheetTab: 'Sheet1',
    });

    const poll = await source.pollAgent({
      hostname: 'OPS-LAPTOP-01',
      printerTarget: 'win://ZDesigner ZT411-600dpi ZPL',
      dpi: 600,
    });

    assert.equal(poll.shouldProcess, true);
    assert.equal(poll.targetTab, 'Tunde');
    assert.equal(poll.triggerRequested, true);
    assert.equal(calls[0].hostname, 'OPS-LAPTOP-01');
    assert.equal(calls[0].dpi, '600');

    await source.reportAgentStatus({
      status: 'printing',
      message: 'Processing "Tunde"...',
      tab: 'Tunde',
    });
    assert.equal(calls[1].type, 'agent-status');
    assert.equal(calls[1].body.status, 'printing');
    assert.equal(calls[1].body.tab, 'Tunde');

    const { cols } = source.parseGrid(poll.values);
    await source.updateStatuses(
      [{ rowNumber: 2, status: 'Printed', updatedAt: '2026-12-15T13:45:00Z' }],
      cols,
      { sheetTab: 'Tunde', summary: 'Printed 1 serial(s), 2 sticker(s)', totalStickers: 2 },
      'Tunde',
    );

    assert.equal(calls[2].body.tab, 'Tunde');
    assert.equal(calls[2].body.batchSummary.sheetTab, 'Tunde');
    assert.equal(calls[2].body.batchSummary.totalStickers, 2);

    const secondPoll = await source.pollAgent({ hostname: 'OPS-LAPTOP-01', dpi: 600 });
    assert.equal(secondPoll.shouldProcess, false);
  } finally {
    server.close();
  }
});
