import { randomUUID } from 'node:crypto';
import { coinView } from '../public/coin-calc.js';
import { HttpError } from './firestore.js';

/* ── 兌幣機裡有多少錢：每天點拿出來的鈔票、記補了多少幣。只是知道錢在哪、一天換多少，不算進收入和支出 ── */
const KEEP = 800, MAX = 10_000_000, int = v => Number.isInteger(v) && v >= 0 && v <= MAX, bad = m => new HttpError(400, m);
export function coinRoutes(api, { canEdit, signer }) {
  const shops = async c => {
    const u = c.var.user, s = await c.var.store.machines(u.ledger), list = (s?.stores?.length ? s.stores : [{ id: 'S0', name: s?.shop?.branch ?? '' }]).filter(x => u.role !== 'staff' || u.stores.includes(x.id)), ids = list.map(x => x.id);
    const [{ floors }, logs] = await Promise.all([c.var.store.tenants(u.ledger, ids), Promise.all(ids.map(id => c.var.store.coins(u.ledger, id)))]);
    // 地圖上放幾台兌幣機就有幾台，照號碼排；地圖還沒放的先給一台
    return list.map((x, i) => { const l = (floors[x.id]?.items ?? []).filter(q => q.id[0] === 'C').map(q => q.id).sort((a, b) => a.slice(1) - b.slice(1)); return { id: x.id, name: x.name || '', logs: logs[i], ms: l.length ? l : ['C1'] }; });
  };
  const list = async c => { const u = c.var.user; return c.json({ edit: u.role === 'dev' || !!u.edit, shops: (await shops(c)).map(s => ({ id: s.id, name: s.name, ms: s.ms.map((id, i) => { const v = coinView(s.logs[id] ?? []); return { id, n: s.ms.length > 1 ? `兌幣機 ${i + 1}` : '兌幣機', ...v, log: v.log.map(({ byId, ...e }) => ({ ...e, by: e.by || '場主', mine: u.role !== 'staff' || byId === u.code })) }; }) })) }); };
  const at = async c => { const { store, id } = c.req.param(), s = (await shops(c)).find(x => x.id === store); if (!s) throw new HttpError(403, '你不能看這間店'); if (!s.ms.includes(id)) throw new HttpError(404, '找不到這台兌幣機，地圖可能改過了'); return { store, id }; };
  api.get('/coins', list);
  api.post('/coins/:store/:id', canEdit, async c => {
    const { store, id } = await at(c), d = await c.req.json().catch(() => null), u = c.var.user, e = { id: randomUUID(), at: Date.now(), by: signer(u), byId: u.code };
    if (d?.t === 'set') { if (!int(d.a)) throw bad('金額不正確'); Object.assign(e, { t: 'set', a: d.a }); }
    else if (d?.t === 'day') { if (!int(d.out) || !int(d.in)) throw bad('金額不正確'); if (!d.out && !d.in) throw bad('先寫拿出多少鈔票，或補了多少幣'); Object.assign(e, { t: 'day', out: d.out, in: d.in }); } else throw bad('資料格式不正確');
    await c.var.store.editCoins(u.ledger, store, x => {
      const l = x[id] ??= [], left = coinView(l).left;
      if (e.t === 'day' && left === null) throw new HttpError(409, '先寫機器裡現在有多少錢');
      if (e.t === 'day' && e.out > left) throw new HttpError(409, `機器裡只有 ${left.toLocaleString('en-US')}，拿不出這麼多。先按「實際點過」改成對的金額`);
      // 太舊的收掉：從那時候剩多少接下去，算出來才會一樣
      l.push(e); if (l.length > KEEP) { const cut = l.length - KEEP, was = l[cut], a = coinView(l.slice(0, cut + 1)).left; l.splice(0, cut + 1, { id: was.id, at: was.at, by: was.by, byId: was.byId, t: 'set', a }); }
    });
    return list(c);
  });
  api.delete('/coins/:store/:id/:log', canEdit, async c => {
    const { store, id } = await at(c), u = c.var.user, k = c.req.param('log');
    await c.var.store.editCoins(u.ledger, store, x => { const l = x[id] ?? [], i = l.findIndex(e => e.id === k); if (i < 0) throw new HttpError(404, '這筆已經刪掉了'); if (u.role === 'staff' && l[i].byId !== u.code) throw new HttpError(403, '只能刪自己記的，要刪請找管理員'); if (!i && l.length > 1 && l[1].t !== 'set') throw new HttpError(409, '第一筆不能刪，後面都是從它算的。金額不對就按「實際點過」'); l.splice(i, 1); });
    return list(c);
  });
}
