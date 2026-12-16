import fs from 'node:fs';
import path from 'node:path';
import { parseCliArgs, resolveConfig } from './config.js';
import { runAgent, runOnce, watchPipeline } from './pipeline.js';
import {
  clearWindowsPrinterQueue,
  listWindowsPrinters,
  parsePrinterTarget,
  printZpl,
  queryZebraInfo,
} from './printer.js';
import { renderBatchPdf } from './render-pdf.js';
import { renderLabelPng } from './render-png.js';
import {
  parseCopies,
  parseDimensionInches,
  safeFilename,
  sanitizeSerial,
} from './sanitize.js';
import { generateLabelZplWithFont } from './zpl.js';

function printHelp() {
  console.log(`
Automated Serial Number Barcode Pipeline (Zebra ZT411CN + PNG/PDF)

Usage:
  node src/cli.js run [options]              Process pending rows once
  node src/cli.js watch [options]            Poll sheet continuously for new rows
  node src/cli.js agent [options]            Connect laptop to Google Sheets Sidebar ("Process & Print" button)
  node src/cli.js single <serial> --width <in> --height <in> [options]
                                             Generate a single test label immediately
  node src/cli.js init-csv [path]            Create a template CSV matching the Sheet columns
  node src/cli.js list-printers              List installed Windows printers
  node src/cli.js clear-queue                Clear stuck jobs from configured Windows printer
  node src/cli.js printer-info --printer tcp://<ip>:9100
                                             Query Zebra printer ~HI / ~HS status

Options:
  --sheet <id-or-url>        Google Spreadsheet ID or full URL
  --tab <name>               Sheet tab name (default: Sheet1)
  --csv <path>               Use a local CSV file instead of Google Sheets
  --source <mode>            auto | apps-script | google-api | gsheets-cli | csv
  --apps-script-url <url>    Google Apps Script Web App URL
  --apps-script-token <tok>  Shared token for Apps Script Web App
  --service-account <path>   Google Service Account JSON key file
  --dpi <203|300|600>        ZPL printer DPI (default: 203)
  --png-dpi <number>         Raster PNG DPI (default: 300)
  --paper-width <inches>     Fixed paper width in inches (default: 2.559; 0 = row width)
  --paper-height <inches>    Fixed paper height in inches (default: 0.591; 0 = row height)
  --margin-left <inches>     Left margin in inches (default: 0.433)
  --margin-top <inches>      Top margin in inches (default: 0.0)
  --align <left|center>      Fallback template placement inside paper (default: center)
  --font-size <pt>           Human-readable text font size in pt (default: 8)
  --text-offset-y <inches>   Vertical gap below bars in inches (default: 0.036)
  --text-offset-x <inches>   Horizontal text offset in inches (default: 0.0)
  --font-mode <truetype|zpl> ZPL text mode: truetype (Yu Gothic UI Semibold) or zpl (^A0N)
  --offset-x <inches>        ZPL ^LH horizontal offset in inches (default: 0)
  --offset-y <inches>        ZPL ^LH vertical offset in inches (default: 0)
  --copies <n>               Copies for "single" command (default: 1)
  --output <dir>             Output directory (default: ./output)
  --interval <sec>           Watch polling interval in seconds (default: 15)
  --poll-sec <sec>           Sidebar agent heartbeat interval in seconds (default: 3)
  --printer <target>         win://<PrinterName> or tcp://<host>:9100
  --no-printer               Generate files only without sending to printer
  --dry-run                  Validate rows without writing files, printing, or updating sheet
  --force                    Re-process all rows regardless of Status column
  --no-write-status          Generate labels without writing Status back to sheet
  --allow-duplicates         Allow duplicate serial numbers in the same batch
  --help                     Show this help message
`.trim());
}

