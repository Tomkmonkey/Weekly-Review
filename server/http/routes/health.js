// G1 健康检查。无认证、无敏感信息。
import { Router } from 'express'
import { ping } from '../../db/open.js'
import { getConfig } from '../../config.js'
import { ok } from '../errors.js'

const router = Router()

router.get('/health', (req, res) => {
  try {
    ping()
  } catch {
    return res.status(503).json({ code: 1014, data: { ok: false, db: 'error' }, message: '服务出错了' })
  }
  return ok(res, { ok: true, db: 'ok', version: getConfig().version })
})

export default router
