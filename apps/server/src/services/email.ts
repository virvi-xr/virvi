import nodemailer from 'nodemailer'
import { config } from '../config.js'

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

/** An invite to a Design Studio design (LIV-159); the link opens the invite page, which offers sign-up first. */
export async function sendDesignInviteEmail(to: string, designName: string, inviterName: string, link: string) {
  const safeLink = assertHttpLink(link)
  return sendEmail(to, `${inviterName} invited you to ${designName} on Virvi`, `
    <h2>You've been invited to a design</h2>
    <p>${escapeHtml(inviterName)} invited you to join ${escapeHtml(designName)} in the Virvi Design Studio.</p>
    <p><a href="${escapeHtml(safeLink)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">Open the invite</a></p>
    <p style="color:#666;font-size:12px">The invite expires in 14 days. If you don't have a Virvi account, you can make one first.</p>
  `)
}

export async function sendPasswordResetEmail(to: string, token: string) {
  const resetUrl = `${config.publicUrl}/auth/reset-password?token=${encodeURIComponent(token)}`
  return sendEmail(to, 'Reset your Virvi password', `
    <h2>Reset your password</h2>
    <p>Click the link below to reset your password. This link expires in 1 hour.</p>
    <p><a href="${escapeHtml(resetUrl)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">Reset Password</a></p>
    <p style="color:#666;font-size:12px">If you didn't request this, you can ignore this email.</p>
  `)
}

export async function sendOrgInviteEmail(to: string, orgName: string, inviterName: string, token: string) {
  const inviteUrl = `${config.publicUrl}/auth/invite?token=${encodeURIComponent(token)}`
  return sendEmail(to, `You've been invited to ${orgName} on Virvi`, `
    <h2>You've been invited to ${escapeHtml(orgName)}</h2>
    <p>${escapeHtml(inviterName)} invited you to join their organization on Virvi.</p>
    <p><a href="${escapeHtml(inviteUrl)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">Accept Invite</a></p>
    <p style="color:#666;font-size:12px">If you don't have a Virvi account, you'll be able to create one.</p>
  `)
}


/** Confirms an account's email address (LIV-161). */
export async function sendVerifyEmail(to: string, link: string) {
  const safeLink = assertHttpLink(link)
  return sendEmail(to, 'Confirm your email for Virvi', `
    <h2>Confirm your email</h2>
    <p>Open the link below to confirm this is your email address for your Virvi account. The link works once and expires in 24 hours.</p>
    <p><a href="${escapeHtml(safeLink)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">Confirm my email</a></p>
    <p style="color:#666;font-size:12px">If you didn't make a Virvi account, you can ignore this email.</p>
  `)
}
