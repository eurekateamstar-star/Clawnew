import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { hash } from './auth.js';
import { HttpError } from './firestore.js';
import { myMenu, syncLater } from './menu.js';

/* ── 台主專區：租客自己登入看自己的台、每個月繳了沒。這裡的人不一定有記帳權限，只給他自己的資料 ── */
export const FEE = 500;                                   // 活動費沒設定過時，每台一個月
export const LIFF_URL = 'https://liff.line.me/2013455279-drsY2lEu';      // 和 public/db.js 的 LIFF_ID 同一個
export const feeOf = (cfg, s) => cfg?.fee?.[s] ?? FEE;
export const monthNow = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 7);
const numOf = x => String(x.no ?? x.id.slice(1)).padStart(2, '0'), byNo = (a, b) => Number(a) - Number(b);
const back = (m, n) => { const [y, k] = m.split('-').map(Number), d = new Date(Date.UTC(y, k - 1 - n, 1)); return d.toISOString().slice(0, 7); };
export const boundTo = (men, id) => men.find(x => x.links?.some(l => l.id === id));

/** 每台現在能看的狀況：只留目前租客傳的照片，換人租就看不到上一個人的。不給 LINE 編號 */
export function careFor({ men, floors }, care) {
  const out = {};
  for (const [s, f] of Object.entries(floors)) for (const x of f?.items ?? []) {
    const q = care?.[s]?.[x.id]; if (!q) continue; const own = new Set((men.find(m => m.name === x.name)?.links ?? []).map(l => l.id)), pic = p => ({ id: p.id, at: p.at, n: p.n }), o = {};
    if (q.fix) { const { by, told, key, ...fix } = q.fix; o.fix = fix; }
    if (q.face && own.has(q.face.by)) o.face = pic(q.face);
    const fill = (q.fill ?? []).filter(p => own.has(p.by)).map(pic); if (fill.length) o.fill = fill;
    if (q.done) o.done = q.done;
    if (Object.keys(o).length) (out[s] ??= {})[x.id] = o;
  }
  return out;
}

/** 某個台主的台和最近 12 個月的繳費。判斷規則和畫面上的 flSt 一樣 */
export function tenantView(name, { men, floors, cfg }, stores, raw) {
  const care = careFor({ men, floors }, raw), shown = n => men.find(m => m.name === n)?.links?.[0]?.n ?? n;
  const now = monthNow(), man = men.find(x => x.name === name);
  const shops = stores.map(s => ({ s, d: floors[s.id] })).filter(q => q.d), own = shops.map(({ s, d }) => ({ s, d, xs: d.items.filter(x => x.name === name) }));
  const months = [];
  for (let i = 0; i < 12; i++) {
    const m = back(now, i), list = [];
    for (const { s, d, xs } of own) {
      const p = d.paid[m] ?? {}, ok = Object.entries(p).filter(([, q]) => q.n === name).map(([id, q]) => ({ no: numOf(d.items.find(x => x.id === id) ?? { id }), a: q.a, f: q.f ?? 0, at: q.at }));
      const owe = xs.filter(x => x.rent && !(x.since && m < x.since) && !p[x.id]).map(x => ({ no: numOf(x), a: x.rent, f: feeOf(cfg, s.id) }));
      if (!ok.length && !owe.length) continue;
      const sum = (l, k) => l.reduce((t, q) => t + q[k], 0), nos = l => l.map(q => q.no).sort(byNo);
      list.push({ store: s.name, owe: owe.length ? { nos: nos(owe), rent: sum(owe, 'a'), fee: sum(owe, 'f') } : null, ok: ok.length ? { nos: nos(ok), rent: sum(ok, 'a'), fee: sum(ok, 'f'), at: Math.max(...ok.map(q => q.at)) } : null, day: man?.day?.[s.id] ?? cfg?.day?.[s.id] ?? 15, ver: cfg?.ver?.[s.id] ?? '' });
    }
    if (list.length) months.push({ m, list });
  }
  /** 場地圖：每台寫誰租的、有沒有在修、回補圖；別人的錢、圖面和報修內容不給 */
  const map = ({ s, d, xs }) => ({ v: d.v, w: d.w, h: d.h, walls: d.walls, doors: d.doors, items: d.items.map(x => { const p = d.paid[now]?.[x.id], q = care[s.id]?.[x.id] ?? {}, me = xs.includes(x); return { n: x.name ? shown(x.name) : undefined, fix: q.fix ? me ? q.fix : true : undefined, fill: q.fill?.map(({ id, at }) => ({ id, at })), face: me ? q.face : undefined, done: q.done, id: x.id, no: x.no, x: x.x, y: x.y, r: x.r, big: x.big || undefined, quad: x.quad || undefined, me: !me ? undefined : p?.n === name ? 'ok' : x.rent && !(x.since && now < x.since) ? 'b' : 'own' }; }) });
  return { name, now, shops: own.filter(q => q.xs.length).map(q => [q, q.s, q.xs]).map(([q, s, xs]) => ({ id: s.id, store: s.name, nos: xs.map(numOf).sort(byNo), map: map(q) })), months };
}

export const shopsOf = async (store, ledger) => { const s = await store.machines(ledger); return { shop: (s?.shop?.name || '再夾5分鐘').replace(/^在夾/, '再夾'), stores: s?.stores?.length ? s.stores.map(x => ({ id: x.id, name: x.name || '' })) : [{ id: 'S0', name: s?.shop?.branch ?? '' }] }; };

