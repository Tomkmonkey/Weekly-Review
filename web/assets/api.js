/* api.js — 唯一网络出口。信封解包、错误码→中文提示、15s 超时（SPEC §4.1）。
   依赖：无（只用全局 fetch）。不许 import pages。 */

const BASE = '/api/v1';
const TIMEOUT_MS = 15000;

/** 错误码表（SPEC §4.2）的一份子集：服务端 message 为空时兜底。 */
const CODE_TEXT = {
  1001: '参数不对',
  1002: '请先登录',
  1003: '密码不对',
  1005: '这条链接无效',
  1006: '这条链接已过期',
  1007: '题库已变更，请刷新后重填',
  1008: '本周已填写，是否覆盖',
  1009: '记录不存在',
  1010: '请求来源不被允许',
  1012: '邮件发送失败',
  1013: '请求格式不对',
  1014: '服务出错了',
  1015: '邮件通道未配置',
};

export class ApiError extends Error {
  constructor(code, message, data, status) {
    super(message);
    this.name = 'ApiError';
    this.code = code || 0;
    this.data = data === undefined ? null : data;
    this.status = status || 0;
  }
}

function timeoutSignal() {
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) return AbortSignal.timeout(TIMEOUT_MS);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), TIMEOUT_MS);
  return ctl.signal;
}

async function request(method, path, body) {
  const init = { method, signal: timeoutSignal(), credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(BASE + path, init);
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    throw new ApiError(0, aborted ? '网络超时，请重试' : '网络连接失败，请检查后重试', null, 0);
  }

  let payload = null;
  const raw = await res.text().catch(() => '');
  if (raw) {
    try { payload = JSON.parse(raw); } catch { payload = null; }
  }

  if (!res.ok || !payload || payload.code !== 0) {
    const code = payload && typeof payload.code === 'number' ? payload.code : 0;
    const message = (payload && payload.message) || CODE_TEXT[code] || '服务出错了';
    throw new ApiError(code, message, payload ? payload.data : null, res.status);
  }
  return payload.data;
}

export const get = (path) => request('GET', path);
export const post = (path, body) => request('POST', path, body === undefined ? {} : body);
export const patch = (path, body) => request('PATCH', path, body);

export function errorText(err) {
  if (err instanceof ApiError) return err.message || CODE_TEXT[err.code] || '服务出错了';
  return '服务出错了';
}
