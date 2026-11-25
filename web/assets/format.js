/* format.js — 日期区间 / 百分比 / 等宽数字的显示格式。不 import 任何模块。
   时间一律按服务端本地偏移的 ISO 字符串「切片」显示，不做时区换算
   （SPEC §4.1：时间输出带偏移，如 2026-11-23T08:00:00+08:00）。 */

const pad2 = (n) => (n < 10 ? `0${n}` : String(n));

/** 'YYYY-MM-DD' → {y,m,d}（纯数值，不经过 Date，避免时区漂移） */
export function parseYMD(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return { y, m, d };
}

export function addDays(ymd, days) {
  const { y, m, d } = parseYMD(ymd);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** 顶部条右侧的日期区间：桌面 2026-11-16 — 11-22；<480 缩成 11-16 — 11-22 */
export function weekRange(week) {
  const start = String(week.week_start);
  const end = week.week_end || addDays(start, 6);
  const s = parseYMD(start);
  const e = parseYMD(end);
  return {
    full: `${s.y}-${pad2(s.m)}-${pad2(s.d)} — ${pad2(e.m)}-${pad2(e.d)}`,
    short: `${pad2(s.m)}-${pad2(s.d)} — ${pad2(e.m)}-${pad2(e.d)}`,
  };
}

export const weekLabel = (isoYear, isoWeek) => `${isoYear}-W${pad2(isoWeek)}`;

/** ISO 8601 的年周数：1 月 1 日是周四 → 53 周；闰年且 1 月 1 日是周三 → 53 周 */
export function isoWeeksInYear(year) {
  const jan1 = new Date(Date.UTC(year, 0, 1)).getUTCDay();
  return jan1 === 4 || (jan1 === 3 && isLeap(year)) ? 53 : 52;
}

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * 把 trends 接口的 weekly 数组补齐成逐周的 (iso_year, iso_week) 元组。
 * 接口里未提交的周是 null（只有周号，没有周标识），所以以任一有数据的点为锚，
 * 按 ISO 周序前后推算。返回数组里可能含 null（整段无数据时）。
 */
export function weekTuples(weekly) {
  const list = Array.isArray(weekly) ? weekly : [];
  const out = new Array(list.length).fill(null);
  let anchor = -1;
  list.forEach((item, i) => { if (anchor < 0 && item && item.iso_week) anchor = i; });

  if (anchor >= 0) {
    const { iso_year: y0, iso_week: w0 } = list[anchor];
    out[anchor] = { iso_year: y0, iso_week: w0 };
    for (let i = anchor + 1; i < list.length; i += 1) {
      const prev = out[i - 1];
      const limit = isoWeeksInYear(prev.iso_year);
      out[i] = prev.iso_week >= limit
        ? { iso_year: prev.iso_year + 1, iso_week: 1 }
        : { iso_year: prev.iso_year, iso_week: prev.iso_week + 1 };
    }
    for (let i = anchor - 1; i >= 0; i -= 1) {
      const next = out[i + 1];
      out[i] = next.iso_week <= 1
        ? { iso_year: next.iso_year - 1, iso_week: isoWeeksInYear(next.iso_year - 1) }
        : { iso_year: next.iso_year, iso_week: next.iso_week - 1 };
    }
    return out;
  }

  // 整段没有数据：若最后一条带 info（接口偶有只给周号的实现）就退回按尾对齐，否则全 null。
  const last = list[list.length - 1];
  if (last && last.iso_week) out[list.length - 1] = { iso_year: last.iso_year, iso_week: last.iso_week };
  return out;
}

export const weekShort = (isoWeek) => `W${pad2(isoWeek)}`;

/** '2026-09' → '9月' */
export function monthLabel(ym) {
  const m = Number(String(ym).split('-')[1]);
  return `${m}月`;
}

/**
 * 把 trends 接口的 monthly 数组补齐成逐月的 'YYYY-MM'。
 * 无提交的月是 null（接口只给空位），以任一有数据的月为锚前后推算，
 * 这样「这个月没提交」仍然能显示月份名与「0 次」，而不是一排破折号。
 */
export function monthKeys(monthly) {
  const list = Array.isArray(monthly) ? monthly : [];
  const out = new Array(list.length).fill(null);
  let anchor = -1;
  list.forEach((m, i) => { if (anchor < 0 && m && m.ym) anchor = i; });
  if (anchor < 0) return out;
  out[anchor] = String(list[anchor].ym);
  for (let i = anchor + 1; i < list.length; i += 1) {
    const [y, m] = out[i - 1].split('-').map(Number);
    out[i] = m >= 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`;
  }
  for (let i = anchor - 1; i >= 0; i -= 1) {
    const [y, m] = out[i + 1].split('-').map(Number);
    out[i] = m <= 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`;
  }
  return out;
}

export const pct = (rate) => `${Math.round((Number(rate) || 0) * 100)}%`;
export const oneDec = (n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(1) : '—');

/** '2026-11-23T08:12:44+08:00' → '2026-11-23 08:12' */
export function dateTime(iso) {
  if (!iso) return '—';
  const s = String(iso);
  return `${s.slice(0, 10)} ${s.slice(11, 16)}`;
}

/** '2026-11-23T08:12:44+08:00' → '08:12' */
export function timeHM(iso) {
  if (!iso) return '—';
  return String(iso).slice(11, 16) || '—';
}

export const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
