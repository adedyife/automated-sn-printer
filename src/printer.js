import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function encodePsCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Parse PRINTER_TARGET strings:
 *   tcp://192.168.1.50:9100 (port defaults to 9100)
 *   win://ZDesigner ZT411-203dpi ZPL
 */
export function parsePrinterTarget(target) {
  if (!target) {
    throw new Error('Printer target is empty');
  }

  const trimmed = String(target).trim();
  if (trimmed.startsWith('tcp://')) {
    const rest = trimmed.slice('tcp://'.length);
    const [host, portStr] = rest.split(':');
    const port = portStr ? Number(portStr) : 9100;
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid TCP printer target: "${trimmed}"`);
    }
    return { type: 'tcp', host, port };
  }

  if (trimmed.startsWith('win://')) {
    const name = trimmed.slice('win://'.length).trim();
    if (!name) {
      throw new Error(`Invalid Windows printer target: "${trimmed}"`);
    }
    return { type: 'win', printerName: name };
  }

  throw new Error(
    `Unsupported printer target "${trimmed}". Use tcp://<host>:9100 or win://<PrinterName>.`,
  );
}

/**
 * Send raw ZPL bytes to a network Zebra printer over TCP port 9100.
 */
export function sendToTcpPrinter(zpl, host, port = 9100, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(new Error(`TCP print timeout connecting to ${host}:${port}`)));
    socket.on('error', (err) => finish(err));

    socket.connect(port, host, () => {
      socket.write(Buffer.from(zpl, 'utf8'), (writeErr) => {
        if (writeErr) {
          finish(writeErr);
          return;
        }
        socket.end(() => finish());
      });
    });
  });
}

/**
 * Query Zebra printer identification (~HI) and host status (~HS) over TCP 9100.
 */
export function queryZebraInfo(host, port = 9100, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    const chunks = [];
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks).toString('utf8').trim());
    };

    socket.setTimeout(timeoutMs);
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('timeout', () => finish());
    socket.on('end', () => finish());
    socket.on('error', (err) => finish(err));

    socket.connect(port, host, () => {
      socket.write('~HI\n~HS\n');
    });
  });
}

/**
 * List installed Windows printers using Print Spooler registry / CIM fallback.
 */
export async function listWindowsPrinters() {
  if (process.platform !== 'win32') {
    throw new Error('listWindowsPrinters is only supported on Windows');
  }

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$printers = Get-Printer | Select-Object Name, DriverName, PortName, PrinterStatus, Shared
if (-not $printers) {
  $printers = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Print\\Printers\\*' | ForEach-Object {
    [PSCustomObject]@{
      Name = $_.Name
      DriverName = $_.'Printer Driver'
      PortName = $_.Port
      PrinterStatus = 'Installed'
      Shared = $false
    }
  }
}
$printers | ConvertTo-Json -Compress
`.trim();

  const { stdout } = await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    encodePsCommand(psScript),
  ]);

  const raw = stdout.trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Send raw ZPL bytes to a Windows printer queue using winspool.Drv RAW mode (USB or shared).
 */
export async function sendToWindowsPrinter(zpl, printerName) {
  if (process.platform !== 'win32') {
    throw new Error('Windows RAW printing is only supported on Windows');
  }

  const tempFile = path.join(os.tmpdir(), `zpl-job-${Date.now()}-${process.pid}.zpl`);
  fs.writeFileSync(tempFile, zpl, 'utf8');

  const escapedPrinter = printerName.replace(/'/g, "''");
  const escapedPath = tempFile.replace(/'/g, "''");

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public class RawZplPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }

  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern int StartDocPrinter(IntPtr hPrinter, int level, [In] DOCINFOA di);

  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

  public static void SendFile(string printerName, string filePath) {
    byte[] bytes = File.ReadAllBytes(filePath);
    IntPtr hPrinter = IntPtr.Zero;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Failed to open printer: " + printerName);
    }
    try {
      DOCINFOA di = new DOCINFOA();
      di.pDocName = "Automated ZPL Barcode Batch";
      di.pDataType = "RAW";
      if (StartDocPrinter(hPrinter, 1, di) <= 0) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "StartDocPrinter failed");
      }
      try {
        if (!StartPagePrinter(hPrinter)) {
          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "StartPagePrinter failed");
        }
        try {
          IntPtr pUnmanaged = Marshal.AllocCoTaskMem(bytes.Length);
          try {
            Marshal.Copy(bytes, 0, pUnmanaged, bytes.Length);
            int written = 0;
            if (!WritePrinter(hPrinter, pUnmanaged, bytes.Length, out written) || written != bytes.Length) {
              throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "WritePrinter failed");
            }
          } finally {
            Marshal.FreeCoTaskMem(pUnmanaged);
          }
        } finally {
          EndPagePrinter(hPrinter);
        }
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@
[RawZplPrinter]::SendFile('${escapedPrinter}', '${escapedPath}')
`.trim();

  try {
    await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodePsCommand(psScript),
    ]);
  } finally {
    if (fs.existsSync(tempFile)) {
      fs.unlinkSync(tempFile);
    }
  }
}

export async function printZpl(zpl, target) {
  const parsed = parsePrinterTarget(target);
  if (parsed.type === 'tcp') {
    await sendToTcpPrinter(zpl, parsed.host, parsed.port);
    return;
  }
  await sendToWindowsPrinter(zpl, parsed.printerName);
}
