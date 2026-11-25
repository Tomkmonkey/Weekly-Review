/* charts.js — 手写 SVG / DOM 图形，零依赖、零图表库（DESIGN §4.1）。
   只吃数字与已算好的标签，不接受任何 HTML 字符串。 */

import { weekShort, monthLabel } from './format.js';

// y 轴上限只能来自服务端 data.scale_max（题库总题数，含已停用题）。
// 这里只做字段缺失时的兜底，禁止对 weekly 做 Math.max 之类的聚合——
// 那会让尺子跟着量的东西伸缩：含满分 11 周的区间会把 12 分的点顶出轴外。
const scaleOf = (v) => (Number(v) > 0 ? Number(v) : 12);

const esc = (v) => String(v).replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
));

/**
 * 折线图（带缺口，不补 0）。
 * @param {{weekly: Array, width: number, height: number, compact: boolean, tuples: Array}} opt
 */
export function lineChart({ weekly, width, height, compact, tuples, scale }) {
  const maxScore = scaleOf(scale);
  const left = compact ? 28 : 40;
  const topInset = 8;
  const labelRow = 28; // x 轴标签单独留一行，避免溢出到下一块内容
  const totalH = height + labelRow;
  const n = weekly.length;
  const plotW = Math.max(1, width - left);
  const plotH = Math.max(1, height - topInset);
  const step = n > 1 ? plotW / (n - 1) : plotW;
  const xFor = (i) => (n > 1 ? left + i * step : left + plotW / 2);
  const yFor = (v) => topInset + (1 - Math.min(Number(v) || 0, maxScore) / maxScore) * plotH;

  const parts = [];
  parts.push(`<svg viewBox="0 0 ${width} ${totalH}" width="${width}" height="${totalH}" role="img" aria-label="近区间内每周得分折线，满分 ${maxScore}">`);

  // 3 条水平网格线：满分 / 半分 / 0，最下方 0 那条用基线色
  for (const v of [maxScore, maxScore / 2, 0]) {
    const y = yFor(v);
    const cls = v === 0 ? 'chart-base' : 'chart-grid';
    parts.push(`<line class="${cls}" x1="${left}" y1="${y}" x2="${width}" y2="${y}"/>`);
    parts.push(`<text class="chart-axis" x="${left - 8}" y="${y}" text-anchor="end" dominant-baseline="middle">${v}</text>`);
  }

  // 连续段各一条路径；孤立单周不画线（零长度路径在图上等于消失）
  let run = [];
  const flush = () => {
    if (run.length >= 2) {
      const d = run.map((i, k) => `${k === 0 ? 'M' : 'L'}${xFor(i).toFixed(2)} ${yFor(weekly[i].score).toFixed(2)}`).join(' ');
      parts.push(`<path class="chart-line" d="${d}"/>`);
    }
    run = [];
  };
  weekly.forEach((item, i) => {
    if (item) run.push(i);
    else flush();
  });
  flush();

  // 点 + 命中区（点本体只有 6px，不可点）
  const hitW = compact ? Math.max(8, step) : 32;
  weekly.forEach((item, i) => {
    if (!item) return;
    const t = tuples && tuples[i];
    const label = t ? `${t.iso_year}-${weekShort(t.iso_week)} 得分 ${item.score}` : `得分 ${item.score}`;
    const cx = xFor(i);
    const cy = yFor(item.score);
    parts.push(`<rect class="chart-hit" x="${(cx - hitW / 2).toFixed(2)}" y="${Math.max(0, cy - 22).toFixed(2)}" width="${hitW.toFixed(2)}" height="44" fill="transparent" tabindex="0" role="button" data-year="${t ? t.iso_year : ''}" data-week="${t ? t.iso_week : ''}" aria-label="${esc(label)}"/>`);
    parts.push(`<circle class="chart-point" cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="3"/>`);
  });

  // x 轴标签：桌面 4 个，<768 3 个（12 个在 375px 上必重叠）
  const idx = compact ? [0, Math.round((n - 1) / 2), n - 1] : [0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1];
  const seen = new Set();
  for (const i of idx) {
    if (i < 0 || i >= n || seen.has(i)) continue;
    seen.add(i);
    const t = tuples && tuples[i];
    const label = t ? weekShort(t.iso_week) : '—';
    const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    parts.push(`<text class="chart-axis" x="${xFor(i).toFixed(2)}" y="${height + 20}" text-anchor="${anchor}">${label}</text>`);
  }

  parts.push('</svg>');
  return parts.join('');
}

