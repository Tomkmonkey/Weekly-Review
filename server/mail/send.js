// 发一封已经拼好的信。不管什么时候发（dispatch.js）、不管怎么拼（templates.js）。
// 失败只有一种对外表示：{ ok:false, smtp_code, smtp_response }，永不把异常抛给调度器。
import { getAll } from '../store/settings.js'
import { buildTransport, fromHeader, isConfigured } from './transport.js'

export async function send({ to, subject, text, html }) {
  const st = getAll()
  if (!isConfigured(st)) {
    return { ok: false, smtp_code: 'ENOTCONFIGURED', smtp_response: 'SMTP 未配置（smtp_user 或 smtp_pass 为空）' }
  }
  const transport = buildTransport(st, st.smtp_pass)
  try {
    const info = await transport.sendMail({ from: fromHeader(st), to, subject, text, html })
    const response = String(info?.response ?? '')
    const code = (info?.response ?? '').match(/^(\d{3})/)?.[1] ?? '250'
    return { ok: true, smtp_code: code, smtp_response: response.slice(0, 500) || 'accepted' }
  } catch (e) {
    const code = String(e?.code ?? e?.responseCode ?? 'EUNKNOWN')
    const detail = String(e?.response ?? e?.message ?? 'unknown error')
    return { ok: false, smtp_code: code.slice(0, 40), smtp_response: detail.slice(0, 500) }
  } finally {
    try {
      transport.close()
    } catch {
      // 关闭失败不影响结果
    }
  }
}
