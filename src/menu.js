import { HttpError } from './firestore.js';
import { LIFF_URL } from './liff.js';
import { bot, isFriend } from './tenant.js';

/* ── 官方帳號下面的選單，依身份不同 ──
   每個人預設看到台主專區；開發者、管理員、店長看到記帳系統；兩個身份都有的，上面有兩個頁籤可以左右切 */
const VER = 5;                                            // 圖或連結有改就加一，開發者下次打開會重新做
const uri = (label, q = '') => ({ type: 'uri', label, uri: LIFF_URL + q }), swap = to => ({ type: 'richmenuswitch', richMenuAliasId: `claw-${to}`, data: `menu=${to}` });
const box = (x, y, width, height, action) => ({ bounds: { x, y, width, height }, action });
const TAB = 270, H = 1416;
/** 左邊一大格、右邊上下兩格 */
const three = (y, a, b, d) => [box(0, y, 1350, H, a), box(1350, y, 1150, H / 2, b), box(1350, y + H / 2, 1150, H / 2, d)];
const book = uri('打開帳本'), patrol = uri('巡台', '?patrol=1');
// book 開發者（有地圖）、staff 管理員和店長（地圖他們看不到，換成結算）、zone 台主專區
const PAGES = { zone: y => three(y, uri('我的台', '?t=1'), uri('報修', '?t=3'), uri('繳費', '?t=2')), book: y => three(y, book, patrol, uri('地圖', '?go=map')), staff: y => three(y, book, patrol, uri('結算', '?go=settle')) };
const left = to => box(0, 0, 1250, TAB, swap(to)), right = to => box(1250, 0, 1250, TAB, swap(to));
// 兩個身份都有的：開發者在 book ⇄ zone 之間切，管理員和店長在 staff ⇄ zone2 之間切（zone2 的圖和 zone 一樣，只是切回去的地方不同）
const MENUS = { zone: PAGES.zone(0), book: PAGES.book(0), staff: PAGES.staff(0), 'book-tab': [right('zone'), ...PAGES.book(TAB)], 'zone-tab': [left('book'), ...PAGES.zone(TAB)], 'staff-tab': [right('zone2'), ...PAGES.staff(TAB)], 'zone2-tab': [left('staff'), ...PAGES.zone(TAB)] };

async function call(c, method, path, body, data) {
  const r = await bot(c, path, { method, data, ...(body && { body: body instanceof ArrayBuffer ? body : JSON.stringify(body) }), ...(body instanceof ArrayBuffer && { headers: { 'Content-Type': 'image/jpeg' } }) });
  if (!r.ok) {
    const t = await r.text(), step = path.replace(/U[0-9a-f]{32}/, 'U…').replace(/richmenu-[0-9a-f]+/, '…').replace('/v2/bot/', ''); console.error('LINE 選單失敗', method, step, r.status, t.slice(0, 600));
    let why = t; try { const j = JSON.parse(t); why = [j.message, ...(j.details ?? []).map(d => `${d.property ?? ''} ${d.message ?? ''}`)].join(' '); } catch {}
    throw Object.assign(new HttpError(502, r.status === 401 || r.status === 403 ? '官方帳號的金鑰不對' : `LINE 沒有收下選單（${r.status}，${method} ${step}：${why.slice(0, 200)}）`), { code: r.status });
  }
  return r.json().catch(() => ({}));
}
/** 圖剛傳完，LINE 那邊有時還沒準備好就會說不收：隔一下再試 */
async function again(run, n = 3) { for (let i = 1; ; i++) try { return await run(); } catch (e) { if (i >= n || ![400, 404, 409, 429, 500].includes(e.code)) throw e; await new Promise(r => setTimeout(r, 700 * i)); } }

const OPEN = ['dev', 'admin', 'staff'];
/** 這個人該看哪一種 */
const kindOf = (role, tenant) => OPEN.includes(role) ? (role === 'dev' ? 'book' : 'staff') + (tenant ? '-tab' : '') : 'zone';
const isOwner = (c, id, hash) => c.var.owners.includes(hash(id));

