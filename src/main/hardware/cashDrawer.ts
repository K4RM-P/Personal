/**
 * Cash drawer kick.
 *
 * Most pharmacy drawers plug into the receipt printer's RJ11/RJ12 "DK" port and open when the
 * printer receives a short pulse command. openDrawer() sends it over whichever transport matches
 * the configured printer, never throws, and records every attempt (DrawerEvent table + log).
 *
 * NOTE: some Windows drivers (Star TSP100/TSP143 in particular) print raster only and ignore raw
 * commands. Those drivers have their own "Open cash drawer" option in Printing Preferences; if the
 * Test button does nothing, use that option (see DRAWER_DRIVER_TIP in shared/drawer.ts).
 */
import { execFile } from 'node:child_process'
import * as net from 'node:net'
import type { PrismaClient } from '@prisma/client'
import { BrowserWindow } from 'electron'
import { IPC } from '../../shared/channels'
import {
  buildDrawerBytes,
  type DrawerConfig,
  type DrawerReason,
  type DrawerResult
} from '../../shared/drawer'
import type { PrinterConfig } from '../../shared/types'
import { getDrawerConfig, getPrinterConfig } from '../db/queries/settingsQueries'
import { log } from '../logging/logger'
import { isPracticeMode } from '../practice/practice'

export const NETWORK_TIMEOUT_MS = 3000
export const SPOOLER_TIMEOUT_MS = 5000

export interface DrawerContext {
  db: PrismaClient
  userId?: number | null
  /** Sale or refund id. */
  referenceId?: string | null
  note?: string | null
  /** Show the cashier a toast when an automatic open fails. Default true except for tests and no-sale. */
  announceFailure?: boolean
  /** Try different settings without saving them (the wizard's "Try pin 5"). */
  override?: Partial<DrawerConfig>
}

// ── PowerShell scripts ──────────────────────────────────────────────────────
// Both scripts are fixed text. The printer name, port and bytes reach them only through
// environment variables, so nothing a user typed is ever part of the code that runs.

const RAW_PRINT_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class VantisRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool StartDocPrinter(IntPtr handle, int level, [In] DOCINFO info);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr handle, byte[] bytes, int count, out int written);

  public static string Send(string printer, byte[] bytes) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "Could not open the printer (Windows error " + Marshal.GetLastWin32Error() + ").";
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = "Vantis cash drawer";
      di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) return "Could not start the print job (Windows error " + Marshal.GetLastWin32Error() + ").";
      try {
        if (!StartPagePrinter(h)) return "Could not start the page (Windows error " + Marshal.GetLastWin32Error() + ").";
        int written;
        bool ok = WritePrinter(h, bytes, bytes.Length, out written);
        EndPagePrinter(h);
        if (!ok || written != bytes.Length) return "Could not send the command (Windows error " + Marshal.GetLastWin32Error() + ").";
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
    return "";
  }
}
'@
$name = $env:VANTIS_DRAWER_PRINTER
if ([string]::IsNullOrEmpty($name)) {
  $default = Get-CimInstance Win32_Printer | Where-Object { $_.Default } | Select-Object -First 1
  if ($default) { $name = $default.Name }
}
if ([string]::IsNullOrEmpty($name)) { [Console]::Error.WriteLine('No printer is selected.'); exit 2 }
$bytes = [Convert]::FromBase64String($env:VANTIS_DRAWER_BYTES)
$result = [VantisRawPrinter]::Send($name, $bytes)
if ($result) { [Console]::Error.WriteLine($result); exit 1 }
`

const SERIAL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$port = New-Object System.IO.Ports.SerialPort $env:VANTIS_DRAWER_PORT, ([int]$env:VANTIS_DRAWER_BAUD), 'None', 8, 'One'
$port.WriteTimeout = 3000
$bytes = [Convert]::FromBase64String($env:VANTIS_DRAWER_BYTES)
$port.Open()
try { $port.Write($bytes, 0, $bytes.Length); Start-Sleep -Milliseconds 150 } finally { $port.Close() }
`

export interface PowerShellCall {
  file: string
  args: string[]
  env: Record<string, string>
}

function powershellCall(script: string, env: Record<string, string>): PowerShellCall {
  return {
    file: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')
    ],
    env
  }
}

/** Raw bytes to a Windows printer through the spooler. The name travels only in the environment. */
export function buildSpoolerCall(printerName: string, bytes: Uint8Array): PowerShellCall {
  return powershellCall(RAW_PRINT_SCRIPT, {
    VANTIS_DRAWER_PRINTER: printerName,
    VANTIS_DRAWER_BYTES: Buffer.from(bytes).toString('base64')
  })
}

export function buildSerialCall(port: string, baud: number, bytes: Uint8Array): PowerShellCall {
  return powershellCall(SERIAL_SCRIPT, {
    VANTIS_DRAWER_PORT: port,
    VANTIS_DRAWER_BAUD: String(baud),
    VANTIS_DRAWER_BYTES: Buffer.from(bytes).toString('base64')
  })
}

// ── Transports ──────────────────────────────────────────────────────────────

type Runner = (call: PowerShellCall, timeoutMs: number) => Promise<void>

const defaultRunner: Runner = (call, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      call.file,
      call.args,
      { env: { ...process.env, ...call.env }, timeout: timeoutMs, windowsHide: true },
      (err, _out, stderr) => {
        if (!err) return resolve()
        const detail = String(stderr || '').trim()
        if ((err as NodeJS.ErrnoException & { killed?: boolean }).killed)
          return reject(new Error('Windows took too long to answer.'))
        reject(new Error(detail || err.message))
      }
    )
  })

