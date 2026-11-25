/* pages/trends.js — 页面 2：/ 趋势页（公开只读）。
   三段纵向：近 12 周折线 / 近 12 个月柱状 / 四定律刻度轨。
   图表一律手写 SVG（charts.js），零图表库。 */

import { el, qs, mount, toast, setRadioGroup } from '../dom.js';
import { get, errorText } from '../api.js';
import { weekLabel, monthLabel, pct, oneDec, weekTuples, monthKeys } from '../format.js';
import { pageMain, navTopbar, stateBlock } from '../ui.js';
import { icon } from '../icons.js';
import { lineChart, barChart, lawBars } from '../charts.js';

const LAWS = [['L1', '显而易见'], ['L2', '有吸引力'], ['L3', '简便易行'], ['L4', '令人愉悦']];
const RANGES = [['12w', '近 12 周'], ['year', '本年'], ['all', '全部']];
const app = qs('#app');
const compactQuery = window.matchMedia('(max-width: 767px)');

const view = { range: '12w', data: null, tuples: [], charts: [], dialog: null, trigger: null, busy: false };

init();

async function init() {
  await load();
  compactQuery.addEventListener('change', () => { view.compact = compactQuery.matches; render(); });
  let timer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => view.charts.forEach((fn) => fn()), 160);
  });
}

async function load() {
  if (view.busy) return;
  view.busy = true;
  try {
    view.data = await get(`/trends?range=${view.range}`);
    view.tuples = weekTuples(view.data.weekly || []);
    view.compact = compactQuery.matches;
    render();
  } catch (err) {
    mount(app, navTopbar('trends'), pageMain([stateBlock({
      title: '趋势打不开',
      text: errorText(err),
      actions: [el('button', { class: 'btn', text: '重试', attrs: { type: 'button' }, on: { click: () => load() } })],
    })]));
  } finally {
    view.busy = false;
  }
}

/** 图表高度取自 tokens（--chart-h-desktop / --chart-h-mobile），不在 JS 里写死 */
function chartHeight() {
  const cs = getComputedStyle(document.documentElement);
  const value = parseInt(cs.getPropertyValue(view.compact ? '--chart-h-mobile' : '--chart-h-desktop'), 10);
  return Number.isFinite(value) && value > 0 ? value : 240;
}

