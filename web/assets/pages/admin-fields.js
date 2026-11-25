/* pages/admin-fields.js — 后台设置行的三列结构（标签 / 控件 / 生效方式）与字段清单。
   不含业务请求：改动由调用方通过 onSave 接走，本文件只负责 DOM 与取值。 */

import { el } from '../dom.js';
import { icon } from '../icons.js';
import { pageMain } from '../ui.js';
import { WEEKDAYS } from '../format.js';

const WEEK_OPTIONS = WEEKDAYS.map((name, i) => [i + 1, name]);

export const SEND_ROWS = [
  { key: 'send_weekday', label: '发信星期', kind: 'select', options: WEEK_OPTIONS },
  { key: 'send_time', label: '发信时刻', kind: 'time' },
  { key: 'timezone', label: '时区', kind: 'text', hint: 'IANA 时区名，例如 Asia/Shanghai' },
  { key: 'recipients', label: '收件人邮箱', kind: 'text', placeholder: 'me@example.com，多个用逗号分隔' },
  { key: 'from_name', label: '发件人显示名', kind: 'text' },
  { key: 'reminder_enabled', label: '补发提醒', kind: 'switch' },
  { key: 'reminder_weekday', label: '补发星期', kind: 'select', options: WEEK_OPTIONS },
  { key: 'reminder_time', label: '补发时刻', kind: 'time' },
  { key: 'link_ttl_days', label: '链接有效期（天）', kind: 'number', min: 1, max: 30 },
];

export const MAIL_ROWS = [
  { key: 'smtp_host', label: 'SMTP 主机', kind: 'text' },
  { key: 'smtp_port', label: 'SMTP 端口', kind: 'number', min: 1, max: 65535 },
  { key: 'smtp_secure', label: '加密方式', kind: 'select', options: [['ssl', 'SSL'], ['starttls', 'STARTTLS']] },
  { key: 'smtp_user', label: 'SMTP 账号', kind: 'text' },
  { key: 'smtp_pass', label: 'SMTP 授权码', kind: 'password' },
];

export const ENV_ROWS = [['port', '监听端口'], ['data_dir', '数据目录'], ['log_level', '日志级别'], ['base_url', '站点地址']];

/** 密码字段：label 可见、错误就近（图标 + 文字） */
export function passwordField(labelText, id, hint) {
  const input = el('input', { class: 'input', attrs: { id, type: 'password', autocomplete: 'current-password' } });
  const err = el('p', { class: 'field-error', attrs: { hidden: true } }, [icon('error-warning'), el('span')]);
  const node = el('div', { class: 'field' }, [
    el('label', { class: 'field-label', text: labelText, attrs: { for: id } }),
    el('div', { class: 'field-body' }, [input]),
    hint ? el('p', { class: 'field-hint', text: hint }) : null,
    err,
  ]);
  const say = (msg) => { err.hidden = !msg; if (msg) err.lastChild.textContent = msg; };
  return { node, input, err, say };
}

/** 认证页：单列 360，标题 46 之后一句说明，再是字段与主按钮 */
export function authPage({ desc, fields, actionLabel, onSubmit }) {
  return pageMain([
    el('div', { class: 'auth' }, [
      el('h1', { class: 'page-title', text: '设置' }),
      el('p', { class: 'auth-desc', text: desc }),
      el('form', { attrs: { novalidate: true }, on: { submit: (e) => { e.preventDefault(); onSubmit(); } } }, [
        el('div', { class: 'auth-fields' }, fields.map((f) => f.node)),
        el('div', { class: 'auth-action' }, [el('button', { class: 'btn btn-block', text: actionLabel, attrs: { type: 'submit' } })]),
      ]),
    ]),
  ]);
}

/** 生效方式：只有「即时」与「需重启」两个值；需重启额外前缀图标（不只靠颜色） */
export function effectNode(spec) {
  return el('div', { class: 'srow-effect' }, [
    spec.restart ? icon('restart') : null,
    el('span', { text: spec.restart ? '需重启' : '即时' }),
  ]);
}

export function switchNode(on, onToggle, label) {
  const node = el('button', {
    class: 'switch',
    attrs: { type: 'button', role: 'switch', 'aria-label': label, 'aria-checked': on ? 'true' : 'false' },
  });
  node.addEventListener('click', () => {
    const next = node.getAttribute('aria-checked') !== 'true';
    node.setAttribute('aria-checked', next ? 'true' : 'false');
    onToggle(next);
  });
  return node;
}

/** 就地提示：成功「已保存」2 秒后淡出；失败留在原地，不清空已填内容 */
export function mark(host, text, isError) {
  const old = host.querySelector('.saved-mark, .row-note.is-error');
  if (old) old.remove();
  const node = el('span', { class: isError ? 'row-note is-error' : 'saved-mark', text });
  host.append(node);
  if (!isError) setTimeout(() => node.remove(), 2000);
}

function controlNode(spec, value, masked) {
  if (spec.kind === 'select') {
    const select = el('select', { class: 'select' }, spec.options.map(([v, label]) => el('option', { text: label, attrs: { value: v } })));
    select.value = String(value);
    return select;
  }
  if (spec.kind === 'switch') return null;
  const isPass = spec.kind === 'password';
  const input = el('input', {
    class: 'input',
    attrs: {
      type: isPass ? 'password' : spec.kind,
      autocomplete: isPass ? 'new-password' : 'off',
      placeholder: isPass ? (masked || '') : (spec.placeholder || ''),
      min: spec.min,
      max: spec.max,
      'aria-label': spec.label,
    },
  });
  if (!isPass && value !== null && value !== undefined) input.value = String(value);
  return input;
}

/**
 * @param {object} spec 字段描述
 * @param {*} value 当前值
 * @param {{onSave: Function, masked?: string}} opts onSave(key, value, ctrl)
 */
export function settingRow(spec, value, opts) {
  const ctrl = el('div', { class: 'srow-ctrl' });
  let control = controlNode(spec, value, opts.masked);

  if (spec.kind === 'switch') {
    let sw;
    sw = switchNode(Number(value) === 1, async (on) => {
      const ok = await opts.onSave(spec.key, on ? 1 : 0, ctrl);
      if (ok === false) sw.setAttribute('aria-checked', on ? 'false' : 'true'); // 存不了就回弹，别装作存住了
    }, spec.label);
    control = sw;
  }
  ctrl.append(control);
  if (spec.hint) ctrl.append(el('p', { class: 'row-note', text: spec.hint }));
  if (spec.kind === 'password') ctrl.append(el('p', { class: 'row-note', text: '已保存，留空表示不修改。' }));

  if (spec.kind !== 'switch') {
    control.addEventListener('change', () => {
      let next = control.value;
      if (spec.kind === 'password' && next === '') return; // 留空 = 不修改
      if (spec.kind === 'number') next = Number(next);
      opts.onSave(spec.key, next, ctrl);
    });
  }

  return el('div', { class: 'srow' }, [
    el('div', { class: 'srow-label', text: spec.label }),
    ctrl,
    effectNode(spec),
  ]);
}
