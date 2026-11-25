/* pages/fill.js — 页面 1 的控制器：取数、草稿、提交、四种整页状态。
   视图在 fill-form.js。分层：pages → api / dom / format / ui（不反向 import）。 */

import { el, qs, mount, toast } from '../dom.js';
import { get, post, errorText } from '../api.js';
import { weekLabel, dateTime } from '../format.js';
import { pageMain, weekTopbar, stateBlock } from '../ui.js';
import { buildForm, LAW_NAME, REFLECTIONS } from './fill-form.js';

const app = qs('#app');
const view = {
  token: '', data: null, form: null,
  answers: {}, reflections: { f1: '', f2: '', f3: '', f4: '' },
  overwrite: false, busy: false,
};

init();

async function init() {
  const m = location.pathname.match(/^\/f\/([^/]+)\/?$/);
  view.token = m ? decodeURIComponent(m[1]) : '';
  if (!view.token) { renderFatal('这条链接无效', '链接里没有凭据，请从邮件里重新打开。'); return; }
  try {
    load(await get(`/fill/${encodeURIComponent(view.token)}`));
  } catch (err) {
    if (err.code === 1005) renderFatal('这条链接无效', '请确认链接是否完整；需要新链接就去设置页重新发一封。');
    else if (err.code === 1006) renderExpired(err.data);
    else renderFatal('打不开这一页', errorText(err), true);
  }
}

function load(data) {
  view.data = data;
  if (!data || !Array.isArray(data.questions)) { renderFatal('打不开这一页', '服务返回的内容不完整，请重试。', true); return; }
  if (data.status === 'expired') { renderExpired(data); return; }
  if (data.status === 'no_questions' || data.questions.length === 0) { renderNoQuestions(); return; }
  if (data.status === 'submitted') { renderSubmitted(); return; }
  const draft = readDraft();
  if (draft) {
    view.answers = sanitizeAnswers(draft.answers);
    for (const r of REFLECTIONS) {
      const v = draft.reflections && draft.reflections[r.key];
      if (typeof v === 'string') view.reflections[r.key] = v.slice(0, 300);
    }
  }
  renderForm();
}

/* ── 草稿：输入即存，key 含 ISO 周；提交成功后清掉 ── */
const draftKey = () => `wr_draft_${weekLabel(view.data.week.iso_year, view.data.week.iso_week)}`;
function readDraft() { try { return JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch { return null; } }
function saveDraft() {
  try {
    localStorage.setItem(draftKey(), JSON.stringify({ answers: view.answers, reflections: view.reflections }));
  } catch { /* 无痕模式下写不进去，不影响填写 */ }
}
function dropDraft() { try { localStorage.removeItem(draftKey()); } catch { /* 同上 */ } }

function sanitizeAnswers(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const q of view.data.questions) if (raw[q.id] === 0 || raw[q.id] === 1) out[q.id] = raw[q.id];
  return out;
}

const page = (week, children) => mount(app, weekTopbar(week), pageMain(children));

/* ── 表单 ── */
function renderForm() {
  const data = view.data;
  view.busy = false;
  view.form = buildForm({ questions: data.questions, onChoose: choose, onText: onText, onSubmit: submit });

  for (const [id, value] of Object.entries(view.answers)) view.form.setChoice(id, value);
  view.form.setTexts(view.reflections);

  page(data.week, [
    el('div', { class: 'page-head' }, [
      el('h1', { class: 'page-title', text: '本周自查' }),
      el('p', { class: 'page-desc', text: `${data.questions.length} 道判断题，4 道填空，答完约 90 秒。` }),
    ]),
    view.form.node,
    el('div', { class: 'page-foot' }),
  ]);
  refresh();
}

function choose(id, value) {
  view.answers[id] = value;
  view.form.setChoice(id, value);
  saveDraft();
  refresh();
}

function onText(key, value) {
  view.reflections[key] = value;
  saveDraft();
}

const refresh = () => view.form.refresh(view.answers, view.busy);

/* ── 提交 ── */
async function submit() {
  if (view.busy || !view.form) return;
  const firstBad = view.form.validateTexts(view.reflections);
  if (firstBad) { firstBad.focus(); return; }

  view.busy = true;
  const label = view.form.btn.textContent;
  view.form.btn.textContent = '提交中';
  refresh();

  const body = {
    answers: view.data.questions.map((q) => ({ id: q.id, value: view.answers[q.id] })),
    reflections: Object.fromEntries(REFLECTIONS.map((r) => [r.key, (view.reflections[r.key] || '').trim()])),
    confirm_overwrite: view.overwrite === true,
  };

  try {
    const data = await post(`/fill/${encodeURIComponent(view.token)}/submit`, body);
    dropDraft();
    renderConfirm(data);
  } catch (err) {
    view.busy = false;
    view.form.btn.textContent = label;
    refresh();
    if (err.code === 1008) { view.overwrite = true; askOverwrite(); return; }
    if (err.code === 1007) { toast('题库已变更，正在重新载入', 'error'); setTimeout(() => location.reload(), 900); return; }
    if (err.code === 1006) { renderExpired(err.data); return; }
    toast(`提交失败，内容已保留（${errorText(err)}）`, 'error');
  }
}

