export const basename = (p: string, ext = ''): string => {
  const name = p.split(/[\\/]/).pop() ?? ''
  return ext && name.endsWith(ext) ? name.slice(0, -ext.length) : name
}
export const extname = (p: string): string => /[^.\\/](\.[^.\\/]*)$/.exec(p)?.[1] ?? ''
export const join = (...parts: string[]): string => parts.filter(Boolean).join('/')
export default { basename, extname, join }
