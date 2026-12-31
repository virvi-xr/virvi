import nodemailer from 'nodemailer'
import { config } from '../config.js'
import { dashboardUrl } from '../http/dashboard-url.js'
import { EMAIL_MESSAGES, interpolate, resolveEmailLocale, wrapEmailHtml } from './email-i18n.js'

let transporter: ReturnType<typeof nodemailer.createTransport> | null = null

function getTransporter() {
  if (transporter) return transporter
  if (!config.smtpHost) return null
  transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
  })
  return transporter
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const safeHeader = (s: string) => s.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 200)
const assertHttpLink = (link: string) => {
  if (!/^https?:\/\/[^\s\x00-\x1f\x7f]+$/i.test(link)) {
    throw new Error('Email link must be an http(s) URL')
  }
  return link
}

export async function sendEmail(to: string, subject: string, html: string) {
  if (typeof to !== 'string' || !to.trim() || /[\r\n\x00-\x1f\x7f]/.test(to)) {
    throw new Error('Invalid recipient email address')
  }
  const cleanTo = to.trim()
  const cleanSubject = safeHeader(subject)
  const t = getTransporter()
  if (!t) {
    console.log(`[virvi-email] SMTP not configured, skipping email to ${cleanTo}: ${cleanSubject}`)
    return false
  }
  await t.sendMail({ from: config.emailFrom, to: cleanTo, subject: cleanSubject, html })
  return true
}

export function buildDesignInviteEmail(designName: string, inviterName: string, link: string, locale?: string | null) {
  const safeLink = assertHttpLink(link)
  const loc = resolveEmailLocale(locale)
  const m = EMAIL_MESSAGES[loc]
  const subject = interpolate(m.designInviteSubject, { inviterName, designName })
  const body = interpolate(m.designInviteBody, {
    inviterName: escapeHtml(inviterName),
    designName: escapeHtml(designName),
  })
  const html = wrapEmailHtml(loc, `
    <h2>${escapeHtml(m.designInviteHeading)}</h2>
    <p>${body}</p>
    <p><a href="${escapeHtml(safeLink)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">${escapeHtml(m.designInviteCta)}</a></p>
    <p style="color:#666;font-size:12px">${escapeHtml(m.designInviteFooter)}</p>
  `)
  return { locale: loc, subject, html }
}

/** An invite to a Design Studio design (LIV-159); the link opens the invite page, which offers sign-up first. */
export async function sendDesignInviteEmail(to: string, designName: string, inviterName: string, link: string, locale?: string | null) {
  const { subject, html } = buildDesignInviteEmail(designName, inviterName, link, locale)
  return sendEmail(to, subject, html)
}

export function buildPasswordResetEmail(token: string, locale?: string | null) {
  const resetUrl = dashboardUrl(`/auth/reset-password?token=${encodeURIComponent(token)}`)
  const loc = resolveEmailLocale(locale)
  const m = EMAIL_MESSAGES[loc]
  const html = wrapEmailHtml(loc, `
    <h2>${escapeHtml(m.resetHeading)}</h2>
    <p>${escapeHtml(m.resetBody)}</p>
    <p><a href="${escapeHtml(resetUrl)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">${escapeHtml(m.resetCta)}</a></p>
    <p style="color:#666;font-size:12px">${escapeHtml(m.resetFooter)}</p>
  `)
  return { locale: loc, subject: m.resetSubject, html }
}

export async function sendPasswordResetEmail(to: string, token: string, locale?: string | null) {
  const { subject, html } = buildPasswordResetEmail(token, locale)
  return sendEmail(to, subject, html)
}

export function buildOrgInviteEmail(orgName: string, inviterName: string, token: string, locale?: string | null) {
  const inviteUrl = dashboardUrl(`/auth/invite?token=${encodeURIComponent(token)}`)
  const loc = resolveEmailLocale(locale)
  const m = EMAIL_MESSAGES[loc]
  const subject = interpolate(m.orgInviteSubject, { orgName })
  const heading = interpolate(m.orgInviteHeading, { orgName: escapeHtml(orgName) })
  const body = interpolate(m.orgInviteBody, { inviterName: escapeHtml(inviterName) })
  const html = wrapEmailHtml(loc, `
    <h2>${heading}</h2>
    <p>${body}</p>
    <p><a href="${escapeHtml(inviteUrl)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">${escapeHtml(m.orgInviteCta)}</a></p>
    <p style="color:#666;font-size:12px">${escapeHtml(m.orgInviteFooter)}</p>
  `)
  return { locale: loc, subject, html }
}

export async function sendOrgInviteEmail(to: string, orgName: string, inviterName: string, token: string, locale?: string | null) {
  const { subject, html } = buildOrgInviteEmail(orgName, inviterName, token, locale)
  return sendEmail(to, subject, html)
}

export function buildVerifyEmail(link: string, locale?: string | null) {
  const safeLink = assertHttpLink(link)
  const loc = resolveEmailLocale(locale)
  const m = EMAIL_MESSAGES[loc]
  const html = wrapEmailHtml(loc, `
    <h2>${escapeHtml(m.verifyHeading)}</h2>
    <p>${escapeHtml(m.verifyBody)}</p>
    <p><a href="${escapeHtml(safeLink)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">${escapeHtml(m.verifyCta)}</a></p>
    <p style="color:#666;font-size:12px">${escapeHtml(m.verifyFooter)}</p>
  `)
  return { locale: loc, subject: m.verifySubject, html }
}

/** Confirms an account's email address (LIV-161). */
export async function sendVerifyEmail(to: string, link: string, locale?: string | null) {
  const { subject, html } = buildVerifyEmail(link, locale)
  return sendEmail(to, subject, html)
}
