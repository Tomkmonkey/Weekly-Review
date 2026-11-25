// D1 GET / D2 PATCH /api/v1/admin/questions
// 没有 DELETE 路由（PRD §4.4：不可删除，只可停用）。
import { Router } from 'express'
import { log } from '../../log.js'
import { getAll } from '../../store/settings.js'
import { countEnabled, getById, list, update } from '../../store/questions.js'
import { isoLocal } from '../../domain/clock.js'
import { AppError, ERR, ok } from '../errors.js'
import { bool01, str } from '../validate.js'

const router = Router()

const FORBIDDEN_KEYS = ['law', 'seq', 'delete', 'id', 'created_at']

function shape(q, tz) {
  return {
    id: q.id,
    law: q.law,
    seq: q.seq,
    text: q.text,
    enabled: q.enabled,
    answered_count: q.answered_count ?? 0,
    updated_at: q.updated_at ? isoLocal(q.updated_at, tz) : null,
  }
}

router.get('/', (req, res) => {
  const tz = getAll().timezone
  return ok(res, { items: list().map((q) => shape(q, tz)) })
})

router.patch('/:id', (req, res) => {
  const tz = getAll().timezone
  const body = req.body ?? {}
  const current = getById(req.params.id)
  if (!current) throw new AppError(ERR.NOT_FOUND, { message: '记录不存在' })

  for (const key of FORBIDDEN_KEYS) {
    if (body[key] !== undefined) {
      throw new AppError(ERR.PARAM, {
        message: `参数不对：${key}`,
        data: { field: key, reason: '题库只可改文字或停用' },
      })
    }
  }

  const patch = {}
  if (body.text !== undefined) patch.text = str(body.text, { field: 'text', min: 4, max: 200 })
  if (body.enabled !== undefined) {
    const next = bool01(body.enabled, { field: 'enabled' })
    if (next === 0 && current.enabled === 1 && countEnabled() <= 1) {
      throw new AppError(ERR.PARAM, {
        message: '参数不对：enabled',
        data: { field: 'enabled', reason: '至少要保留一道启用的题' },
      })
    }
    patch.enabled = next
  }
  if (Object.keys(patch).length === 0) {
    throw new AppError(ERR.PARAM, { message: '参数不对：body', data: { field: 'body', reason: '没有可修改的字段' } })
  }

  const updated = update(req.params.id, patch)
  // 改题库是低频人工操作，留一条结构化日志便于回溯；不打印题干全文
  log.info('question.updated', { id: req.params.id, keys: Object.keys(patch).join(',') })
  return ok(res, { item: shape({ ...updated, answered_count: current.answered_count ?? 0 }, tz) })
})

export default router