/** 把一個人的選單換成他現在的身份該看的。沒設定金鑰或選單還沒做好就跳過 */
export async function syncMenu(c, id, hash) {
  if (!c.var.bot.token) return null;
  const now = await c.var.store.menus(); if (!now) return null;
  const [idx, m] = await Promise.all([c.var.store.tenantIndex(id), c.var.store.member(id)]), kind = kindOf(isOwner(c, id, hash) ? 'dev' : m?.role, idx?.owner);
  if (kind === 'zone') await call(c, 'DELETE', `/v2/bot/user/${id}/richmenu`); else await call(c, 'POST', `/v2/bot/user/${id}/richmenu/${now.ids[kind]}`);
  return kind;
}
/** 身份有變動時在背景換，換不成也不影響原本的動作（他下次打開會再換一次） */
export const syncLater = (c, ids, hash) => c.executionCtx.waitUntil((async () => { for (const id of ids) await syncMenu(c, id, hash).catch(e => console.error(e.message)); })());

/** 開發者打開時：選單還沒做過或有新版，就做好、設成預設，再幫每個人掛上該看的 */
export async function makeMenus(c, me) {
  const st = c.var.store, was = await st.menus(); if (was?.ver === VER) return false;
  const ids = {};
  try {
    // 每一種同時做，才不用等很久。先等全部有結果再往下，有一種失敗時才知道哪些要刪掉
    const all = async l => { const bad = (await Promise.allSettled(l)).find(r => r.status === 'rejected'); if (bad) throw bad.reason; };
    await all(Object.entries(MENUS).map(async ([k, areas]) => {
      const { richMenuId } = await call(c, 'POST', '/v2/bot/richmenu', { size: { width: 2500, height: k.endsWith('tab') ? H + TAB : H }, selected: true, name: `再夾5分鐘 ${k} v${VER}`, chatBarText: '選單', areas }); ids[k] = richMenuId;
      const img = await c.env.ASSETS.fetch(new Request(new URL(`/menu-${k.replace('zone2', 'zone')}.jpg`, c.req.url))); if (!img.ok) throw new HttpError(500, '找不到選單的圖');
      const pic = await img.arrayBuffer(); await again(() => call(c, 'POST', `/v2/bot/richmenu/${richMenuId}/content`, pic, true));
    }));
    await all(['book', 'zone', 'staff', 'zone2'].map(async k => {      // 頁籤用的代號：第一次是新增，之後是改指到新的
      const id = ids[`${k}-tab`], a = `claw-${k}`;
      const put = () => call(c, 'POST', `/v2/bot/richmenu/alias/${a}`, { richMenuId: id }), add = () => call(c, 'POST', '/v2/bot/richmenu/alias', { richMenuAliasId: a, richMenuId: id });
      await again(async () => { try { await put(); } catch (e) { if (![400, 404].includes(e.code)) throw e; try { await add(); } catch (x) { throw e.code === 404 ? x : Object.assign(e, { message: `${e.message}／新增也不行：${x.message}` }); } } });
    }));
    await again(() => call(c, 'POST', `/v2/bot/user/all/richmenu/${ids.zone}`));
  } catch (e) { for (const id of Object.values(ids)) await call(c, 'DELETE', `/v2/bot/richmenu/${id}`).catch(() => {}); throw e; }
  await st.setMenus({ ver: VER, ids });
  const bound = new Set(await st.tenantIds()), to = { book: [], 'book-tab': [], staff: [], 'staff-tab': [] };
  for (const [id, role] of [[me, 'dev'], ...(await st.members(me)).map(m => [m.id, m.role])]) to[kindOf(role, bound.has(id))]?.push(id);
  for (const [k, userIds] of Object.entries(to)) for (let i = 0; i < userIds.length; i += 500) await call(c, 'POST', '/v2/bot/richmenu/bulk/link', { richMenuId: ids[k], userIds: userIds.slice(i, i + 500) }).catch(e => console.error(e.message));
  await Promise.all(Object.values(was?.ids ?? {}).map(id => call(c, 'DELETE', `/v2/bot/richmenu/${id}`).catch(() => {})));
  return true;
}
/** 打開系統時在背景呼叫：順便把自己的選單對正 */
export async function myMenu(c, hash) {
  if (!c.var.bot.token) return { ok: false };
  const { id } = c.var.login, dev = isOwner(c, id, hash), job = dev && makeMenus(c, id);
  if (job) c.executionCtx.waitUntil(job.then(made => made && syncMenu(c, id, hash)).catch(() => {}));      // 做到一半把畫面關掉，也要做完
  const made = await job;
  if (dev && await isFriend(c, id) === false) return { ok: false, made, why: '選單做好了，但官方帳號找不到你的 LINE。先確認你有加官方帳號好友；有加的話，就是 Messaging API 的 Provider 和 LINE 登入的不是同一個。' };
  try { return { ok: true, made, kind: await again(() => syncMenu(c, id, hash)) }; } catch (e) { if (dev) throw e; return { ok: false }; }
}
