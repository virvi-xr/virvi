import type { AdminAppLaunchSignup } from '@virvixr/shared'

/** One CSV cell: a leading = + - @ gets a ' so a spreadsheet never runs it; commas, quotes and line breaks are quoted. */
function cell(value: string): string {
  let s = value
  if (/^[=+\-@]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** The AR launch list as CSV, built in the browser. */
export function appLaunchCsv(signups: AdminAppLaunchSignup[]): string {
  const rows = [['Email', 'Apps', 'Signed up', 'Updated'], ...signups.map((s) => [s.email, s.apps.join(' '), s.createdAt, s.updatedAt])]
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}
