import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CODE128_PATTERNS,
  encodeCode128,
  encodeCode128ToZplFd,
} from '../src/code128.js';

test('Code 128 pattern table has 107 valid entries', () => {
  assert.equal(CODE128_PATTERNS.length, 107);
  for (let i = 0; i < 106; i += 1) {
    const sum = [...CODE128_PATTERNS[i]].reduce((acc, ch) => acc + Number(ch), 0);
    assert.equal(sum, 11, `Pattern ${i} must sum to 11 modules`);
  }
  assert.equal(CODE128_PATTERNS[106], '2331112');
});

test('encodes reference serial "83250829431679 S" optimally in Code C + Code B (145 modules)', () => {
  const res = encodeCode128('83250829431679 S');
  // Start C (105), 7 pairs (83,25,08,29,43,16,79), Code B (100), ' ' (0), 'S' (51), Checksum, Stop (106)
  assert.equal(res.codes[0], 105);
  assert.deepEqual(res.codes.slice(1, 8), [83, 25, 8, 29, 43, 16, 79]);
  assert.equal(res.codes[8], 100);
  assert.equal(res.codes[9], 0);
  assert.equal(res.codes[10], 51);
  assert.equal(res.codes[12], 106);

  // Modulo 103 check digit verification
  let weightedSum = res.codes[0];
  for (let i = 1; i <= 10; i += 1) {
    weightedSum += res.codes[i] * i;
  }
  assert.equal(res.codes[11], weightedSum % 103);
  assert.equal(res.totalModules, 145);
  assert.equal(
    res.modules.reduce((a, b) => a + b, 0),
    145,
  );
});

test('encodes alphanumeric serial in Code B + C', () => {
  const res = encodeCode128('SN202600041928 A');
  assert.equal(res.codes[0], 104); // Start B for 'S','N'
  assert.ok(res.codes.includes(99)); // Switches to Code C for digits
  assert.equal(res.codes.at(-1), 106);
});

test('encodes pure even-length numeric string entirely in Code C', () => {
  const res = encodeCode128('12345678');
  assert.deepEqual(res.codes.slice(0, 5), [105, 12, 34, 56, 78]);
  assert.equal(res.codes.length, 7);
});

test('generates ZPL Mode N ^FD subset invocation strings matching exact module count', () => {
  assert.equal(encodeCode128ToZplFd('83250829431679 S'), '>;83250829431679>6 S');
  assert.equal(encodeCode128ToZplFd('SN202600041928 A'), '>:SN>5202600041928>6 A');
  assert.equal(encodeCode128ToZplFd('POS-99887766'), '>:POS->599887766');
  assert.equal(encodeCode128ToZplFd('12345678'), '>;12345678');
  assert.equal(encodeCode128ToZplFd('POS-123'), '>:POS-123');
});
