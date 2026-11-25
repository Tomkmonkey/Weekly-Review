/* pages/admin.js — 页面 3：/admin 设置页。
   首次设置密码 → 登录 → 四组（发信 / 邮件通道 / 题库 / 系统）+ 危险区。
   行结构在 admin-fields.js；本文件管取数、保存与认证。 */

import { el, qs, mount, toast } from '../dom.js';
import { get, post, patch, errorText } from '../api.js';
import { dateTime, timeHM } from '../format.js';
import { icon } from '../icons.js';
import { pageMain, stateBlock } from '../ui.js';
import {
  SEND_ROWS, MAIL_ROWS, ENV_ROWS, settingRow, switchNode, effectNode, mark, passwordField, authPage,
} from './admin-fields.js';

const app = qs('#app');
const MIN_PASSWORD = 12; // SPEC B4：首次设置长度 ≥12
const LOG_KIND = { weekly: '周报', reminder: '提醒', test: '测试', manual: '手动' };
const view = { settings: null, questions: [], status: null, logs: [], testBtn: null, testOut: null };

init();

async function init() {
  try {
    const session = await get('/admin/session');
    if (!session.password_set) renderPasswordFirst();
    else if (!session.authenticated) renderLogin();
    else await renderSettings();
  } catch (err) {
    mount(app, pageMain([stateBlock({ title: '设置打不开', text: errorText(err) })]));
  }
}

/* ── 认证 ── */
function renderPasswordFirst() {
  const a = passwordField('后台密码', 'pw-a', `至少 ${MIN_PASSWORD} 位。没有找回入口，请存到密码管理器。`);
  const b = passwordField('再输一次', 'pw-b');
  const onSubmit = async () => {
    [a, b].forEach((f) => f.say(''));
    if (a.input.value.length < MIN_PASSWORD) return a.say(`至少 ${MIN_PASSWORD} 位`);
    if (a.input.value !== b.input.value) return b.say('两次输入不一致');
    try {
      await post('/admin/password', { next_password: a.input.value });
      await renderSettings();
    } catch (err) {
      a.say(errorText(err));
    }
    return undefined;
  };
  mount(app, authPage({ desc: '第一次使用，先设一个后台密码。', fields: [a, b], actionLabel: '进入', onSubmit }));
  a.input.focus();
}

function renderLogin() {
  const p = passwordField('后台密码', 'pw', '');
  const onSubmit = async () => {
    p.say('');
    if (!p.input.value) return p.say('请输入密码');
    try {
      await post('/admin/login', { password: p.input.value });
      await renderSettings();
    } catch (err) {
      if (err.code === 1004) {
        const until = (err.data && err.data.locked_until_ms) || 0;
        const mins = Math.max(1, Math.ceil((until - Date.now()) / 60000));
        p.input.disabled = true;
        p.say(`尝试次数过多，${mins} 分钟后再试`);
        return undefined;
      }
      p.say(errorText(err));
      p.input.select();
    }
    return undefined;
  };
  mount(app, authPage({ desc: '输入后台密码。', fields: [p], actionLabel: '进入', onSubmit }));
  p.input.focus();
}

/* ── 设置页装配 ── */
async function renderSettings() {
  try {
    const [settings, questions, status, logs] = await Promise.all([
      get('/admin/settings'), get('/admin/questions'), get('/admin/status'), get('/admin/mail/logs?limit=30'),
    ]);
    view.settings = settings;
    view.questions = questions.items || [];
    view.status = status;
    view.logs = logs.items || [];
  } catch (err) {
    if (err.code === 1002) { renderLogin(); return; }
    mount(app, pageMain([stateBlock({ title: '设置打不开', text: errorText(err) })]));
    return;
  }

  mount(app, pageMain([
    el('div', { class: 'page-head' }, [el('h1', { class: 'page-title', text: '设置' })]),
    ...statusBar(),
    group('发信', '决定什么时候发、发给谁。', SEND_ROWS.map((spec) => settingRow(spec, view.settings[spec.key], { onSave: saveField }))),
    mailGroup(),
    questionGroup(),
    systemGroup(),
    dangerZone(),
  ]));
  renderTestState();
}

