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
 * Extract clean human-readable error text from PowerShell CLIXML or plain stderr,
 * stripping progress XML records, -EncodedCommand Base64 lines, and stack noise.
 */
export function formatPowerShellError(stderr, fallbackMessage = 'Windows PowerShell command failed') {
  const rawStderr = String(stderr || '');
  let extracted = '';

  if (rawStderr.includes('#< CLIXML') || rawStderr.includes('<Objs ')) {
    const errorMatches = [];
    const errorTagRe = /<S\s+S="Error">([\s\S]*?)<\/S>/gi;
    let match;
    while ((match = errorTagRe.exec(rawStderr)) !== null) {
      errorMatches.push(match[1]);
    }
    if (errorMatches.length > 0) {
      extracted = errorMatches.join('');
    }
  }

  if (!extracted) {
    extracted = rawStderr
      .replace(/#< CLIXML[\s\S]*?<\/Objs>/gi, ' ')
      .replace(/#< CLIXML/gi, ' ');
  }

  extracted = extracted
    .replace(/_x000D__x000A_/gi, '\n')
    .replace(/_x000A_/gi, '\n')
    .replace(/_x000D_/gi, '\n')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");

  extracted = extracted
    .replace(/\r?\nAt line:\d+[\s\S]*/i, '')
    .replace(/\r?\n\s*\+\s*(?:CategoryInfo|FullyQualifiedErrorId)[\s\S]*/i, '')
    .replace(/^At line:\d+.*$/gim, '');

  const cleaned = extracted
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned) {
    return cleaned;
  }

  const cleanFallback = String(fallbackMessage || '')
    .replace(/Command failed:\s*powershell(?:\.exe)?[\s\S]*?(?=\r?\n|$)/i, '')
    .trim();
  return cleanFallback || 'Windows PowerShell command failed';
}

export async function runPowerShell(psScript) {
  const fullScript = `$ProgressPreference = 'SilentlyContinue'\n${psScript}\nexit 0`;
  try {
    return await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodePsCommand(fullScript),
    ]);
  } catch (err) {
    throw new Error(formatPowerShellError(err.stderr, err.message), { cause: err });
  }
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

  const { stdout } = await runPowerShell(psScript);

  const raw = stdout.trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Inspect Windows Print Spooler & USB port health before sending a raw ZPL batch.
 * Prevents silently piling jobs into a stalled queue or marking rows Printed when USB001 is wedged.
 */
