import type { SendTestReportEmailResult } from '../../shared/reportEmail'
export async function sendReportDigestNow(): Promise<SendTestReportEmailResult> {
  return { ok: false, message: 'Demo: no emails are sent. This works in the installed app.' }
}
