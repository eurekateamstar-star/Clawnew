/* ── 台租和活動費怎麼算。伺服器和畫面用同一份，才不會兩邊算得不一樣 ──
   台租一個月一次；活動費照「版」收，開一版每台收一次，一個月可以有好幾版，沒繳的一直掛著。
   機台 x：name 租客、rent 月租、since 從哪個月開始收；新進來的多 from 哪天進來、extra { days, a } 提早幾天多收多少
   場地 d：paid[月][機台] = { n, a 台租, e 多幾天, f 以前跟著台租收的活動費, at, by }；act[版][機台] = [{ n, a, at 有值＝繳了, by, pre 預繳 }] */
const two = n => String(n).padStart(2, '0'), last = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(), utc = s => new Date(`${s}T00:00:00Z`), iso = d => d.toISOString().slice(0, 10);
export const monthOf = t => new Date(t + 8 * 3_600_000).toISOString().slice(0, 7);
/** 多幾天的租金：月租 ÷ 30 × 天數，尾數去掉 */
export const extraOf = (rent, days) => Math.floor(rent / 30 * days / 10) * 10;
/** 那天進來、每月 day 號開始算：第一個完整的月從哪個月開始，前面多幾天 */
export function joinOf(from, day) {
  const s = utc(from); let [y, m] = from.split('-').map(Number), p;
  for (;;) { p = new Date(Date.UTC(y, m - 1, Math.min(day, last(y, m)))); if (p >= s) break; if (++m > 12) { m = 1; y++; } }
  return { since: `${y}-${two(m)}`, days: Math.round((p - s) / 86_400_000) };
}
/** 新台主第一個月的錢要先繳：還沒到那個月，就先看到那個月的 */
export const effMonth = (x, m) => x.from && x.since > m && m >= x.from.slice(0, 7) ? x.since : m;
/** 每個月幾號開始算：這個人自己的日子，沒有就照那間店的，都沒設是 15 號 */
export const dayOf = (men, cfg, s) => name => men?.find(q => q.name === name)?.day?.[s] ?? cfg?.day?.[s] ?? 15;
const EARLY = 2;      // 開始算的前 2 天才變成沒繳
/** 那個月的台租從哪天開始收、哪天變成沒繳 */
export function opens(m, day) { const [y, k] = m.split('-').map(Number), at = Date.UTC(y, k - 1, Math.min(day, last(y, k))); return { at: iso(new Date(at)), ask: iso(new Date(at - EARLY * 86_400_000)) }; }
/** 台租：ok 繳了、b 沒繳、own 不用繳、e 沒人租。day 是 名字 → 幾號開始算，有給才會把還沒到日子的先算繳了（early）；新進來的第一個月要先繳，不等 */
export function rentOf(x, d, m, now, day, today = iso(new Date(Date.now() + 8 * 3_600_000))) {
  const e = effMonth(x, m), p = d.paid[e]?.[x.id];
  if (p && (p.n === x.name || e < now)) return { k: 'ok', m: e, n: p.n, p, a: p.a, e: p.e || 0, f: p.f || 0 };
  if (!x.name || (x.since && e < x.since)) return { k: 'e', m: e, n: '' };
  const o = day && x.rent && !(x.from && e === x.since) && opens(e, day(x.name));
  if (o && today < o.ask) return { k: 'ok', m: e, n: x.name, a: 0, e: 0, f: 0, early: { ...o, a: x.rent } };
  return { k: x.rent ? 'b' : 'own', m: e, n: x.name, a: x.rent || 0, e: x.extra && e === x.since ? x.extra.a : 0, f: 0 };
}
const acts = (id, d) => Object.entries(d.act || {}).flatMap(([v, o]) => (o[id] || []).map(q => ({ v, ...q }))).sort((a, b) => a.v - b.v);
export const actsOwed = (x, d) => x.name ? acts(x.id, d).filter(q => q.n === x.name && !q.at) : [];
export const actsPaid = (id, d, m, name) => acts(id, d).filter(q => q.at && q.n === name && monthOf(q.at) === m);
const sum = l => l.reduce((t, q) => t + q.a, 0);
/** 一台在某個月的樣子。活動費沒繳的只算在這個月，繳了的算在繳錢那個月 */
export function stateOf(x, d, m, now, day) {
  const r = rentOf(x, d, m, now, day), owed = m === now && r.k !== 'e' ? actsOwed(x, d) : [], paid = r.n ? actsPaid(x.id, d, m, r.n) : [];
  return { k: owed.length ? 'b' : r.k, n: r.n, p: r.p, rent: r, owed, paid, early: r.early, due: (r.k === 'b' ? r.a + r.e : 0) + sum(owed), got: (r.k === 'ok' ? r.a + r.e + r.f : 0) + sum(paid) };
}
/** 一間店某個月收了多少：台租算在那個月的，活動費算在繳錢那個月。退租的人繳過的也算 */
export const gotIn = (d, m) => ({ rent: Object.values(d.paid?.[m] ?? {}).reduce((t, p) => t + (p.a || 0) + (p.e || 0), 0), act: Object.values(d.paid?.[m] ?? {}).reduce((t, p) => t + (p.f || 0), 0) + Object.values(d.act ?? {}).flatMap(o => Object.values(o).flat()).reduce((t, q) => t + (q.at && monthOf(q.at) === m ? q.a : 0), 0) });
export const dueIn = (d, m, now, day) => d.items.reduce((t, x) => t + stateOf(x, d, m, now, day).due, 0);
/** 某個人在一間店某個月的帳，計費期間不一樣的分開列。owe 沒繳、ok 繳了 */
export function billsOf(name, d, m, now, numOf = x => x.no ?? x.id.slice(1), day) {
  const G = new Map(), box = () => ({ nos: [], rent: 0, extra: 0, days: 0, fee: 0, acts: {}, at: 0 });
  const ids = new Set([...d.items.filter(x => x.name === name).map(x => x.id), ...Object.entries(d.paid[m] || {}).filter(([, p]) => p.n === name).map(([id]) => id), ...(m <= now ? Object.values(d.act || {}).flatMap(o => Object.entries(o).filter(([, l]) => l.some(q => q.n === name && q.at && monthOf(q.at) === m)).map(([id]) => id)) : [])]);
  for (const id of ids) {
    const x = d.items.find(q => q.id === id) ?? { id }, mine = x.name === name, r = mine ? rentOf(x, d, m, now, day) : { k: d.paid[m]?.[id]?.n === name ? 'ok' : 'e', m, p: d.paid[m]?.[id], a: d.paid[m]?.[id]?.a, e: d.paid[m]?.[id]?.e || 0, f: d.paid[m]?.[id]?.f || 0 };
    const owed = mine && m === now && r.k !== 'e' ? actsOwed(x, d) : [], paid = actsPaid(id, d, m, name), rent = (r.k === 'b' || (r.k === 'ok' && r.p?.n === name)); if (!rent && !owed.length && !paid.length) continue;
    const first = mine && x.extra && r.m === x.since, key = `${r.m}|${first ? x.from : ''}`; if (!G.has(key)) G.set(key, { m: r.m, ...(first && { from: x.from }), owe: box(), ok: box() }); const g = G.get(key);
    const put = (b, l) => { for (const q of l) { b.fee += q.a; b.acts[q.v] = (b.acts[q.v] || 0) + q.a; } };
    if (r.k === 'b' || owed.length) { g.owe.nos.push(numOf(x)); if (r.k === 'b') { g.owe.rent += r.a; g.owe.extra += r.e; if (r.e) g.owe.days = x.extra.days; } put(g.owe, owed); }
    if ((r.k === 'ok' && r.p?.n === name) || paid.length) { g.ok.nos.push(numOf(x)); if (r.k === 'ok' && r.p?.n === name) { g.ok.rent += r.a; g.ok.extra += r.e; if (r.e && x.extra) g.ok.days = x.extra.days; g.ok.fee += r.f; g.ok.at = Math.max(g.ok.at, r.p.at || 0); } put(g.ok, paid); g.ok.at = Math.max(g.ok.at, ...paid.map(q => q.at)); }
  }
  return [...G.values()].map(g => { for (const k of ['owe', 'ok']) { if (!g[k].nos.length) g[k] = null; else { g[k].nos.sort((a, b) => a - b); g[k].acts = Object.entries(g[k].acts).map(([v, a]) => ({ v, a })); } } return g; });
}