let runner: Runner = defaultRunner
/** Tests replace the process runner so no PowerShell is needed. */
export function setPowerShellRunnerForTests(r: Runner | null): void {
  runner = r ?? defaultRunner
}
let platformOverride: NodeJS.Platform | null = null
export function setPlatformForTests(p: NodeJS.Platform | null): void {
  platformOverride = p
}
const platform = (): NodeJS.Platform => platformOverride ?? process.platform

export function sendToNetwork(
  host: string,
  port: number,
  bytes: Uint8Array,
  timeoutMs = NETWORK_TIMEOUT_MS
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket()
    let settled = false
    const finish = (err?: Error): void => {
      if (settled) return
      settled = true
      socket.destroy()
      if (err) reject(err)
      else resolve()
    }
    socket.setTimeout(timeoutMs, () => finish(new Error('The printer did not answer in time.')))
    socket.once('error', (e) => finish(new Error(`Could not reach the printer (${e.message}).`)))
    socket.connect(port, host, () => {
      socket.end(Buffer.from(bytes), () => finish())
    })
  })
}

function describeTransport(config: DrawerConfig, printer: PrinterConfig): string {
  if (config.connection === 'serial') return `serial ${config.serialPort} @${config.baudRate}`
  if (config.connection !== 'printer') return 'none'
  if (printer.type === 'NETWORK')
    return `network ${printer.ipAddress ?? '?'}:${printer.port ?? 9100}`
  if (printer.type === 'SYSTEM') return `spooler "${printer.deviceName || 'default printer'}"`
  return `printer type ${printer.type}`
}

// ── Public API ──────────────────────────────────────────────────────────────

/** Send the kick. Never throws. */
export async function openDrawer(
  reason: DrawerReason,
  context: DrawerContext
): Promise<DrawerResult> {
  let transport = 'unknown'
  let result: DrawerResult
  try {
    // Practice sales never touch real hardware. The Test button still works.
    if (reason !== 'test' && isPracticeMode()) {
      return { ok: false, message: 'Practice mode: the drawer stays shut.' }
    }
    const config = { ...(await getDrawerConfig(context.db)), ...context.override }
    const printer = await getPrinterConfig(context.db)
    transport = describeTransport(config, printer)
    result = await send(config, printer)
  } catch (err) {
    result = {
      ok: false,
      message: err instanceof Error ? err.message : 'Could not open the drawer.'
    }
  }
  await record(reason, context, transport, result)
  if (!result.ok && context.announceFailure !== false && result.message !== NO_DRAWER)
    notifyFailure()
  return result
}

const NO_DRAWER = 'No drawer connected.'

async function send(config: DrawerConfig, printer: PrinterConfig): Promise<DrawerResult> {
  if (config.connection === 'none') return { ok: false, message: NO_DRAWER }
  const bytes = buildDrawerBytes(config) // custom hex errors surface here as plain messages

  if (config.connection === 'serial') {
    if (platform() !== 'win32')
      return { ok: false, message: 'Serial drawers work on Windows only.' }
    try {
      await runner(buildSerialCall(config.serialPort, config.baudRate, bytes), SPOOLER_TIMEOUT_MS)
      return { ok: true, message: `Opened through ${config.serialPort}.` }
    } catch (err) {
      return {
        ok: false,
        message: `Could not open ${config.serialPort}: ${(err as Error).message}`
      }
    }
  }

  if (printer.type === 'NETWORK') {
    if (!printer.ipAddress) return { ok: false, message: 'Enter the printer address first.' }
    try {
      await sendToNetwork(printer.ipAddress, printer.port || 9100, bytes)
      return { ok: true, message: 'Drawer command sent to the printer.' }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  }
  if (printer.type === 'SYSTEM') {
    if (platform() !== 'win32')
      return {
        ok: false,
        message: 'Opening the drawer through an installed printer works on Windows only.'
      }
    try {
      await runner(buildSpoolerCall(printer.deviceName ?? '', bytes), SPOOLER_TIMEOUT_MS)
      return { ok: true, message: 'Drawer command sent to the printer driver.' }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  }
  return { ok: false, message: NO_DRAWER }
}

async function record(
  reason: DrawerReason,
  context: DrawerContext,
  transport: string,
  result: DrawerResult
): Promise<void> {
  log(result.ok ? 'DRAWER' : 'ERROR', {
    drawer: reason,
    transport,
    ok: result.ok,
    message: result.message,
    userId: context.userId ?? null,
    referenceId: context.referenceId ?? null
  })
  try {
    await context.db.drawerEvent.create({
      data: {
        reason,
        userId: context.userId ?? null,
        referenceId: context.referenceId ?? null,
        note: context.note ?? null,
        transport,
        ok: result.ok,
        message: result.message.slice(0, 500)
      }
    })
  } catch {
    // The audit write must never break a sale.
  }
}

function notifyFailure(): void {
  try {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send(IPC.DRAWER_FAILED, {
        message: "Couldn't open the cash drawer. Use the drawer key."
      })
  } catch {
    // no window (tests, shutdown)
  }
}

/** Fire and forget: the caller continues at once, whatever the drawer does. */
export function openDrawerInBackground(reason: DrawerReason, context: DrawerContext): void {
  void openDrawer(reason, context).catch(() => undefined)
}
