/**
 * What went wrong, for a log line. drizzle wraps a failed query: its own message is the SQL and the values sent
 * ("Failed query: … params: …"), and the database's reason is on `cause`. This gives the reason, and keeps the
 * values (which may be someone's data) out of the log.
 */
export function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = (err as { cause?: unknown }).cause
  return err.message.startsWith('Failed query:') && cause instanceof Error ? cause.message : err.message
}
