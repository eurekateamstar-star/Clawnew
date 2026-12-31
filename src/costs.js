import { randomUUID } from 'node:crypto';
import { dueIn, gotIn, monthOf } from '../public/bill.js';
import { HttpError } from './firestore.js';

/* ── 房租、水電、買貨、公版費：開店的成本，加上台租和活動費收了多少，給損益報表用。
   跟店長看得到的「店裡支出」分開放，只有場主和管理員看得到。公司台收幣和獎由畫面算（跟首頁同一套），這裡不算 ── */
export const COST = { rent: '房租', power: '水電', goods: '買貨', pub: '公版費', etc: '其他' };
const MAX = 10_000_000, bad = m => new HttpError(400, m), MON = /^20\d{2}-(0[1-9]|1[0-2])$/;
const DATE = v => typeof v === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).getTime() > 0 && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const back = (m, n) => { const [y, k] = m.split('-').map(Number); return new Date(Date.UTC(y, k - 1 - n, 1)).toISOString().slice(0, 7); };
/** 開新的一版自動記的公版費：公司台幾台 × 那一版的活動費。沒有另外存一筆，從版數算出來 */
const auto = (cfg, ids) => ids.flatMap(s => (cfg.vers?.[s] ?? []).filter(v => v.own && v.fee).map(v => ({ id: `v-${s}-${v.v}`, at: v.at, s, k: 'pub', a: v.own * v.fee, d: new Date(v.at + 288e5).toISOString().slice(0, 10), by: v.by ?? '', n: `第 ${v.v} 版・${v.own} 台`, auto: true })));
export function costRoutes(api, { canEdit, signer, boss, clean, feeOf, mine }) {
  const shops = async c => { const s = await c.var.store.machines(c.var.user.ledger); return s?.stores?.length ? s.stores : [{ id: 'S0', name: s?.shop?.branch ?? '' }]; };
  const report = async c => {
    const u = c.var.user, now = monthOf(Date.now()), q = c.req.query('m'), m = MON.test(q ?? '') && q <= now ? q : now, months = [5, 4, 3, 2, 1, 0].map(n => back(m, n)), list = await shops(c);
    const [{ floors, cfg }, ...years] = await Promise.all([c.var.store.tenants(u.ledger, list.map(x => x.id)), ...[...new Set(months.map(k => k.slice(0, 4)))].map(y => c.var.store.costs(u.ledger, y))]);
    return c.json({ now, m, months, edit: u.role === 'dev' || !!u.edit,
      shops: list.map(x => { const f = floors[x.id]; return { id: x.id, name: x.name || '', own: (f?.items ?? []).filter(i => mine.includes(i.name)).length, fee: feeOf(cfg, x.id), due: f ? dueIn(f, m, now) : 0, got: Object.fromEntries(months.map(k => [k, f ? gotIn(f, k) : { rent: 0, act: 0 }])) }; }),
      list: [...years.flat(), ...auto(cfg, list.map(x => x.id))].filter(e => months.includes(e.d.slice(0, 7))).sort((a, b) => b.d.localeCompare(a.d) || b.at - a.at) });
  };
  api.get('/costs', boss, report);
  api.post('/costs', boss, canEdit, async c => {
    const d = await c.req.json().catch(() => null), u = c.var.user, ids = (await shops(c)).map(x => x.id), to = d?.stores;
    if (!Array.isArray(to) || !to.length || new Set(to).size !== to.length || !to.every(s => ids.includes(s))) throw bad('請選哪一間店');
    if (!Object.hasOwn(COST, d.k)) throw bad('請選是哪一種支出'); if (!Number.isInteger(d.a) || d.a < to.length || d.a > MAX) throw bad('金額不正確'); if (!DATE(d.d)) throw bad('日期不正確'); if (typeof (d.n ?? '') !== 'string' || (d.n ?? '').length > 60) throw bad('備註太長了');
    // 幾間店平分：除不盡的零頭放第一間，加起來才會剛好
    const each = Math.floor(d.a / to.length), at = Date.now();
    await c.var.store.editCosts(u.ledger, d.d.slice(0, 4), l => { to.forEach((s, i) => l.push({ id: randomUUID(), at, s, k: d.k, a: each + (i ? 0 : d.a - each * to.length), d: d.d, by: signer(u), ...((d.n ?? '').trim() && { n: clean(d.n.trim()) }) })); });
    return report(c);
  });
  api.delete('/costs/:year/:id', boss, canEdit, async c => {
    const { year, id } = c.req.param(); if (!/^20\d{2}$/.test(year)) throw bad('資料不正確');
    const v = /^v-(\w+)-(\d+)$/.exec(id);      // 自動記的：那一版還在，只是公司台不算錢
    if (v) { await c.var.store.editTenants(c.var.user.ledger, (await shops(c)).map(x => x.id), ({ cfg }) => { const e = (Object.hasOwn(cfg.vers ?? {}, v[1]) ? cfg.vers[v[1]] : []).find(q => String(q.v) === v[2] && q.own); if (!e) throw new HttpError(404, '這筆已經刪掉了'); delete e.own; }); return report(c); }
    await c.var.store.editCosts(c.var.user.ledger, year, l => { const i = l.findIndex(e => e.id === id); if (i < 0) throw new HttpError(404, '這筆已經刪掉了'); l.splice(i, 1); });
    return report(c);
  });
}
