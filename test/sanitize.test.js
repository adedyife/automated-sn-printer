import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseCopies,
  parseDimensionInches,
  safeFilename,
  sanitizeSerial,
} from '../src/sanitize.js';

test('accepts valid serial numbers including reference format', () => {
  assert.deepEqual(sanitizeSerial('  83250829431679 S  '), {
    ok: true,
    value: '83250829431679 S',
  });
  assert.deepEqual(sanitizeSerial('  83250829431679  S  '), {
    ok: true,
    value: '83250829431679  S',
  });
  assert.deepEqual(sanitizeSerial('83250829431679  R'), {
    ok: true,
    value: '83250829431679  R',
  });
  assert.deepEqual(sanitizeSerial('POS-12345'), {
    ok: true,
    value: 'POS-12345',
  });
});

test('rejects ZPL injection, control chars, and invalid symbols', () => {
  assert.equal(sanitizeSerial('').ok, false);
  assert.equal(sanitizeSerial('^XA^FDHACK^XZ').ok, false);
  assert.equal(sanitizeSerial('12345~HS').ok, false);
  assert.equal(sanitizeSerial('12345\n67890').ok, false);
  assert.equal(sanitizeSerial('user@example.com').ok, false);
  assert.equal(sanitizeSerial('A').ok, false);
  assert.equal(sanitizeSerial('83250   123').ok, false);
});

test('parses inches and explicit unit suffixes cleanly', () => {
  assert.deepEqual(parseDimensionInches('1.693', 'Width'), { ok: true, value: 1.693 });
  assert.deepEqual(parseDimensionInches('0.591"', 'Height'), { ok: true, value: 0.591 });
  assert.deepEqual(parseDimensionInches('2.0 in', 'Width'), { ok: true, value: 2 });

  const mmRes = parseDimensionInches('43mm', 'Width');
  assert.equal(mmRes.ok, true);
  assert.ok(Math.abs(mmRes.value - 1.6929) < 0.001);

  const cmRes = parseDimensionInches('1.5cm', 'Height');
  assert.equal(cmRes.ok, true);
  assert.ok(Math.abs(cmRes.value - 0.5906) < 0.001);
});

test('enforces dimension bounds and copies bounds', () => {
  assert.equal(parseDimensionInches('0.2', 'Width').ok, false);
  assert.equal(parseDimensionInches('10', 'Width').ok, false);
  assert.equal(parseDimensionInches('-1', 'Height').ok, false);
  assert.equal(parseDimensionInches('abc', 'Height').ok, false);

  assert.deepEqual(parseCopies(''), { ok: true, value: 1 });
  assert.deepEqual(parseCopies('3'), { ok: true, value: 3 });
  assert.equal(parseCopies('0').ok, false);
  assert.equal(parseCopies('2.5').ok, false);
});

test('creates safe filenames', () => {
  assert.equal(safeFilename('83250829431679 S'), '83250829431679_S');
  assert.equal(safeFilename('83250829431679  S'), '83250829431679_S');
});