/**
 * 十二个月柱状：柱高区 120，柱顶周均分，柱下 8 月标签，再下 4 「N 次」。
 * @param {{monthly: Array, width: number}} opt
 */
export function barChart({ monthly, width, months, scale }) {
  const maxScore = scaleOf(scale);
  const list = Array.isArray(monthly) ? monthly : [];
  const n = list.length || 12;
  const slot = width / n;
  const barW = Math.max(4, slot * 0.56);
  const baseY = 120;
  const height = 168;
  const parts = [`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="近十二个月的周均分柱状图">`];
  parts.push(`<line class="chart-base" x1="0" y1="${baseY}" x2="${width}" y2="${baseY}"/>`);

  list.forEach((m, i) => {
    const cx = slot * i + slot / 2;
    if (m) {
      const maxH = baseY - 16; // 顶部留 16px 给「柱顶周均分」标签，避免压在柱身上
      const h = Math.max(2, (Math.min(Number(m.avg_score) || 0, maxScore) / maxScore) * maxH);
      const top = baseY - h;
      parts.push(`<rect class="chart-bar" x="${(cx - barW / 2).toFixed(2)}" y="${top.toFixed(2)}" width="${barW.toFixed(2)}" height="${h.toFixed(2)}"/>`);
      parts.push(`<text class="chart-axis" x="${cx.toFixed(2)}" y="${(top - 6).toFixed(2)}" text-anchor="middle">${Number(m.avg_score).toFixed(1)}</text>`);
    } else {
      parts.push(`<text class="chart-axis" x="${cx.toFixed(2)}" y="${baseY - 6}" text-anchor="middle">—</text>`);
    }
    const key = months && months[i] ? months[i] : (m ? m.ym : null);
    const label = key ? monthLabel(key) : '—';
    parts.push(`<text class="chart-axis" x="${cx.toFixed(2)}" y="${baseY + 20}" text-anchor="middle">${esc(label)}</text>`);
    parts.push(`<text class="chart-axis" x="${cx.toFixed(2)}" y="${baseY + 38}" text-anchor="middle">${m ? `${m.count} 次` : '0 次'}</text>`);
  });

  parts.push('</svg>');
  return parts.join('');
}

/**
 * 四定律横向刻度轨（DOM 而非 SVG：轨是 1px 线 + 6px 填充段）。
 * @param {Array<{name:string, rate:number, yes:number, answered:number, weak:boolean}>} rows
 */
export function lawBars(rows) {
  const box = document.createElement('div');
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'law-row';

    const name = document.createElement('div');
    name.className = 'law-name';
    name.textContent = r.name;

    const track = document.createElement('div');
    track.className = 'law-track';
    const fill = document.createElement('div');
    fill.className = 'law-fill';
    fill.style.width = `${Math.max(0, Math.min(1, Number(r.rate) || 0)) * 100}%`;
    track.append(fill);

    const pct = document.createElement('div');
    pct.className = r.weak ? 'law-pct law-pct-weak' : 'law-pct';
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = `${Math.round((Number(r.rate) || 0) * 100)}%`;
    pct.append(num);
    if (r.weak) {
      const tag = document.createElement('span');
      tag.className = 'law-weak';
      tag.textContent = '最弱';
      pct.append(tag);
    }

    const count = document.createElement('div');
    count.className = 'law-count';
    count.textContent = `是 ${r.yes} 次 / 共 ${r.answered} 次`;

    row.append(name, track, pct, count);
    box.append(row);
  }
  return box;
}
