/* ── 兌幣機的錢。伺服器和測試用同一份 ──
   機器裡的錢＝硬幣＋鈔票。客人拿鈔票換硬幣，總數不會變；把鈔票拿出來會少，補幣進去會多。
   紀錄：{ t:'set', a 機器裡實際有多少 } 或 { t:'day', out 拿出來的鈔票, in 補進去的幣 }，都有 at、by、byId。照時間一筆一筆算下來，刪掉一筆後面會自己重算 */
const DAY = 86_400_000, no = t => Math.floor((t + 8 * 3_600_000) / DAY);
export const dayOf = t => new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
export function coinView(log, now = Date.now()) {
  let left = null; const l = log.map(e => { const was = left; left = e.t === 'set' ? e.a : left - e.out + e.in; return { ...e, left, ...(e.t === 'set' && was !== null && { diff: e.a - was }) }; });
  // 平均一天換多少：最近 30 天拿出來的鈔票，除以從前一次點錢到最後一次隔了幾天。中間幾天沒點也不會算錯
  const from = l.findIndex(e => e.t === 'day' && no(e.at) > no(now) - 30), use = from < 0 ? [] : l.slice(from).filter(e => e.t === 'day'), days = use.length ? Math.max(1, no(use.at(-1).at) - no(l[Math.max(0, from - 1)].at)) : 0, avg = days ? Math.round(use.reduce((t, e) => t + e.out, 0) / days) : null;
  const bars = Array.from({ length: 14 }, (_, i) => { const d = no(now) - 13 + i, q = l.filter(e => e.t === 'day' && no(e.at) === d); return { d: new Date(d * DAY).toISOString().slice(5, 10), out: q.length ? q.reduce((t, e) => t + e.out, 0) : null }; });
  const mon = dayOf(now).slice(0, 7);
  return { left, avg, days, last: avg && left !== null ? Math.floor(left / avg) : null, today: l.some(e => e.t === 'day' && no(e.at) === no(now)), month: l.filter(e => e.t === 'day' && dayOf(e.at).startsWith(mon)).reduce((t, e) => t + e.out, 0), bars, log: l.slice(-60).reverse() };
}