function group(title, desc, rows) {
  return el('section', { class: 'admin-group' }, [
    el('h2', { class: 'section-title', text: title }),
    desc ? el('p', { class: 'group-desc', text: desc }) : null,
    ...rows,
  ]);
}

/** 顶部状态条：未配置 / 失败（原样保留 SMTP 返回码）/ 成功 / 无记录 */
function statusBar() {
  const s = view.status || {};
  const last = s.last_mail;
  const nodes = [];
  let tone = '';
  let text = '还没有发信记录';
  let glyph = null;

  if (!s.smtp_configured) {
    tone = 'is-warning';
    glyph = icon('error-warning');
    text = '未配置邮件通道，不会发信';
  } else if (last && !last.ok) {
    tone = 'is-danger';
    glyph = icon('error-warning');
    const failed = view.logs.find((l) => !l.ok);
    const detail = failed ? [failed.smtp_code, failed.smtp_response].filter(Boolean).join(' ') : '原因见发信日志';
    text = `上次发信失败 ${timeHM(last.at)} · ${detail}`;
  } else if (last) {
    text = `上次发信 ${dateTime(last.at)} · 成功`;
  }

  nodes.push(el('div', { class: `statusbar ${tone}`.trim() }, [
    el('div', { class: 'statusbar-in' }, [glyph, el('span', { text })]),
  ]));
  if ((s.consecutive_failures || 0) >= 2) {
    nodes.push(el('p', { class: 'row-note is-error', text: `已连续失败 ${s.consecutive_failures} 次：授权码可能失效，重新生成后再发一封测试邮件。` }));
  }
  return nodes;
}
async function saveField(key, value, ctrl) {
  try {
    view.settings = await patch('/admin/settings', { [key]: value });
    mark(ctrl, '已保存');
    renderTestState();
    return true;
  } catch (err) {
    const fields = err.data && err.data.fields;
    mark(ctrl, (fields && fields[0] ? fields[0].reason : '') || errorText(err), true);
    if (err.code === 1002) renderLogin();
    return false;
  }
}

/* ── 邮件通道 ── */
function mailGroup() {
  const out = el('p', { class: 'row-note' });
  const btn = el('button', { class: 'btn btn-quiet', text: '发送测试邮件', attrs: { type: 'button' } });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    out.classList.remove('is-error');
    out.textContent = '正在发送';
    try {
      const r = await post('/admin/mail/test', {});
      out.textContent = `已发送：${[r.smtp_code, r.smtp_response].filter(Boolean).join(' ')}`;
    } catch (err) {
      const d = err.data || {};
      out.textContent = d.smtp_code ? `${d.smtp_code} ${d.smtp_message || ''}` : errorText(err);
      out.classList.add('is-error');
    } finally {
      setTimeout(() => { btn.disabled = false; }, 3000);
    }
  });
  view.testBtn = btn;
  view.testOut = out;

  return group('邮件通道', '163 个人邮箱填的是授权码，不是登录密码。', [
    ...MAIL_ROWS.map((spec) => settingRow(spec, view.settings[spec.key], {
      onSave: saveField, masked: view.settings.smtp_pass_masked,
    })),
    el('div', { class: 'srow' }, [
      el('div', { class: 'srow-label', text: '测试发信' }),
      el('div', { class: 'srow-ctrl' }, [btn, out]),
      effectNode({}),
    ]),
  ]);
}

function renderTestState() {
  if (!view.testOut) return;
  const ok = view.settings && view.settings.smtp_configured;
  view.testBtn.disabled = !ok;
  if (!ok) view.testOut.textContent = '未配置邮件通道，不会发信';
}

/* ── 题库 ── */
const questionGroup = () => group('题库', '停用只影响之后的提交，不影响历史记录。', view.questions.map(questionRow));

