import assert from 'node:assert/strict';
import test from 'node:test';
import {
  combineBatchZpl,
  generateLabelZpl,
  generateLabelZplWithFont,
} from '../src/zpl.js';

test('generates ZT411-compatible ZPL at 203 DPI for 1.693 x 0.591 in', () => {
  const zpl = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.591,
    dpi: 203,
    copies: 1,
  });

  assert.match(zpl, /\^PW344\b/);
  assert.match(zpl, /\^LL120\b/);
  assert.match(zpl, /\^LH0,0\b/);
  assert.match(zpl, /\^LS0\b/);
  assert.match(zpl, /\^BY2,2\.5,/);
  assert.match(zpl, /\^BCN,\d+,N,N,N,N/);
  assert.match(zpl, /\^FD>;83250829431679>6 S\^FS/);
  assert.match(zpl, /\^FB344,1,0,C/);
  assert.match(zpl, /\^FD83250829431679 S\^FS/);
  // Must preserve Thermal Transfer ribbon mode (never emit ^MTD)
  assert.equal(zpl.includes('^MTD'), false);
});

test('scales module width cleanly to ^BY3 at 300 DPI for 1.693 x 0.591 in', () => {
  const zpl = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.591,
    dpi: 300,
    copies: 2,
    offsetXIn: 0.1,
    offsetYIn: 0.05,
  });

  assert.match(zpl, /\^PW508\b/);
  assert.match(zpl, /\^LL177\b/);
  assert.match(zpl, /\^LH0,15\b/);
  assert.match(zpl, /\^LS30\b/);
  assert.match(zpl, /\^BY3,2\.5,/);
  assert.match(zpl, /\^PQ2\b/);
});

test('scales module width cleanly at 600 DPI for ZDesigner ZT411-600dpi ZPL', () => {
  const stdLabel = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.591,
    dpi: 600,
    copies: 1,
  });

  assert.match(stdLabel, /\^PW1016\b/);
  assert.match(stdLabel, /\^LL355\b/);
  assert.match(stdLabel, /\^BY6,2\.5,/);
  assert.match(stdLabel, /\^FB1016,1,0,C/);
  assert.equal(stdLabel.includes('^MTD'), false);

  const wideLabel = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 2.559,
    heightIn: 0.591,
    dpi: 600,
    copies: 1,
  });

  assert.match(wideLabel, /\^PW1535\b/);
  assert.match(wideLabel, /\^BY9,2\.5,/);
});

test('places 1.693 x 0.59 template on left or center of fixed 2.56 x 0.59 in paper at 600 DPI', () => {
  const leftAligned = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.59,
    paperWidthIn: 2.56,
    paperHeightIn: 0.59,
    align: 'left',
    dpi: 600,
    copies: 1,
  });

  assert.match(leftAligned, /\^PW1536\b/);
  assert.match(leftAligned, /\^LL354\b/);
  assert.match(leftAligned, /\^FO73,30\b/);
  assert.match(leftAligned, /\^BY6,2\.5,/);
  assert.match(leftAligned, /\^FO0,250\b/);
  assert.match(leftAligned, /\^FB1016,1,0,C\b/);
  assert.equal(leftAligned.includes('^MTD'), false);

  const centerAligned = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.59,
    paperWidthIn: 2.56,
    paperHeightIn: 0.59,
    align: 'center',
    dpi: 600,
    copies: 1,
  });

  // (1536 - 1016) / 2 = 260 dot shift: barcode X = 260 + 73 = 333, text X = 260
  assert.match(centerAligned, /\^PW1536\b/);
  assert.match(centerAligned, /\^FO333,30\b/);
  assert.match(centerAligned, /\^FO260,250\b/);
  assert.match(centerAligned, /\^FB1016,1,0,C\b/);
});

