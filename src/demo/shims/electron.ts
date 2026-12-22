/**
 * Stands in for `electron` in the demo build. ipcRenderer.invoke calls the ipcMain handler in the
 * same page, copying arguments and results the way real IPC does.
 */
import { demoUi } from '../ui/demoUi'
import { DemoBuffer } from './buffer'
import { addPickedFile } from './fs'
import { basename } from './path'

type Listener = (event: unknown, ...args: unknown[]) => unknown

const handlers = new Map<string, Listener>()
const listeners = new Map<string, Set<Listener>>()

function emit(channel: string, ...args: unknown[]): void {
  const copy = structuredClone(args)
  listeners.get(channel)?.forEach((l) => l({}, ...copy))
}

export const ipcMain = {
  handle: (channel: string, listener: Listener): void => void handlers.set(channel, listener),
  on: (channel: string, listener: Listener): void => void handlers.set(channel, listener)
}

const mainWindow = {
  isDestroyed: () => false,
  webContents: { send: emit }
}
export const BrowserWindow = {
  getAllWindows: () => [mainWindow],
  getFocusedWindow: () => mainWindow,
  fromWebContents: () => mainWindow
}

export const ipcRenderer = {
  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`Demo: "${channel}" is not available here.`)
    return structuredClone(
      await handler({ sender: mainWindow.webContents }, ...structuredClone(args))
    )
  },
  send(channel: string, ...args: unknown[]): void {
    void handlers.get(channel)?.({ sender: mainWindow.webContents }, ...structuredClone(args))
  },
  on(channel: string, listener: Listener): void {
    if (!listeners.has(channel)) listeners.set(channel, new Set())
    listeners.get(channel)!.add(listener)
  },
  removeListener: (channel: string, listener: Listener): void =>
    void listeners.get(channel)?.delete(listener),
  off: (channel: string, listener: Listener): void => void listeners.get(channel)?.delete(listener)
}

export const contextBridge = {
  exposeInMainWorld: (name: string, api: unknown): void => {
    ;(window as unknown as Record<string, unknown>)[name] = api
  }
}

interface OpenOptions {
  properties?: string[]
  filters?: { extensions: string[] }[]
}

export const dialog = {
  async showOpenDialog(
    first: OpenOptions | typeof mainWindow,
    second?: OpenOptions
  ): Promise<{ canceled: boolean; filePaths: string[] }> {
    const options = second ?? (first as OpenOptions)
    if (options.properties?.includes('openDirectory')) {
      demoUi.toast('Demo: choosing a folder works in the installed app.')
      return { canceled: true, filePaths: [] }
    }
    const extensions = (options.filters ?? []).flatMap((f) => f.extensions).filter((e) => e !== '*')
    const file = await new Promise<File | null>((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = extensions.map((e) => `.${e}`).join(',')
      input.onchange = () => resolve(input.files?.[0] ?? null)
      input.oncancel = () => resolve(null)
      input.click()
    })
    return file
      ? { canceled: false, filePaths: [await addPickedFile(file)] }
      : { canceled: true, filePaths: [] }
  },
  async showSaveDialog(
    first: { defaultPath?: string } | typeof mainWindow,
    second?: { defaultPath?: string }
  ): Promise<{ canceled: boolean; filePath: string }> {
    const name = basename((second ?? (first as { defaultPath?: string })).defaultPath ?? 'demo.txt')
    return { canceled: false, filePath: name }
  }
}

export const shell = {
  async openExternal(url: string): Promise<void> {
    window.open(url, '_blank', 'noopener')
  },
  async openPath(): Promise<string> {
    return 'Demo: folders open in the installed app.'
  }
}

export const screen = {
  getAllDisplays: () => [{ id: 1 }],
  getPrimaryDisplay: () => ({ id: 1 })
}

export const app = {
  isPackaged: false,
  getVersion: () => __DEMO_VERSION__,
  getPath: () => '/demo',
  getAppPath: () => '/demo'
}

/** Values stay in this tab's memory, so there is nothing to protect. */
export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => DemoBuffer.make(text),
  decryptString: (bytes: DemoBuffer) => bytes.toString()
}
