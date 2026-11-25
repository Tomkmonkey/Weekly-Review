// 仅用于本地视觉验收的演示数据生成器。不属于产品代码。
// 写入 data-dev/app.db：当前周 token + 过去 10 周的提交记录。
import Database from 'better-sqlite3';
import { randomBytes, createHash } from 'node:crypto';

const db = new Database('./data-dev/app.db');
const now = Date.now();
const DAY = 86400000;

const token = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('hex');

// 1 当前周：给它一个有效 token
const cur = db.prepare('SELECT * FROM weeks ORDER BY iso_week DESC LIMIT 1').get();
db.prepare('UPDATE weeks SET token_hash=?, token_expires_at=? WHERE id=?')
  .run(hash, now + 7 * DAY, cur.id);

// 2 历史 10 周
const qs = db.prepare('SELECT id, law, seq, text FROM questions ORDER BY law, seq').all();
// 每定律的答"是"概率，制造差异：L1 最强、L3 最弱
const lawRate = { L1: 0.92, L2: 0.62, L3: 0.31, L4: 0.70 };
const filler = [
  ['把早上的四十分钟留给写作，手机放在另一个房间', '周三加班到十一点，第二天没能起来', '先把鞋放到门口，只要求自己写十分钟', ''],
  ['连续五天按计划做了，周末也没断', '晚上开会太多，回到家已经没力气', '把运动和晚饭绑定，吃完就走二十分钟', '这周睡得比上周好'],
  ['完成了四次，比上周多一次', '出差三天，节奏全乱了', '出差也带跑鞋，只跑十分钟也算', ''],
  ['把最难的那件事放在早上第一件做', '一直在等"状态好一点"再开始', '不等状态，先做两分钟', ''],
  ['记录了一次中断的原因，第二次没让它断', '连续两天没做，第三天接回来了', '把提醒放在日历里，和晨会放一起', ''],
];

const insWeek = db.prepare(`INSERT INTO weeks
  (iso_year, iso_week, week_start, sent_at, submitted_at, score, max_score, created_at, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?)`);
const insAns = db.prepare('INSERT INTO answers (week_id, question_id, value, text_snapshot, law, seq) VALUES (?,?,?,?,?,?)');
const insRef = db.prepare('INSERT INTO reflections (week_id, f1, f2, f3, f4, created_at, updated_at) VALUES (?,?,?,?,?,?,?)');

let made = 0;
for (let back = 10; back >= 1; back--) {
  const ws = new Date(Date.parse(cur.week_start + 'T00:00:00Z') - back * 7 * DAY);
  const iso = isoWeek(ws);
  if (db.prepare('SELECT 1 FROM weeks WHERE iso_year=? AND iso_week=?').get(iso.y, iso.w)) continue;

  // 用周号做确定性抖动，避免每次跑出来不一样
  const ans = qs.map((q, i) => {
    const base = lawRate[q.law];
    const jitter = ((iso.w * 7 + i * 13) % 100) / 100 - 0.5;
    return { ...q, v: base + jitter > 0.5 ? 1 : 0 };
  });
  const score = ans.reduce((s, a) => s + a.v, 0);
  const submitted = Date.parse(ws.toISOString().slice(0, 10) + 'T08:12:00Z');
  const id = insWeek.run(iso.y, iso.w, ws.toISOString().slice(0, 10), submitted - 3600000, submitted, score, qs.length, submitted, submitted).lastInsertRowid;
  for (const a of ans) insAns.run(id, a.id, a.v, a.text, a.law, a.seq);
  const f = filler[back % filler.length];
  insRef.run(id, f[0], f[1], f[2], f[3] || null, submitted, submitted);
  made++;
}

function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return { y: t.getUTCFullYear(), w: Math.ceil(((t - y0) / DAY + 1) / 7) };
}

console.log(`seeded ${made} weeks`);
console.log(`FILL_TOKEN=${token}`);
console.log(`current week: ${cur.iso_year}-W${cur.iso_week} start ${cur.week_start}`);
