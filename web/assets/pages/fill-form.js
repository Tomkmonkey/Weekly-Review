/* pages/fill-form.js — 填写页的「视图」：四组判断题 + 四道填空 + 提交区。
   只管 DOM 与可达性；状态（答案、草稿、网络）由 fill.js 持有，通过回调写回。 */

import { el, setRadioGroup } from '../dom.js';
import { icon } from '../icons.js';

export const LAWS = [['L1', '显而易见'], ['L2', '有吸引力'], ['L3', '简便易行'], ['L4', '令人愉悦']];
export const LAW_NAME = Object.fromEntries(LAWS);
export const REFLECTIONS = [
  { key: 'f1', label: '本周做得最好的一件事', required: true, placeholder: '写一件具体发生过的事，不写感受。' },
  { key: 'f2', label: '本周最大的阻力', required: true, placeholder: '例如：回家太晚，工具在另一个房间。' },
  { key: 'f3', label: '下周最小可行的一步', required: true, placeholder: '必须是一个动作，例如「周日 20:00 把跑鞋放门口」。' },
  { key: 'f4', label: '其他想补充的', required: false, placeholder: '可留空。' },
];

function groupQuestions(questions) {
  const byLaw = new Map();
  for (const q of questions) {
    if (!byLaw.has(q.law)) byLaw.set(q.law, []);
    byLaw.get(q.law).push(q);
  }
  return LAWS.filter(([id]) => byLaw.has(id)).map(([id, name]) => ({
    id, name, items: byLaw.get(id).slice().sort((a, b) => a.seq - b.seq),
  }));
}

/**
 * @param {{questions: Array, answers: Object, reflections: Object,
 *          onChoose: Function, onText: Function, onSubmit: Function}} opts
 * @returns {{node: Element, setChoice: Function, refresh: Function,
 *            validateTexts: Function, focusFirstMissing: Function}}
 */
