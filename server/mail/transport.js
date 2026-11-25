// nodemailer transport 构造。超时预算在此（SPEC §4.5：建连 10s / 问候 10s / 整次 25s）。
import nodemailer from 'nodemailer'

export function isConfigured(st) {
  return Boolean(st.smtp_user) && Boolean(st.smtp_pass)
}

export function buildTransport(st, pass) {
  const secure = st.smtp_secure === 'ssl'
  return nodemailer.createTransport({
    host: st.smtp_host,
    port: st.smtp_port,
    secure,
    requireTLS: !secure && st.smtp_secure === 'starttls',
    auth: { user: st.smtp_user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 25000,
    pool: false,
  })
}

export function fromHeader(st) {
  const name = String(st.from_name || 'Weekly Review').replace(/"/g, '')
  return `"${name}" <${st.smtp_user}>`
}
