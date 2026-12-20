import type { PrismaClient } from '@prisma/client'
import { decryptSecret, encryptSecret } from '../payment/credentialStore'

/**
 * Supplier secrets (FTP/API credentials, account numbers, the pharmacist licence number)
 * are encrypted with Electron safeStorage before they touch SQLite, and are never returned
 * to the renderer (it only learns whether one is set). Never log them.
 */
export interface SecretCodec {
  encrypt(plain: string): string
  decrypt(enc: string): string
}
let codec: SecretCodec = { encrypt: encryptSecret, decrypt: decryptSecret }
/** Tests only. */
export function setSecretCodec(c: SecretCodec): void {
  codec = c
}

export const SECRET_NAMES = ['accountNumber', 'password', 'apiKey', 'licenceNumber'] as const
export type SecretName = (typeof SECRET_NAMES)[number]

const key = (supplierId: number, name: string): string => `ordering.secret.${supplierId}.${name}`

export async function setSupplierSecret(
  db: PrismaClient,
  supplierId: number,
  name: SecretName,
  value: string
): Promise<void> {
  if (!SECRET_NAMES.includes(name)) throw new Error('Unknown secret')
  if (!value) {
    await db.setting.deleteMany({ where: { key: key(supplierId, name) } })
    return
  }
  const enc = codec.encrypt(value)
  await db.setting.upsert({
    where: { key: key(supplierId, name) },
    update: { value: enc },
    create: { key: key(supplierId, name), value: enc }
  })
}

export async function hasSupplierSecret(
  db: PrismaClient,
  supplierId: number,
  name: SecretName
): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key: key(supplierId, name) } })
  return !!row?.value
}

export async function getSupplierSecret(
  db: PrismaClient,
  supplierId: number,
  name: SecretName
): Promise<string> {
  const row = await db.setting.findUnique({ where: { key: key(supplierId, name) } })
  return row?.value ? codec.decrypt(row.value) : ''
}
