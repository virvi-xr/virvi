/** Moderation wording (LIV-34). */
import type { AssetAppeal } from './api'

/** Where the owner's appeal stands, in a sentence. */
export function appealLine(a: Pick<AssetAppeal, 'status' | 'response'>): string {
  if (a.status === 'open') return "You appealed. We'll email you when we've looked at it."
  if (a.status === 'restored') return 'Your appeal was accepted.'
  return `Your appeal was turned down${a.response ? `: ${a.response}` : '.'}`
}

const ACTION: Record<string, string> = {
  taken_down: 'Took down', dismissed: 'Dismissed a report on', restored: 'Restored', appeal_rejected: 'Turned down an appeal for',
  resolved: 'Resolved a Spaces report', reopened: 'Reopened a Spaces report',
  // LIV-163: community stream reviews
  community_stream_approve: 'Approved', community_stream_reject: 'Turned down', community_stream_changes: 'Asked for changes to',
  community_stream_suspend: 'Suspended', community_stream_approve_edit: 'Approved an edit to', community_stream_reject_edit: 'Turned down an edit to',
  community_stream_changes_edit: 'Sent back an edit to',
  // LIV-35: DMCA takedown & counter-notice decisions
  dmca_upheld: 'Upheld DMCA notice',
  dmca_dismissed: 'Dismissed DMCA notice',
  dmca_counter_forwarded: 'Forwarded DMCA counter-notice',
  dmca_counter_restored: 'Restored content after DMCA counter-notice',
  dmca_counter_rejected: 'Rejected DMCA counter-notice',
  account_suspended: 'Suspended account',
  // LIV-34: unified content reports (scenes, ads, auto-flagged media)
  report_dismiss: 'Dismissed report on',
  hide: 'Hid',
  remove: 'Removed',
  warn: 'Warned owner of',
}
/** One line of the admin Moderation log. */
export function logLine(l: { action: string; targetType: string; owner: string | null }): string {
  const what = ACTION[l.action] ?? l.action
  if (l.targetType === 'ar_report') return what
  if (l.targetType === 'community_stream') return `${what} ${l.owner ? `${l.owner}'s community stream` : 'a community stream'}`
  if (l.targetType === 'scene' || l.targetType === 'ad' || l.targetType === 'media') {
    const noun = l.targetType === 'media' ? 'media upload' : l.targetType
    return `${what} ${l.owner ? `${l.owner}'s ${noun}` : `a ${noun}`}`
  }
  if (l.targetType === 'dmca_notice' || l.targetType === 'dmca_counter_notice') return l.owner ? `${what} (${l.owner})` : what
  if (l.targetType === 'user') return l.owner ? `${what} (${l.owner})` : what
  return `${what} ${l.owner ? `${l.owner}'s model` : 'a model'}`
}