export function createMine() {
  const my = new Hono(), OPEN = ['dev', 'admin', 'staff'];
  my.get('/home', async c => {
    const u = c.var.login, st = c.var.store, dev = c.var.owners.includes(hash(u.id)), as = dev && c.req.header('X-View-Tenant');
    if (as) {      // 開發者看某個台主的畫面
      const { shop, stores } = await shopsOf(st, u.id), ids = stores.map(s => s.id), [all, care] = await Promise.all([st.tenants(u.id, ids), st.care(u.id, ids)]), name = decodeURIComponent(as);
      { const l = all.men.find(x => x.name === name)?.links?.[0]; return c.json({ shop, member: false, ...(l && { line: l.n, pic: l.p }), ...tenantView(name, all, stores, care) }); }
    }
    const [idx, m] = await Promise.all([st.tenantIndex(u.id), st.member(u.id)]), member = dev || OPEN.includes(m?.role);
    if (!idx?.owner) return c.json({ name: null, ask: !!idx?.ask, member, line: u.name, pic: u.picture, ...(idx?.ask && { friend: await isFriend(c, u.id) }) });
    const { shop, stores } = await shopsOf(st, idx.owner), ids = stores.map(s => s.id), [all, care] = await Promise.all([st.tenants(idx.owner, ids), st.care(idx.owner, ids)]), man = boundTo(all.men, u.id);
    if (!man) return c.json({ name: null, ask: false, member, line: u.name, pic: u.picture });
    return c.json({ shop, member, line: u.name, pic: u.picture, friend: await isFriend(c, u.id), ...tenantView(man.name, all, stores, care) });
  });
  my.post('/bind', async c => {
    const { token } = await c.req.json().catch(() => ({}));
    if (typeof token !== 'string' || !/^[\w-]{20,60}$/.test(token)) throw new HttpError(400, '綁定連結不正確');
    const { id, name, picture } = c.var.login;
    const to = await c.var.store.bindTenant(hash(token), { id, n: name, p: picture }); syncLater(c, [id], hash);
    return c.json({ name: to });
  });
  my.post('/menu', async c => c.json(await myMenu(c, hash)));
  /** 自己申請：等場主選他是名單上的誰 */
  my.post('/ask', async c => {
    const { id, name, picture } = c.var.login;
    await c.var.store.askTenant(id, { name, picture });
    return c.body(null, 204);
  });
  return my;
}

/* ── 官方帳號傳訊息（Messaging API）。金鑰只放在 Cloudflare 的 LINE_BOT_TOKEN ── */
export const bot = (c, path, { data, ...init } = {}) => fetch(`${data ? c.var.bot.data : c.var.bot.api}${path}`, { ...init, signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${c.var.bot.token}`, ...(init.body && { 'Content-Type': 'application/json' }), ...init.headers } });
/** true 有加好友、false 沒有、null 不知道 */
export async function isFriend(c, id) {
  if (!c.var.bot.token) return null;
  try { const r = await bot(c, `/v2/bot/profile/${id}`); return r.ok ? true : r.status === 404 ? false : null; } catch { return null; }
}
export async function botState(c) {
  if (!c.var.bot.token) return { ok: false };
  try {
    const [q, u] = await Promise.all(['/v2/bot/message/quota', '/v2/bot/message/quota/consumption'].map(p => bot(c, p)));
    if (!q.ok || !u.ok) return { ok: false, bad: true };
    const a = await q.json(), b = await u.json();
    return { ok: true, max: a.type === 'limited' ? a.value : null, used: b.totalUsage ?? 0 };
  } catch { return { ok: false, bad: true }; }
}
/** 傳一張帳單給一個台主（他綁了幾個 LINE 就傳幾個） */
export async function sendBill(c, links, { url, w, h, alt }) {
  if (!c.var.bot.token) throw new HttpError(503, '官方帳號的金鑰還沒設定');
  const image = new URL(url, c.req.url).href, out = [];
  const contents = { type: 'bubble', size: 'giga', hero: { type: 'image', url: image, size: 'full', aspectRatio: `${w}:${h}`, aspectMode: 'cover' }, footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: '#20249A', height: 'sm', action: { type: 'uri', label: '看我的台和繳費紀錄', uri: `${LIFF_URL}?t=2` } }] } };
  for (const l of links) {
    if (await isFriend(c, l.id) === false) { out.push({ n: l.n, why: '沒有加官方帳號好友' }); continue; }
    let r; try { r = await bot(c, '/v2/bot/message/push', { method: 'POST', headers: { 'X-Line-Retry-Key': crypto.randomUUID() }, body: JSON.stringify({ to: l.id, messages: [{ type: 'flex', altText: alt, contents }] }) }); } catch { out.push({ n: l.n, why: '連不上 LINE' }); continue; }
    if (!r.ok) console.error('LINE 傳送失敗', r.status, (await r.text()).slice(0, 300));
    out.push({ n: l.n, why: r.ok ? '' : r.status === 429 ? '這個月的則數用完了' : r.status === 401 || r.status === 403 ? '官方帳號的金鑰不對' : 'LINE 沒有收下' });
  }
  return out;
}
export const newToken = () => randomBytes(24).toString('base64url');