async function handleSingle(positionals, flags, config) {
  const rawSerial = positionals[1];
  if (!rawSerial) {
    throw new Error('Usage: node src/cli.js single <serial> --width 1.693 --height 0.591');
  }

  const serialRes = sanitizeSerial(rawSerial);
  if (!serialRes.ok) throw new Error(serialRes.error);

  const widthRes = parseDimensionInches(flags.width ?? '1.693', 'Width');
  if (!widthRes.ok) throw new Error(widthRes.error);

  const heightRes = parseDimensionInches(flags.height ?? '0.591', 'Height');
  if (!heightRes.ok) throw new Error(heightRes.error);

  const copiesRes = parseCopies(flags.copies);
  if (!copiesRes.ok) throw new Error(copiesRes.error);

  const zpl = await generateLabelZplWithFont({
    serial: serialRes.value,
    widthIn: widthRes.value,
    heightIn: heightRes.value,
    paperWidthIn: config.paperWidthIn,
    paperHeightIn: config.paperHeightIn,
    marginLeftIn: config.marginLeftIn,
    marginTopIn: config.marginTopIn,
    align: config.templateAlign,
    fontSizePt: config.fontSizePt,
    textOffsetYIn: config.textOffsetYIn,
    textOffsetXIn: config.textOffsetXIn,
    fontMode: config.fontMode,
    dpi: config.zplDpi,
    copies: copiesRes.value,
    offsetXIn: config.offsetXIn,
    offsetYIn: config.offsetYIn,
  });

  if (config.dryRun) {
    console.log(zpl);
    return;
  }

  const outDir = path.join(config.outputDir, 'single');
  fs.mkdirSync(outDir, { recursive: true });
  const base = safeFilename(serialRes.value);
  const zplPath = path.join(outDir, `${base}.zpl`);
  const pngPath = path.join(outDir, `${base}.png`);
  const pdfPath = path.join(outDir, `${base}.pdf`);

  fs.writeFileSync(zplPath, zpl, 'utf8');
  const pngBuf = await renderLabelPng({
    serial: serialRes.value,
    widthIn: widthRes.value,
    heightIn: heightRes.value,
    paperWidthIn: config.paperWidthIn,
    paperHeightIn: config.paperHeightIn,
    marginLeftIn: config.marginLeftIn,
    marginTopIn: config.marginTopIn,
    align: config.templateAlign,
    fontSizePt: config.fontSizePt,
    textOffsetYIn: config.textOffsetYIn,
    textOffsetXIn: config.textOffsetXIn,
    dpi: config.pngDpi,
  });
  fs.writeFileSync(pngPath, pngBuf);
  await renderBatchPdf(
    [
      {
        serial: serialRes.value,
        widthIn: widthRes.value,
        heightIn: heightRes.value,
        paperWidthIn: config.paperWidthIn,
        paperHeightIn: config.paperHeightIn,
        marginLeftIn: config.marginLeftIn,
        marginTopIn: config.marginTopIn,
        align: config.templateAlign,
        fontSizePt: config.fontSizePt,
        textOffsetYIn: config.textOffsetYIn,
        textOffsetXIn: config.textOffsetXIn,
        copies: copiesRes.value,
      },
    ],
    pdfPath,
  );

  if (config.printerTarget) {
    await printZpl(zpl, config.printerTarget);
    console.log(`Printed to ${config.printerTarget}`);
  }

  console.log(
    `Layout: paper ${config.paperWidthIn || 'auto'}x${config.paperHeightIn || 'auto'} in | marginLeft=${config.marginLeftIn ?? 'auto'} in | align=${config.templateAlign} | offsetX=${config.offsetXIn} in | ZPL ${config.zplDpi} DPI`,
  );
  console.log(`Generated single label for "${serialRes.value}" (${widthRes.value} x ${heightRes.value} in):`);
  console.log(`  ZPL: ${zplPath}`);
  console.log(`  PNG: ${pngPath}`);
  console.log(`  PDF: ${pdfPath}`);
}

function handleInitCsv(positionals) {
  const targetPath = path.resolve(process.cwd(), positionals[1] || 'serials.csv');
  if (fs.existsSync(targetPath)) {
    throw new Error(`Target file already exists: ${targetPath}`);
  }
  const template = [
    'SerialNumber,Width,Height,Copies,Status,UpdatedAt',
    '83250829431679 S,1.693,0.591,1,,',
    '83250829448429 S,1.693,0.591,1,,',
  ].join('\n') + '\n';
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, template, 'utf8');
  console.log(`Created starter CSV at ${targetPath}`);
}

async function main() {
  const { positionals, flags } = parseCliArgs(process.argv.slice(2));
  const command = (positionals[0] || 'help').toLowerCase();

  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  const config = resolveConfig(flags);

  switch (command) {
    case 'run':
      await runOnce(config);
      break;
    case 'watch':
      await watchPipeline(config);
      break;
    case 'agent':
      await runAgent(config);
      break;
    case 'single':
      await handleSingle(positionals, flags, config);
      break;
    case 'init-csv':
      handleInitCsv(positionals);
      break;
    case 'list-printers': {
      const printers = await listWindowsPrinters();
      if (printers.length === 0) {
        console.log('No Windows printers found.');
      } else {
        for (const p of printers) {
          console.log(
            `- ${p.Name} | Driver: ${p.DriverName} | Port: ${p.PortName} | Status: ${p.PrinterStatus}`,
          );
        }
      }
      break;
    }
    case 'clear-queue': {
      const target = parsePrinterTarget(config.printerTarget);
      if (target.type !== 'win') {
        throw new Error('clear-queue requires a win://<PrinterName> printer target');
      }
      const res = await clearWindowsPrinterQueue(target.printerName);
      console.log(`Cleared ${res.cleared} print job(s) from "${target.printerName}".`);
      break;
    }
    case 'printer-info': {
      const target = parsePrinterTarget(config.printerTarget);
      if (target.type !== 'tcp') {
        throw new Error('printer-info requires a tcp://<host>:9100 printer target');
      }
      const info = await queryZebraInfo(target.host, target.port);
      console.log(info || '(No response from printer)');
      break;
    }
    default:
      console.error(`Unknown command: "${command}"`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
