import type { RunReportCsvExportResult } from '../../shared/reportCsvExport'
export async function runReportCsvExportNow(): Promise<RunReportCsvExportResult> {
  return {
    ok: false,
    message: 'Demo: scheduled exports to a folder work in the installed app.'
  }
}