test('applies BarTender 0.433 in margins, 8pt Yu Gothic UI Semibold (^GFA), and 0.036 in vertical offset on 2.559 x 0.591 in at 600 DPI', async () => {
  const opts = {
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.591,
    paperWidthIn: 2.559,
    paperHeightIn: 0.591,
    marginLeftIn: 0.433,
    marginTopIn: 0,
    align: 'center',
    fontSizePt: 8,
    textOffsetYIn: 0.036,
    textOffsetXIn: 0,
    dpi: 600,
    copies: 1,
  };

  const zplMode = generateLabelZpl(opts);
  assert.match(zplMode, /\^PW1535\b/);
  assert.match(zplMode, /\^LL355\b/);
  assert.match(zplMode, /\^LS0\b/);
  assert.match(zplMode, /\^FO333,30\b/);
  assert.match(zplMode, /\^BY6,2\.5,199\b/);
  assert.match(zplMode, /\^BCN,199,N,N,N,N\b/);
  assert.match(zplMode, /\^FD>;83250829431679>6 S\^FS/);
  assert.match(zplMode, /\^FO260,251\b/);
  assert.match(zplMode, /\^A0N,67,67\b/);
  assert.match(zplMode, /\^FB1016,1,0,C\b/);
  assert.equal(zplMode.includes('^MTD'), false);

  const trueTypeZpl = await generateLabelZplWithFont({ ...opts, fontMode: 'truetype' });
  assert.match(trueTypeZpl, /\^PW1535\b/);
  assert.match(trueTypeZpl, /\^LL355\b/);
  assert.match(trueTypeZpl, /\^LS0\b/);
  assert.match(trueTypeZpl, /\^FO333,30\b/);
  assert.match(trueTypeZpl, /\^BY6,2\.5,199\b/);
  assert.match(trueTypeZpl, /\^BCN,199,N,N,N,N\b/);
  assert.match(trueTypeZpl, /\^FD>;83250829431679>6 S\^FS/);
  assert.match(trueTypeZpl, /\^FO\d+,251\n\^GFA,\d+,\d+,\d+,[0-9A-F]+\^FS/);
  assert.equal(trueTypeZpl.includes('^MTD'), false);
});

test('honors explicit MARGIN_LEFT_IN=0, custom MARGIN_LEFT_IN=0.2, and signed ^LS horizontal offsets', () => {
  // Explicit marginLeftIn = 0 must NOT fall back to align=center
  const zeroMargin = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.591,
    paperWidthIn: 2.559,
    paperHeightIn: 0.591,
    marginLeftIn: 0,
    align: 'center',
    dpi: 600,
  });
  assert.match(zeroMargin, /\^FO73,30\b/);
  assert.match(zeroMargin, /\^FO0,251\b/);

  // Explicit marginLeftIn = 0.2 in (120 dots at 600 DPI)
  const customMargin = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.591,
    paperWidthIn: 2.559,
    paperHeightIn: 0.591,
    marginLeftIn: 0.2,
    align: 'center',
    dpi: 600,
  });
  assert.match(customMargin, /\^FO193,30\b/);
  assert.match(customMargin, /\^FO120,251\b/);

  // Negative offsetXIn emits ^LH0,0 and ^LS-60
  const negativeOffset = generateLabelZpl({
    serial: '83250829431679 S',
    widthIn: 1.693,
    heightIn: 0.591,
    paperWidthIn: 2.559,
    paperHeightIn: 0.591,
    marginLeftIn: 0,
    offsetXIn: -0.1,
    dpi: 600,
  });
  assert.match(negativeOffset, /\^LH0,0\b/);
  assert.match(negativeOffset, /\^LS-60\b/);
});

test('throws clear error when label is too narrow for serial + quiet zone', () => {
  assert.throws(
    () =>
      generateLabelZpl({
        serial: 'VERYLONGALPHANUMERICSERIAL123456',
        widthIn: 0.6,
        heightIn: 0.5,
        dpi: 203,
      }),
    /too narrow/i,
  );
});

test('combines batch ZPL cleanly', () => {
  const a = generateLabelZpl({ serial: '12345678', widthIn: 1.693, heightIn: 0.591 });
  const b = generateLabelZpl({ serial: '87654321', widthIn: 2.0, heightIn: 0.75 });
  const combined = combineBatchZpl([a, b]);
  assert.equal(combined.match(/\^XA/g).length, 2);
  assert.equal(combined.match(/\^XZ/g).length, 2);
});
