export async function verifyBackupFolder(): Promise<{
  ok: boolean
  filesChecked: number
  message: string
}> {
  return { ok: true, filesChecked: 0, message: 'Demo: nothing was backed up, so nothing to check.' }
}
