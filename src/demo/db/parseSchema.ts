/** Turns prisma/schema.prisma into the small description the in-memory database needs. */
export type DefaultValue =
  { kind: 'autoincrement' | 'now' | 'uuid' } | { kind: 'literal'; value: string | number | boolean }

export interface FieldDef {
  name: string
  type: string
  list: boolean
  optional: boolean
  updatedAt: boolean
  default?: DefaultValue
  relation?: {
    model: string
    /** Column on this row and column on the other row that must match. */
    localField: string
    foreignField: string
    /** True when this model holds the foreign key. */
    owner: boolean
    onDelete?: string
  }
}

export interface ModelDef {
  name: string
  idField: string
  fields: Record<string, FieldDef>
  /** Every unique key, single or compound, as column lists. */
  uniques: string[][]
}

export type SchemaDef = Record<string, ModelDef>

const list = (text: string): string[] =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

function parseDefault(attrs: string, enums: Set<string>, type: string): DefaultValue | undefined {
  const m = /@default\(((?:[^()"]|"[^"]*"|\([^)]*\))*)\)/.exec(attrs)
  if (!m) return undefined
  const raw = m[1].trim()
  if (raw === 'autoincrement()') return { kind: 'autoincrement' }
  if (raw === 'now()') return { kind: 'now' }
  if (raw === 'uuid()') return { kind: 'uuid' }
  if (raw.startsWith('"')) return { kind: 'literal', value: JSON.parse(raw) as string }
  if (raw === 'true' || raw === 'false') return { kind: 'literal', value: raw === 'true' }
  if (enums.has(type)) return { kind: 'literal', value: raw }
  const n = Number(raw)
  if (Number.isNaN(n)) throw new Error(`Unsupported default in schema.prisma: ${raw}`)
  return { kind: 'literal', value: n }
}

export function parseSchema(source: string): SchemaDef {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const enums = new Set([...text.matchAll(/^enum (\w+)/gm)].map((m) => m[1]))
  const blocks = [...text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)]
  const modelNames = new Set(blocks.map((m) => m[1]))
  const schema: SchemaDef = {}

  for (const [, name, body] of blocks) {
    const model: ModelDef = { name, idField: '', fields: {}, uniques: [] }
    for (const line of body.split('\n').map((l) => l.replace(/\s\/\/.*$/, '').trim())) {
      if (!line) continue
      const compound = /^@@unique\(\[([^\]]+)\]/.exec(line)
      if (compound) model.uniques.push(list(compound[1]))
      if (line.startsWith('@@')) continue
      const m = /^(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/.exec(line)
      if (!m) throw new Error(`Cannot read schema.prisma line: ${line}`)
      const [, field, type, isList, optional, attrs] = m
      const def: FieldDef = {
        name: field,
        type,
        list: !!isList,
        optional: !!optional,
        updatedAt: attrs.includes('@updatedAt'),
        default: parseDefault(attrs, enums, type)
      }
      if (/@id\b/.test(attrs)) model.idField = field
      if (/@id\b|@unique\b/.test(attrs)) model.uniques.push([field])
      if (modelNames.has(type)) {
        const rel =
          /@relation\(fields: \[(\w+)\], references: \[(\w+)\](?:, onDelete: (\w+))?/.exec(attrs)
        def.relation = {
          model: type,
          localField: rel?.[1] ?? '',
          foreignField: rel?.[2] ?? '',
          owner: !!rel,
          onDelete: rel?.[3]
        }
      }
      model.fields[field] = def
    }
    schema[name] = model
  }

  // The side without the foreign key mirrors the side that has it.
  for (const model of Object.values(schema)) {
    for (const field of Object.values(model.fields)) {
      if (!field.relation || field.relation.owner) continue
      const other = Object.values(schema[field.relation.model].fields).find(
        (f) => f.relation?.owner && f.relation.model === model.name
      )
      if (!other?.relation) throw new Error(`No opposite relation for ${model.name}.${field.name}`)
      field.relation.localField = other.relation.foreignField
      field.relation.foreignField = other.relation.localField
    }
  }
  return schema
}
