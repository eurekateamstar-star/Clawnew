import { HttpError } from './firestore.js';
import { LIFF_URL, bot, isFriend } from './tenant.js';

/* ── 官方帳號下面的選單，依身份不同 ──
   每個人預設看到台主專區；開發者、管理員、店長看到記帳系統；兩個身份都有的，上面有兩個頁籤可以左右切 */
const VER = 2;                                            // 圖或連結有改就加一，開發者下次打開會重新做
const uri = (label, q = '') => ({ type: 'uri', label, uri: LIFF_URL + q }), swap = to => ({ type: 'richmenuswitch', richMenuAliasId: `claw-${to}`, data: `menu=${to}` });
const box = (x, y, width, height, action) => ({ bounds: { x, y, width, height }, action });
const TAB = 230, H = 843, book = y => [box(0, y, 1250, H, uri('打開帳本')), box(1250, y, 1250, H, uri('巡台', '?patrol=1'))], zone = y => [box(0, y, 1250, H, uri('我的台', '?t=1')), box(1250, y, 1250, H, uri('繳費', '?t=2'))];
const tabs = [box(0, 0, 1250, TAB, swap('book')), box(1250, 0, 1250, TAB, swap('zone'))];
const MENUS = { zone: zone(0), book: book(0), 'book-tab': [tabs[1], ...book(TAB)], 'zone-tab': [tabs[0], ...zone(TAB)] };

async function call(c, method, path, body, data) {
  const r = await bot(c, path, { method, data, ...(body && { body: body instanceof ArrayBuffer ? body : JSON.stringify(body) }), ...(body instanceof ArrayBuffer && { headers: { 'Content-Type': 'image/png' } }) });
  if (!r.ok) { const t = (await r.text()).slice(0, 300); console.error('LINE 選單失敗', method, path.replace(/U[0-9a-f]{32}/, 'U…'), r.status, t); throw Object.assign(new HttpError(502, r.status === 401 || r.status === 403 ? '官方帳號的金鑰不對' : `LINE 沒有收下選單（${r.status}）`), { code: r.status }); }
  return r.json().catch(() => ({}));
}

const OPEN = ['dev', 'admin', 'staff'];
/** 這個人該看哪一種 */
const kindOf = (role, tenant) => OPEN.includes(role) ? (tenant ? 'book-tab' : 'book') : 'zone';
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
    for (const [k, areas] of Object.entries(MENUS)) {
      const { richMenuId } = await call(c, 'POST', '/v2/bot/richmenu', { size: { width: 2500, height: k.endsWith('tab') ? H + TAB : H }, selected: true, name: `再夾5分鐘 ${k} v${VER}`, chatBarText: '選單', areas }); ids[k] = richMenuId;
      const img = await c.env.ASSETS.fetch(new Request(new URL(`/menu-${k}.png`, c.req.url))); if (!img.ok) throw new HttpError(500, '找不到選單的圖');
      await call(c, 'POST', `/v2/bot/richmenu/${richMenuId}/content`, await img.arrayBuffer(), true);
    }
    for (const k of ['book', 'zone']) {      // 頁籤用的代號：第一次是新增，之後是改指到新的
      const id = ids[`${k}-tab`], a = `claw-${k}`;
      try { await call(c, 'POST', `/v2/bot/richmenu/alias/${a}`, { richMenuId: id }); } catch (e) { if (![400, 404].includes(e.code)) throw e; await call(c, 'POST', '/v2/bot/richmenu/alias', { richMenuAliasId: a, richMenuId: id }); }
    }
    await call(c, 'POST', `/v2/bot/user/all/richmenu/${ids.zone}`);
  } catch (e) { for (const id of Object.values(ids)) await call(c, 'DELETE', `/v2/bot/richmenu/${id}`).catch(() => {}); throw e; }
  await st.setMenus({ ver: VER, ids });
  const bound = new Set(await st.tenantIds()), to = { book: [], 'book-tab': [] };
  for (const [id, role] of [[me, 'dev'], ...(await st.members(me)).map(m => [m.id, m.role])]) to[kindOf(role, bound.has(id))]?.push(id);
  for (const [k, userIds] of Object.entries(to)) for (let i = 0; i < userIds.length; i += 500) await call(c, 'POST', '/v2/bot/richmenu/bulk/link', { richMenuId: ids[k], userIds: userIds.slice(i, i + 500) }).catch(e => console.error(e.message));
  for (const id of Object.values(was?.ids ?? {})) await call(c, 'DELETE', `/v2/bot/richmenu/${id}`).catch(() => {});
  return true;
}
/** 打開系統時在背景呼叫：順便把自己的選單對正 */
export async function myMenu(c, hash) {
  if (!c.var.bot.token) return { ok: false };
  const { id } = c.var.login, dev = isOwner(c, id, hash), made = dev && await makeMenus(c, id);
  if (dev && await isFriend(c, id) === false) return { ok: false, made, why: '選單做好了，但官方帳號找不到你的 LINE。先確認你有加官方帳號好友；有加的話，就是 Messaging API 的 Provider 和 LINE 登入的不是同一個。' };
  try { return { ok: true, made, kind: await syncMenu(c, id, hash) }; } catch (e) { if (dev) throw e; return { ok: false }; }
}