/* ── 骨架 ── */
function rangeSeg() {
  const box = el('div', { class: 'seg', attrs: { role: 'radiogroup', 'aria-label': '区间' } });
  const btns = RANGES.map(([key, label]) => {
    const btn = el('button', { class: 'seg-btn', text: label, attrs: { type: 'button', role: 'radio', 'aria-checked': 'false' } });
    btn.dataset.range = key;
    btn.addEventListener('click', () => selectRange(key));
    return btn;
  });
  box.append(...btns);
  box.addEventListener('keydown', (e) => {
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    const cur = RANGES.findIndex(([k]) => k === view.range);
    const next = (cur + dir + RANGES.length) % RANGES.length;
    btns[next].focus();
    selectRange(RANGES[next][0]);
  });
  view.seg = { box, btns };
  return box;
}
function selectRange(range) {
  if (range === view.range) return;
  view.range = range;
  const idx = RANGES.findIndex(([k]) => k === range);
  setRadioGroup(view.seg.box, idx);
  load();
}
function section(title, fact, body) {
  return el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [
      el('h2', { class: 'section-title', text: title }),
      fact ? el('p', { class: 'section-fact', text: fact }) : null,
    ]),
    el('div', { class: 'section-body' }, [].concat(body)),
  ]);
}
function render() {
  const data = view.data;
  const weekly = data.weekly || [];
  const submitted = weekly.filter(Boolean).length;
  const monthly = data.monthly || [];
  const months = monthKeys(monthly);
  const laws = data.laws || [];
  const hasAny = submitted > 0 || monthly.some(Boolean) || laws.some((l) => l.answered > 0);

  const main = el('main', { class: 'wrap' }, [
    el('div', { class: 'title-row' }, [
      el('h1', { class: 'page-title', text: '趋势' }),
      rangeSeg(),
    ]),
  ]);
  mount(app, navTopbar('trends'), main);
  setRadioGroup(view.seg.box, RANGES.findIndex(([k]) => k === view.range));
  view.charts = [];

  if (!hasAny) {
    main.append(stateBlock({ title: '还没有第一条记录', text: '周一早上会收到填写链接。' }));
    return;
  }
  if ((data.submitted_weeks || 0) === 0) {
    main.append(stateBlock({
      title: '这段时间没有记录',
      lines: [el('p', { class: 'state-text' }, ['提交率 ', el('span', { class: 'num', text: pct(data.submit_rate) })])],
    }));
    return;
  }

  main.append(renderWeeklySection(weekly, submitted));
  main.append(renderMonthlySection(monthly, months));
  main.append(renderLawSection(laws, data.submitted_weeks || 0));
  main.append(renderFooter());
  view.charts.forEach((fn) => fn());
}
function renderWeeklySection(weekly, submitted) {
  // 分母只能是"系统真的邀请过（发出过链接）的周数"，不是日历周数。
  const fact = `已提交 ${submitted} / 已邀请 ${view.data.expected_weeks || 0}`;
  if (submitted === 1) {
    const one = weekly.find(Boolean);
    const idx = weekly.indexOf(one);
    const t = view.tuples[idx];
    return section('近 12 周', fact, el('div', { class: 'week-card' }, [
      el('p', { class: 'week-card-week num', text: t ? weekLabel(t.iso_year, t.iso_week) : '—' }),
      el('p', { class: 'week-card-score num', text: `${one.score} / ${one.max_score}` }),
      el('p', { class: 'week-card-note', text: '再填一周就能看到走势。' }),
    ]));
  }

  const host = el('div', { class: 'chart', attrs: { role: 'group', 'aria-label': '每周得分折线，可点某周看原文' } });
  view.charts.push(() => {
    const width = Math.max(240, Math.round(host.clientWidth || 900));
    // 只写入 charts.js 生成的 SVG（内容全部是数字与本地算出的周号），不含任何外部字符串。
    host.innerHTML = lineChart({
      weekly, width, height: chartHeight(), compact: view.compact, tuples: view.tuples,
      scale: view.data.scale_max,
    });
    host.querySelectorAll('.chart-hit').forEach((node) => {
      node.addEventListener('click', () => openWeek(node.dataset.year, node.dataset.week, node));
      node.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        openWeek(node.dataset.year, node.dataset.week, node);
      });
    });
  });

  const notes = [];
  for (const c of view.data.max_score_changes || []) {
    notes.push(el('p', { class: 'annotation', text: `${c.week_start} 起满分 ${c.to}` }));
  }
  return section('近 12 周', fact, [host, ...notes]);
}
function renderMonthlySection(monthly, months) {
  const fact = `提交 ${monthly.reduce((sum, m) => sum + (m ? m.count : 0), 0)} 次`;
  const host = el('div', { class: view.compact ? 'bar-list' : 'chart' });
  view.charts.push(() => {
    if (!view.compact) {
      const width = Math.max(240, Math.round(host.clientWidth || 900));
      host.innerHTML = barChart({ monthly, width, months, scale: view.data.scale_max });
      return;
    }
    mount(host, ...monthly.map((m, i) => el('div', { class: 'bar-list-row' }, [
      el('span', { class: 'bar-list-month num', text: months[i] ? monthLabel(months[i]) : '—' }),
      el('span', { class: 'bar-list-track' }, [el('span', { class: 'bar-list-fill' })]),
      el('span', { class: 'bar-list-avg num', text: m ? oneDec(m.avg_score) : '—' }),
      el('span', { class: 'bar-list-count num', text: `${m ? m.count : 0} 次` }),
    ])));
    // 横条宽度与折线图用同一把尺：服务端给的 scale_max。
    const scale = Number(view.data.scale_max) > 0 ? Number(view.data.scale_max) : 12;
    monthly.forEach((m, i) => {
      const fill = host.children[i] && host.children[i].querySelector('.bar-list-fill');
      if (fill) fill.style.width = `${m ? Math.max(2, (Math.min(m.avg_score, scale) / scale) * 100) : 0}%`;
    });
  });
  return section('近 12 个月', fact, host);
}

function renderLawSection(laws, weeks) {
  const weak = laws.reduce((acc, l) => (
    !acc || (l.answered > 0 && l.rate < acc.rate) ? l : acc), null);
  const rows = LAWS.filter(([id]) => laws.some((l) => l.law === id)).map(([id, name]) => {
    const l = laws.find((x) => x.law === id) || { yes: 0, answered: 0, rate: 0 };
    return { name, yes: l.yes, answered: l.answered, rate: l.rate, weak: weak && weak.law === id };
  });
  return section('四定律', `区间内共 ${weeks} 周`, lawBars(rows));
}

function renderFooter() {
  // 满分变化是条件事件，标注只在图表下方图注出现（见 renderWeeklySection）。
  // 这里不重复：没发生过变化就不该有这类说法，更不能硬编码一个上限数字。
  const link = el('button', { class: 'tlink', text: '导出 CSV', attrs: { type: 'button' }, on: { click: exportCsv } });
  return el('footer', { class: 'trends-foot' }, [
    link,
    el('div', { class: 'foot-notes' }, [
      el('p', { text: '漏填的周不计 0 分，只减少提交次数。' }),
    ]),
  ]);
}