function askOverwrite() {
  const zone = qs('.submit-zone');
  if (!zone) return;
  zone.replaceWith(el('div', { class: 'submit-zone' }, [
    el('p', { class: 'state-text', text: '本周已经提交过。继续提交会覆盖原记录，只保留这次的内容。' }),
    el('div', { class: 'state-actions' }, [
      el('button', { class: 'btn', text: '覆盖并提交', attrs: { type: 'button' }, on: { click: () => submit() } }),
      el('button', { class: 'btn btn-quiet', text: '取消', attrs: { type: 'button' }, on: { click: () => { view.overwrite = false; renderForm(); } } }),
    ]),
  ]));
}

/* ── 四种整页状态 ── */
function renderConfirm(data) {
  const laws = Array.isArray(data.laws) ? data.laws : [];
  page(view.data.week, [
    el('div', { class: 'confirm replace-in' }, [
      el('h1', { class: 'confirm-score-label', text: '本周得分' }),
      el('p', { class: 'score-line' }, [
        el('span', { class: 'num', text: String(data.score) }),
        el('span', { class: 'score-total num', text: ` / ${data.max_score}` }),
      ]),
      el('div', { class: 'law-totals' }, laws.map((l) => el('div', { class: 'law-total' }, [
        el('span', { class: 'law-total-name', text: LAW_NAME[l.law] || l.law }),
        el('span', { class: 'law-total-num num', text: `${l.score} / ${l.max}` }),
      ]))),
      el('p', { class: 'confirm-time', text: `已记录 ${dateTime(data.submitted_at)}` }),
      el('p', { class: 'confirm-links' }, [
        el('a', { class: 'tlink', text: '看趋势', attrs: { href: '/trends' } }),
        el('a', { class: 'tlink', text: '设置', attrs: { href: '/admin' } }),
      ]),
    ]),
  ]);
}

function renderSubmitted() {
  const sub = (view.data && view.data.submitted) || {};
  page(view.data.week, [stateBlock({
    title: '本周已填写',
    lines: [el('p', { class: 'state-text' }, [
      el('span', { class: 'num', text: dateTime(sub.at) }),
      ' 提交，得分 ',
      el('span', { class: 'num', text: `${sub.score} / ${sub.max_score}` }),
      '。',
    ])],
    actions: [
      el('button', { class: 'btn', text: '重新填写', attrs: { type: 'button' }, on: { click: askRefill } }),
      el('a', { class: 'tlink', text: '看趋势', attrs: { href: '/trends' } }),
    ],
  })]);
}

function askRefill() {
  page(view.data.week, [stateBlock({
    title: '覆盖原记录？',
    text: '继续填写会覆盖这一周已有的记录，只保留这次提交的内容。',
    actions: [
      el('button', { class: 'btn', text: '覆盖并重填', attrs: { type: 'button' }, on: { click: startRefill } }),
      el('button', { class: 'btn btn-quiet', text: '取消', attrs: { type: 'button' }, on: { click: () => renderSubmitted() } }),
    ],
  })]);
}

function startRefill() {
  view.overwrite = true;
  view.answers = {};
  view.reflections = { f1: '', f2: '', f3: '', f4: '' };
  renderForm();
}

function renderExpired(data) {
  const at = data && data.expired_at ? dateTime(data.expired_at) : '';
  page((view.data && view.data.week) || null, [stateBlock({
    title: '这条链接已过期',
    text: at ? `链接在 ${at} 失效。过期后无法再提交，这一周不会写入记录。` : '这条链接已经失效，过期后无法再提交，这一周不会写入记录。',
    actions: [el('a', { class: 'tlink', text: '打开设置', attrs: { href: '/admin' } })],
  })]);
}

function renderNoQuestions() {
  page(view.data.week, [stateBlock({
    title: '题库未启用',
    text: '所有题目都停用了，这一周没有可答的内容。到后台题库里至少开启一道题。',
    actions: [el('a', { class: 'tlink', text: '打开设置', attrs: { href: '/admin' } })],
  })]);
}

function renderFatal(title, message, retry) {
  mount(app, pageMain([stateBlock({
    title,
    text: message,
    actions: retry ? [el('button', { class: 'btn', text: '重试', attrs: { type: 'button' }, on: { click: () => location.reload() } })] : [],
  })]));
}