export function buildForm(opts) {
  const ctx = {
    questions: opts.questions,
    onChoose: opts.onChoose,
    onText: opts.onText,
    optNodes: new Map(),
    countNodes: new Map(),
    fields: {},
    groups: groupQuestions(opts.questions),
    btn: null,
    hint: null,
  };

  function questionNode(q) {
    const idId = `qi-${q.id}`;
    const textId = `qt-${q.id}`;
    const group = el('div', { class: 'optgroup', attrs: { role: 'radiogroup', 'aria-labelledby': `${idId} ${textId}` } });
    const opts = [1, 0].map((v) => {
      const btn = el('button', { class: 'opt', attrs: { type: 'button', role: 'radio', 'aria-checked': 'false' } },
        [icon('check'), el('span', { text: v === 1 ? '是' : '否' })]);
      btn.dataset.v = String(v);
      btn.addEventListener('click', () => ctx.onChoose(q.id, v));
      return btn;
    });
    group.append(...opts);
    // 方向键在同一题的「是 / 否」间移动并即时选中（radiogroup 惯例）
    group.addEventListener('keydown', (e) => {
      const move = { ArrowLeft: 0, ArrowUp: 0, ArrowRight: 1, ArrowDown: 1 }[e.key];
      if (move === undefined) return;
      e.preventDefault();
      opts[move].focus();
      ctx.onChoose(q.id, Number(opts[move].dataset.v));
    });
    ctx.optNodes.set(q.id, group);

    return el('div', { class: 'qrow' }, [
      el('div', { class: 'qlabel' }, [
        el('span', { class: 'qid num', text: q.id, attrs: { id: idId } }),
        el('span', { class: 'qtext', text: q.text, attrs: { id: textId } }),
      ]),
      group,
    ]);
  }

  function groupNode(g) {
    const count = el('p', { class: 'group-count num', text: `已答 0 / ${g.items.length}` });
    ctx.countNodes.set(g.id, count);
    return el('section', { class: 'qgroup', attrs: { 'aria-labelledby': `law-${g.id}` } }, [
      el('div', { class: 'group-head' }, [
        el('h2', { class: 'group-name', text: g.name, attrs: { id: `law-${g.id}` } }),
        count,
      ]),
      ...g.items.map(questionNode),
    ]);
  }

  function reflectionNode(r) {
    const fieldId = `f-${r.key}`;
    const ta = el('textarea', {
      class: 'textarea',
      attrs: { id: fieldId, maxlength: 300, rows: 3, placeholder: r.placeholder, 'aria-describedby': `cnt-${r.key}` },
    });
    const counter = el('span', { class: 'num', text: '0 / 300', attrs: { id: `cnt-${r.key}` } });
    const err = el('p', { class: 'field-error', attrs: { hidden: true } },
      [icon('error-warning'), el('span', { text: '这一项必填，写一句就行' })]);
    const autosize = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(Math.max(ta.scrollHeight, 96), 420)}px`; };

    ta.addEventListener('input', () => {
      counter.textContent = `${ta.value.length} / 300`;
      if (!err.hidden) { err.hidden = true; ta.removeAttribute('aria-invalid'); }
      autosize();
      ctx.onText(r.key, ta.value);
    });
    requestAnimationFrame(autosize);
    ctx.fields[r.key] = { ta, err };

    return el('div', { class: 'field' }, [
      el('div', { class: 'field-head' }, [
        el('label', { class: 'field-label', text: r.label, attrs: { for: fieldId } }),
        r.required ? el('span', { class: 'field-tag', text: '必填' }) : null,
      ]),
      el('div', { class: 'field-body' }, [ta]),
      el('div', { class: 'field-foot' }, [el('span'), r.required ? counter : el('span')]),
      err,
    ]);
  }

  const writeZone = el('section', { class: 'write-zone' }, [
    el('h2', { class: 'zone-title', text: '本周小结' }),
    el('p', { class: 'zone-desc', text: '前三题必填，第四题可以留空。每项最多 300 字。' }),
    el('div', { class: 'write-fields' }, REFLECTIONS.map(reflectionNode)),
  ]);

  ctx.btn = el('button', { class: 'btn', text: '提交', attrs: { type: 'submit', disabled: true } });
  ctx.hint = el('p', { class: 'submit-hint', attrs: { 'aria-live': 'polite' } });
  const submitZone = el('div', { class: 'submit-zone' },
    [el('div', { class: 'submit-row' }, [ctx.btn, ctx.hint])]);

  const node = el('form', {
    attrs: { novalidate: true },
    on: { submit: (e) => { e.preventDefault(); opts.onSubmit(); } },
  }, [el('div', { class: 'form-body col-form' }, ctx.groups.map(groupNode)), writeZone, submitZone]);

  function setChoice(id, value) {
    const group = ctx.optNodes.get(id);
    if (group) setRadioGroup(group, value === 1 ? 0 : 1);
  }

  function refresh(answers, busy) {
    const done = ctx.questions.filter((q) => answers[q.id] !== undefined).length;
    const remain = ctx.questions.length - done;
    ctx.btn.disabled = remain > 0 || busy === true;
    ctx.hint.textContent = remain > 0 ? `还差 ${remain} 题` : '';
    for (const g of ctx.groups) {
      const n = g.items.filter((q) => answers[q.id] !== undefined).length;
      ctx.countNodes.get(g.id).textContent = `已答 ${n} / ${g.items.length}`;
    }
  }

  /** 校验三道必填：就地显示错误，返回第一个出错的 textarea（否则 null） */
  function validateTexts(reflections) {
    let first = null;
    for (const r of REFLECTIONS) {
      const f = ctx.fields[r.key];
      if (!f) continue;
      const missing = r.required && !(reflections[r.key] || '').trim();
      f.err.hidden = !missing;
      if (missing) { f.ta.setAttribute('aria-invalid', 'true'); if (!first) first = f.ta; }
      else f.ta.removeAttribute('aria-invalid');
    }
    return first;
  }

  function setTexts(reflections) {
    for (const r of REFLECTIONS) {
      const f = ctx.fields[r.key];
      if (!f) continue;
      f.ta.value = reflections[r.key] || '';
      f.ta.dispatchEvent(new Event('input'));
    }
  }

  return { node, setChoice, refresh, validateTexts, setTexts, fields: ctx.fields, btn: ctx.btn };
}