export async function checkWindowsPrinterReady(printerName) {
  if (process.platform !== 'win32') {
    throw new Error('Windows printer health check is only supported on Windows');
  }

  const escapedPrinter = printerName.replace(/'/g, "''");
  const psScript = `
$ErrorActionPreference = 'Stop'
$printer = Get-Printer -Name '${escapedPrinter}' -ErrorAction SilentlyContinue
if (-not $printer) {
  throw "Printer '${escapedPrinter}' not found in Windows. Run list-printers.cmd to check installed printers."
}
if ($printer.WorkOffline -eq $true) {
  throw "Printer '${escapedPrinter}' is set to Work Offline in Windows."
}
$wmiPrinter = Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq '${escapedPrinter}' } | Select-Object -First 1
if ($wmiPrinter -and $wmiPrinter.WorkOffline -eq $true) {
  throw "Printer '${escapedPrinter}' is Offline in Windows (WorkOffline=True). Check USB cable and printer power, then retry."
}
$statusText = [string]$printer.PrinterStatus
if ($statusText -match 'Offline|Error|Paused|PaperOut|NoToner|DoorOpen|PaperJam') {
  throw "Printer '${escapedPrinter}' status is $statusText. Check printer screen/power/ribbon and retry."
}
$portName = [string]$printer.PortName
if ($portName -like 'USB*') {
  $port = Get-PrinterPort -Name $portName -ErrorAction SilentlyContinue
  if ($port -and [string]$port.Description -eq 'UnknownPrinter') {
    throw "Printer '${escapedPrinter}' on $portName is unresponsive (Windows reports UnknownPrinter / No Printer Attached). Clear stuck jobs (clear-printer-queue.cmd), unplug and replug the Zebra USB cable (or power-cycle the printer), then retry."
  }
  $pnpMatches = @(Get-PnpDevice -Class Printer -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -eq '${escapedPrinter}' })
  if ($pnpMatches.Count -gt 0) {
    $anyPresentOk = @($pnpMatches | Where-Object { $_.Present -eq $true -and $_.Status -eq 'OK' })
    if ($anyPresentOk.Count -eq 0) {
      throw "Printer '${escapedPrinter}' USB device is not currently connected/online in Windows Plug and Play (Present=$($pnpMatches[0].Present), Status=$($pnpMatches[0].Status)). Check USB cable & power, run clear-printer-queue.cmd if needed, then retry."
    }
  }
}
$stuck = @(Get-PrintJob -PrinterName '${escapedPrinter}' -ErrorAction SilentlyContinue | Where-Object {
  [string]$_.JobStatus -match 'Error|Offline|Blocked|PaperOut|UserIntervention' -or (
    [string]$_.JobStatus -match 'Printing|Retained' -and $_.SubmittedTime -and ((Get-Date) - $_.SubmittedTime).TotalSeconds -ge 120
  )
})
if ($stuck.Count -gt 0) {
  $ids = ($stuck | ForEach-Object { "$($_.Id) ($($_.JobStatus))" }) -join ', '
  throw "Printer '${escapedPrinter}' has stalled print job(s): $ids. Run clear-printer-queue.cmd, power-cycle/replug USB if needed, then retry."
}
`.trim();

  await runPowerShell(psScript);
}

/**
 * Clear all queued/stalled print jobs for the configured Windows printer.
 */
export async function clearWindowsPrinterQueue(printerName) {
  if (process.platform !== 'win32') {
    throw new Error('clearWindowsPrinterQueue is only supported on Windows');
  }

  const escapedPrinter = printerName.replace(/'/g, "''");
  const psScript = `
$ErrorActionPreference = 'Stop'
$jobs = @(Get-PrintJob -PrinterName '${escapedPrinter}' -ErrorAction SilentlyContinue)
$count = $jobs.Count
if ($count -gt 0) {
  $jobs | Remove-PrintJob
}
[PSCustomObject]@{ cleared = $count } | ConvertTo-Json -Compress
`.trim();

  const { stdout } = await runPowerShell(psScript);
  const parsed = JSON.parse(stdout.trim() || '{"cleared":0}');
  return { cleared: Number(parsed.cleared) || 0 };
}

/**
 * Send raw ZPL bytes to a Windows printer queue using winspool.Drv RAW mode (USB or shared).
 * Streams in 16 KB chunks so large 600 DPI graphic batches never stall the Zebra USB buffer.
 */
export async function sendToWindowsPrinter(zpl, printerName) {
  if (process.platform !== 'win32') {
    throw new Error('Windows RAW printing is only supported on Windows');
  }

  await checkWindowsPrinterReady(printerName);

  const tempFile = path.join(os.tmpdir(), `zpl-job-${Date.now()}-${process.pid}.zpl`);
  fs.writeFileSync(tempFile, zpl, 'utf8');

  const escapedPrinter = printerName.replace(/'/g, "''");
  const escapedPath = tempFile.replace(/'/g, "''");
  const labelCount = (zpl.match(/\^XA/g) || []).length || 1;
  const pollTimeoutSec = Math.min(
    300,
    Math.max(45, labelCount * 3 + Math.ceil(Buffer.byteLength(zpl, 'utf8') / 8192)),
  );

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

  public static int SendFile(string printerName, string filePath) {
    byte[] bytes = File.ReadAllBytes(filePath);
    IntPtr hPrinter = IntPtr.Zero;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Failed to open printer: " + printerName);
    }
    int jobId = 0;
    try {
      DOCINFOA di = new DOCINFOA();
      di.pDocName = "Automated ZPL Barcode Batch";
      di.pDataType = "RAW";
      jobId = StartDocPrinter(hPrinter, 1, di);
      if (jobId <= 0) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "StartDocPrinter failed");
      }
      try {
        if (!StartPagePrinter(hPrinter)) {
          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "StartPagePrinter failed");
        }
        try {
          const int chunkSize = 16384;
          IntPtr pUnmanaged = Marshal.AllocCoTaskMem(chunkSize);
          try {
            int offset = 0;
            while (offset < bytes.Length) {
              int count = Math.Min(chunkSize, bytes.Length - offset);
              Marshal.Copy(bytes, offset, pUnmanaged, count);
              int written = 0;
              if (!WritePrinter(hPrinter, pUnmanaged, count, out written) || written != count) {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "WritePrinter failed at byte offset " + offset);
              }
              offset += count;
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
    return jobId;
  }
}
"@
$jobId = [RawZplPrinter]::SendFile('${escapedPrinter}', '${escapedPath}')
$printerObj = Get-Printer -Name '${escapedPrinter}' -ErrorAction SilentlyContinue
$portName = if ($printerObj) { [string]$printerObj.PortName } else { '' }
$deadline = (Get-Date).AddSeconds(${pollTimeoutSec})
$pollTick = 0

while ($true) {
  $job = Get-PrintJob -PrinterName '${escapedPrinter}' -ErrorAction SilentlyContinue | Where-Object { $_.Id -eq $jobId } | Select-Object -First 1
  if (-not $job) {
    break
  }

  $jStatus = [string]$job.JobStatus
  if ($jStatus -match '\b(Printed|Complete)\b' -and $jStatus -notmatch 'Printing|Spooling|Error|Offline|Paused|Blocked') {
    break
  }

  if ($jStatus -match 'Error|Offline|Paused|Blocked|PaperOut|UserIntervention') {
    Remove-PrintJob -PrinterName '${escapedPrinter}' -ID $jobId -ErrorAction SilentlyContinue
    throw "Print job $jobId on '${escapedPrinter}' failed in Windows Spooler ($jStatus). Rows were NOT marked Printed."
  }

  if ($portName -like 'USB*' -and ($pollTick % 5 -eq 0)) {
    $port = Get-PrinterPort -Name $portName -ErrorAction SilentlyContinue
    if ($port -and [string]$port.Description -eq 'UnknownPrinter') {
      Remove-PrintJob -PrinterName '${escapedPrinter}' -ID $jobId -ErrorAction SilentlyContinue
      throw "Printer '${escapedPrinter}' on $portName became unresponsive (UnknownPrinter / No Printer Attached) while sending job $jobId. Rows were NOT marked Printed."
    }
    $wmiPrinter = Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq '${escapedPrinter}' } | Select-Object -First 1
    if ($wmiPrinter -and $wmiPrinter.WorkOffline -eq $true) {
      Remove-PrintJob -PrinterName '${escapedPrinter}' -ID $jobId -ErrorAction SilentlyContinue
      throw "Printer '${escapedPrinter}' went Offline (WorkOffline=True) while sending job $jobId. Rows were NOT marked Printed."
    }
  }

  if ((Get-Date) -ge $deadline) {
    Remove-PrintJob -PrinterName '${escapedPrinter}' -ID $jobId -ErrorAction SilentlyContinue
    throw "Print job $jobId on '${escapedPrinter}' did not complete within ${pollTimeoutSec}s (last status: $jStatus). Rows were NOT marked Printed."
  }

  $pollTick++
  Start-Sleep -Milliseconds 400
}
Write-Output "PRINT_CONFIRMED:$jobId"
`.trim();

  try {
    const { stdout } = await runPowerShell(psScript);
    if (!/PRINT_CONFIRMED:\d+/.test(stdout || '')) {
      throw new Error(
        `Print job on '${printerName}' did not return completion confirmation. Rows were NOT marked Printed.`,
      );
    }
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