/* ── 导出：先确认会话，避免把用户带去一页 JSON ── */
async function exportCsv() {
  try {
    const session = await get('/admin/session');
    if (!session.authenticated) { toast('导出需要先登录设置页', 'error'); return; }
  } catch (err) {
    toast(errorText(err), 'error');
    return;
  }
  location.href = `/api/v1/export.csv?range=${view.range}`;
}

/* ── 某一周的只读弹层（F2） ── */
function restoreFocus() {
  if (view.trigger) setTimeout(() => view.trigger.focus(), 0);
}

function ensureDialog() {
  if (view.dialog) return view.dialog;
  const close = el('button', { class: 'sheet-close', attrs: { type: 'button', 'aria-label': '关闭' } }, [icon('close', 20)]);
  const body = el('div', { class: 'sheet-scroll sheet-body' });
  const title = el('h2', { class: 'sheet-title', text: '这一周', attrs: { id: 'sheet-title' } });
  const dlg = el('dialog', { class: 'sheet', attrs: { 'aria-labelledby': 'sheet-title' } }, [
    el('div', { class: 'sheet-grip', attrs: { 'aria-hidden': 'true' } }),
    el('div', { class: 'sheet-in' }, [
      el('div', { class: 'sheet-head' }, [title, close]),
      body,
    ]),
  ]);
  close.addEventListener('click', () => { dlg.close(); restoreFocus(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) { dlg.close(); restoreFocus(); } });
  // Esc 与其它关闭路径：close 之后再把焦点还给被点的那个点（延后一帧，避开浏览器自己的焦点还原）
  dlg.addEventListener('close', restoreFocus);
  dlg.addEventListener('cancel', restoreFocus);
  document.body.append(dlg);
  view.dialog = { dlg, title, body, close };
  return view.dialog;
}

async function openWeek(year, week, trigger) {
  const sheet = ensureDialog();
  view.trigger = trigger;
  const label = year && week ? weekLabel(year, week) : '这一周';
  sheet.title.textContent = label;
  mount(sheet.body, el('p', { class: 'muted', text: '正在加载' }));
  if (!sheet.dlg.open) sheet.dlg.showModal();
  sheet.close.focus();


  if (!year || !week) {
    mount(sheet.body, el('p', { class: 'state-text', text: '这一周的周号没有取到，请刷新后重试。' }));
    return;
  }
  try {
    const data = await get(`/weeks/${Number(year)}/${Number(week)}`);
    sheet.title.textContent = `${weekLabel(data.week.iso_year, data.week.iso_week)} · ${data.score} 分`;
    mount(sheet.body, ...renderWeekDetail(data));
  } catch (err) {
    mount(sheet.body, el('p', { class: 'state-text', text: errorText(err) }),
      err.code === 1002
        ? el('p', { class: 'field-hint' }, [el('a', { class: 'tlink', text: '打开设置登录', attrs: { href: '/admin' } })])
        : null);
  }
}

function renderWeekDetail(data) {
  const nodes = [];
  const answers = Array.isArray(data.answers) ? data.answers : [];

  nodes.push(el('div', { class: 'week-answers' }, answers.map((a) => el('div', { class: 'week-answer' }, [
    el('span', { class: 'week-answer-id num', text: a.question_id }),
    el('span', { class: 'week-answer-text', text: a.text }),
    el('span', { class: 'week-answer-val', text: a.value === 1 ? '是' : '否' }),
  ]))));
  // 分级授权：填空（f1–f4）需要会话或该周有效 token。
  // 锁定态必须渲染一条与数据无关的文案——既让用户知道"有内容需登录"，
  // 又不能从文案/高度/空值反推出对方到底写没写（侧信道，机器测不出，只能人工走查）。
  if (data.reflections_locked === true) {
    nodes.push(el('div', { class: 'week-reflect-locked' }, [
      el('p', { class: 'week-reflect-label', text: '四道填空题' }),
      el('p', { class: 'week-reflect-text', text: '这些笔记需要登录后查看' }),
    ]));
    return nodes;
  }
  const labels = { f1: '做得最好的一件事', f2: '最大的阻力', f3: '下周最小可行的一步', f4: '其他' };
  for (const key of ['f1', 'f2', 'f3', 'f4']) {
    const value = (data.reflections || {})[key];
    // 注意：绝不能把 null 渲染成"未填写"。锁定态已在上面提前返回；
    // 走到这里说明有权限，空值就是真的空，但同样不显示"未填写"——保持文案与内容无关。
    if (!value) continue;
    nodes.push(el('div', { class: 'week-reflect' }, [
      el('p', { class: 'week-reflect-label', text: labels[key] }),
      el('p', { class: 'week-reflect-text', text: value }),
    ]));
  }
  return nodes;
}