function questionRow(q) {
  const enabled = Number(q.enabled) === 1;
  const tag = el('span', { class: 'qedit-tag', text: '已停用', attrs: { hidden: enabled } });
  const cell = el('div', { class: 'qedit-idwrap' }, [el('span', { class: 'qedit-id num', text: q.id }), tag]);

  const input = el('input', { class: 'input qedit-ctrl', attrs: { type: 'text', maxlength: 200, 'aria-label': `${q.id} 的题干` } });
  input.value = q.text;

  const sw = switchNode(enabled, async (on) => {
    const ok = await saveQuestion(q.id, { enabled: on ? 1 : 0 });
    if (!ok) { sw.setAttribute('aria-checked', on ? 'false' : 'true'); return; }
    row.classList.toggle('is-off', !on);
    tag.hidden = on;
  }, `${q.id} 启用`);
  sw.classList.add('qedit-switch');

  const row = el('div', { class: `qedit ${enabled ? '' : 'is-off'}`.trim() }, [
    cell, input, sw,
    el('span', { class: 'qedit-label', text: '启用' }),
  ]);

  input.addEventListener('change', async () => {
    const text = input.value.trim();
    if (text.length < 4 || text.length > 200) { input.value = q.text; toast('题干要在 4–200 字之间', 'error'); return; }
    if (text === q.text) return;
    if (await saveQuestion(q.id, { text })) q.text = text;
    else input.value = q.text;
  });
  return row;
}
async function saveQuestion(id, body) {
  try {
    await patch(`/admin/questions/${id}`, body);
    toast('已保存');
    return true;
  } catch (err) {
    toast(errorText(err), 'error');
    return false;
  }
}

/* ── 系统（只读，需重启）+ 发信日志 ── */
function systemGroup() {
  const env = view.settings.readonly_env || {};
  const rows = ENV_ROWS.map(([key, label]) => el('div', { class: 'srow' }, [
    el('div', { class: 'srow-label', text: label }),
    el('div', { class: 'srow-ctrl' }, [el('span', { class: 'srow-value num', text: String(env[key] === undefined ? '—' : env[key]) })]),
    effectNode({ restart: true }),
  ]));
  const logs = el('div', { class: 'log-list' }, view.logs.length
    ? view.logs.map((l) => el('div', { class: 'log-row' }, [
      el('span', { class: 'log-time num', text: dateTime(l.created_at) }),
      el('span', { class: 'log-kind', text: LOG_KIND[l.kind] || l.kind }),
      el('span', {
        class: `log-result num ${l.ok ? '' : 'is-fail'}`.trim(),
        text: l.ok ? (l.smtp_code || '成功') : `失败 ${[l.smtp_code, l.smtp_response].filter(Boolean).join(' ')}`,
      }),
    ]))
    : [el('p', { class: 'row-note', text: '还没有发信记录' })]);

  return group('系统', '端口 / 数据目录 / 日志级别由环境变量提供，改了要重启进程。', [
    ...rows,
    el('h3', { class: 'group-name', text: '发信日志' }),
    el('p', { class: 'group-desc', text: '最近 30 条，一行一条。' }),
    logs,
  ]);
}

/* ── 危险区：112 距离 + 通栏线 + 收窄到 360，三重隔离 ── */
function dangerZone() {
  const cur = passwordField('当前密码', 'pw-cur');
  const next = passwordField('新密码', 'pw-new', `至少 ${MIN_PASSWORD} 位。`);
  const again = passwordField('再输一次', 'pw-again');
  const form = el('form', { attrs: { novalidate: true }, on: { submit: (e) => { e.preventDefault(); submitPassword([cur, next, again]); } } }, [
    el('div', { class: 'danger-fields' }, [cur.node, next.node, again.node]),
    el('div', { class: 'danger-actions' }, [el('button', { class: 'btn btn-danger', text: '保存新密码', attrs: { type: 'submit' } })]),
  ]);
  return el('section', { class: 'danger-zone' }, [
    el('h2', { class: 'section-title', text: '后台密码' }),
    el('p', { class: 'group-desc', text: '改完下次登录生效，当前不会退出。' }),
    form,
  ]);
}

async function submitPassword(fields) {
  const [cur, next, again] = fields;
  fields.forEach((f) => f.say(''));
  if (!cur.input.value) return cur.say('请输入当前密码');
  if (next.input.value.length < MIN_PASSWORD) return next.say(`至少 ${MIN_PASSWORD} 位`);
  if (next.input.value !== again.input.value) return again.say('两次输入不一致');
  try {
    await post('/admin/password', { current_password: cur.input.value, next_password: next.input.value });
    fields.forEach((f) => { f.input.value = ''; });
    mark(cur.node, '已保存');
  } catch (err) {
    (err.code === 1003 ? cur : next).say(errorText(err));
  }
}
