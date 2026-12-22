/**
 * Files in the demo: anything the visitor picks is read in this tab only, and anything the app
 * "saves" becomes a normal browser download. Nothing is uploaded.
 */
import { DemoBuffer } from './buffer'
import { basename } from './path'

const files = new Map<string, DemoBuffer>()

export async function addPickedFile(file: File): Promise<string> {
  const path = `/demo/${file.name}`
  files.set(path, DemoBuffer.make(await file.arrayBuffer()))
  return path
}

function read(path: string): DemoBuffer {
  const file = files.get(path)
  if (!file) throw new Error('Demo: that file is not available in the browser.')
  return file
}

export function readFileSync(path: string, encoding?: 'utf8' | 'utf-8'): DemoBuffer | string {
  return encoding ? read(path).toString(encoding) : read(path)
}

export function writeFileSync(path: string, data: string | Uint8Array<ArrayBuffer>): void {
  if (data.length === 0) return // a PDF, which the demo shows on screen instead
  const url = URL.createObjectURL(new Blob([data]))
  const link = document.createElement('a')
  link.href = url
  link.download = basename(path)
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export const existsSync = (path: string): boolean => files.has(path)
export const mkdirSync = (): void => undefined
export const statSync = (path: string): { size: number } => ({ size: read(path).length })
export function createReadStream(): never {
  throw new Error('Demo: importing a McKesson file is available in the installed app.')
}

// fs/promises
export const readFile = async (path: string, encoding?: 'utf8'): Promise<DemoBuffer | string> =>
  readFileSync(path, encoding)
export const writeFile = async (
  path: string,
  data: string | Uint8Array<ArrayBuffer>
): Promise<void> => writeFileSync(path, data)
