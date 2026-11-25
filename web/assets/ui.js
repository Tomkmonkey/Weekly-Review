/* ui.js — 三页共用的骨架块（顶部条 / 页面容器 / 状态块）。
   只做结构，不含业务判断。依赖 dom.js 与 format.js。 */

import { el } from './dom.js';
import { weekRange, weekLabel } from './format.js';

/** .wrap 主容器 */
export function pageMain(children) {
  return el('main', { class: 'wrap' }, children);
}

/** 填写页顶部条：左「第 N 周」，右日期区间（<480 去年份） */
export function weekTopbar(week) {
  if (!week) return null;
  const range = weekRange(week);
  return el('header', { class: 'topbar' }, [el('div', { class: 'wrap' }, [
    el('div', { class: 'weekbar-in' }, [
      el('p', {
        class: 'weekbar-week',
        text: `第 ${week.iso_week} 周`,
        attrs: { title: weekLabel(week.iso_year, week.iso_week) },
      }),
      el('p', { class: 'weekbar-range num' }, [
        el('span', { class: 'range-full', text: range.full }),
        el('span', { class: 'range-short', text: range.short }),
      ]),
    ]),
  ])]);
}

/** 趋势页顶部条：字标 + 两个文字链，当前页用下缘实线（不是 pill） */
export function navTopbar(current) {
  const link = (href, label, key) => el('a', {
    class: 'tlink',
    text: label,
    attrs: { href, 'aria-current': current === key ? 'page' : null },
  });
  return el('header', { class: 'topbar' }, [el('div', { class: 'wrap' }, [
    el('div', { class: 'topbar-in' }, [
      el('a', { class: 'topbar-brand', text: '周会', attrs: { href: '/trends' } }),
      el('nav', { class: 'topbar-nav', attrs: { 'aria-label': '主导航' } }, [
        link('/trends', '趋势', 'trends'),
        link('/admin', '设置', 'admin'),
      ]),
    ]),
  ])]);
}

/** 整页状态块：一句事实 + 一句下一步。不画框、不放插画。 */
export function stateBlock({ title, text, lines, actions }) {
  const body = [];
  if (text) body.push(el('p', { class: 'state-text', text }));
  for (const line of [].concat(lines || [])) if (line) body.push(line);
  if (actions && actions.length) body.push(el('div', { class: 'state-actions' }, actions));
  return el('div', { class: 'state' }, [el('h1', { class: 'state-title', text: title }), ...body]);
}
