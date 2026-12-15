import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import { encodeCode128, resolveTemplatePlacement } from './code128.js';
import { YU_GOTHIC_PS_NAME, YU_GOTHIC_TTC_PATH } from './fonts.js';

/**
 * Render a batch of validated labels into a multi-page exact-inch vector PDF.
 * Matches BarTender margins, Yu Gothic UI Semibold 8pt font, and +0.036 in vertical text offset.
 */
export function renderBatchPdf(labels, outputPath, options = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      autoFirstPage: false,
      compress: true,
      info: {
        Title: 'Automated Serial Number Labels',
        Producer: 'automated-barcode-pipeline',
      },
    });

    const stream = fs.createWriteStream(outputPath);
    stream.on('finish', resolve);
    stream.on('error', reject);
    doc.on('error', reject);
    doc.pipe(stream);

    const hasYuGothic = fs.existsSync(YU_GOTHIC_TTC_PATH);
    if (hasYuGothic) {
      doc.registerFont('YuGothicUISemibold', YU_GOTHIC_TTC_PATH, YU_GOTHIC_PS_NAME);
    }
    const fontKey = hasYuGothic ? 'YuGothicUISemibold' : 'Helvetica-Bold';

    for (const item of labels) {
      const { serial, widthIn, heightIn, copies = 1 } = item;
      const paperWidthIn = item.paperWidthIn ?? options.paperWidthIn ?? 0;
      const paperHeightIn = item.paperHeightIn ?? options.paperHeightIn ?? 0;
      const marginLeftIn = item.marginLeftIn ?? options.marginLeftIn ?? 0;
      const marginTopIn = item.marginTopIn ?? options.marginTopIn ?? 0;
      const align = item.align ?? options.align ?? 'center';
      const fontSizePt = item.fontSizePt ?? options.fontSizePt ?? 8;
      const textOffsetYIn = item.textOffsetYIn ?? options.textOffsetYIn ?? 0.036;
      const textOffsetXIn = item.textOffsetXIn ?? options.textOffsetXIn ?? 0;

      const { effectivePaperW, effectivePaperH, templateOriginXIn, templateOriginYIn } =
        resolveTemplatePlacement({
          widthIn,
          heightIn,
          paperWidthIn,
          paperHeightIn,
          marginLeftIn,
          marginTopIn,
          align,
        });

      const { totalModules, bars } = encodeCode128(serial);
      const pageW = effectivePaperW * 72;
      const pageH = effectivePaperH * 72;
      const templateW = widthIn * 72;
      const templateH = heightIn * 72;

      const templateX = templateOriginXIn * 72;
      const templateY = templateOriginYIn * 72;

      const modulePt = Math.min(templateW / (totalModules + 20), (templateW * 0.86) / totalModules);
      const barcodeW = totalModules * modulePt;
      const startX = templateX + (templateW - barcodeW) / 2;

      const topMargin = templateY + templateH * 0.085;
      const barH = templateH * 0.56;
      const gap = textOffsetYIn * 72;

      let fontSize = Math.max(4.5, fontSizePt);
      doc.font(fontKey);
      doc.fontSize(fontSize);
      const textWidth = doc.widthOfString(serial);
      const maxTextW = templateW * 0.92;
      if (textWidth > maxTextW && textWidth > 0) {
        fontSize = Math.max(4.5, fontSize * (maxTextW / textWidth));
      }

      const textY = topMargin + barH + gap;
      const textX = templateX + textOffsetXIn * 72;

      for (let copyIdx = 0; copyIdx < copies; copyIdx += 1) {
        doc.addPage({ size: [pageW, pageH], margin: 0 });
        doc.rect(0, 0, pageW, pageH).fill('#FFFFFF');
        doc.fillColor('#000000');

        for (const bar of bars) {
          doc.rect(startX + bar.x * modulePt, topMargin, bar.width * modulePt, barH).fill();
        }

        doc.font(fontKey).fontSize(fontSize).fillColor('#000000');
        doc.text(serial, textX, textY, {
          width: templateW,
          align: 'center',
          lineBreak: false,
        });
      }
    }

    doc.end();
  });
}
