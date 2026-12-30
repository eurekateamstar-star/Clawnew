import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { HttpError } from './firestore.js';

const SESSION_DAYS = 30;
export const LINE = {
  authorize: 'https://access.line.me/oauth2/v2.1/authorize',
  token: 'https://api.line.me/oauth2/v2.1/token',
  verify: 'https://api.line.me/oauth2/v2.1/verify',
};
const rand = () => randomBytes(32).toString('base64url');
const sha256 = s => createHash('sha256').update(s).digest();
export const hash = s => sha256(s).toString('hex');     // 資料庫只存雜湊，外洩也無法冒用登入
const same = (a, b) => timingSafeEqual(sha256(a), sha256(b));

/** 網址直接取自目前的請求，換網域時不用改設定（但要記得改 LINE 的 Callback URL） */
function site(c) {
  const { origin, protocol } = new URL(c.req.url), secure = protocol === 'https:', p = secure ? '__Host-' : '';
  return { redirectUri: `${origin}/auth/line/callback`, sid: `${p}sid`, oauth: `${p}oauth`, cookie: { httpOnly: true, secure, sameSite: 'Lax', path: '/' } };
}

async function postForm(url, body) {
  const r = await fetch(url, { method: 'POST', body: new URLSearchParams(body), signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`LINE ${new URL(url).pathname} 回應 ${r.status}：${(await r.text()).slice(0, 300)}`);
  return r.json();
}

export function lineLogin(c) {
  const { redirectUri, oauth, cookie } = site(c), { line, channelId } = c.var;
  const state = rand(), nonce = rand(), verifier = rand();
  setCookie(c, oauth, [state, nonce, verifier].join('.'), { ...cookie, maxAge: 600 });
  return c.redirect(`${line.authorize}?${new URLSearchParams({
    response_type: 'code', client_id: channelId, redirect_uri: redirectUri,
    scope: 'openid profile', state, nonce,
    bot_prompt: 'aggressive',                // 登入同意後，另開一頁詢問要不要加官方帳號好友（要先在 LINE 後台連結）
    code_challenge: sha256(verifier).toString('base64url'), code_challenge_method: 'S256',
  })}`);
}

export async function lineCallback(c) {
  const { redirectUri, oauth, cookie } = site(c), { line, channelId, channelSecret } = c.var;
  const saved = getCookie(c, oauth)?.split('.');
  deleteCookie(c, oauth, cookie);
  const { code, state, error } = c.req.query();
  if (saved?.length !== 3 || !state || !same(state, saved[0])) return c.redirect('/?login=expired');
  if (error) return c.redirect(`/?login=${error === 'access_denied' ? 'cancelled' : 'failed'}`);
  if (!code) return c.redirect('/?login=failed');
  const [, nonce, verifier] = saved;

  let profile;
  try {
    const token = await postForm(line.token, {
      grant_type: 'authorization_code', code, redirect_uri: redirectUri,
      client_id: channelId, client_secret: channelSecret, code_verifier: verifier,
    });
    // 由 LINE 驗證 ID token 的簽章與期限，對象和 nonce 自己再比對一次
    profile = await postForm(line.verify, { id_token: token.id_token, client_id: channelId, nonce });
    if (!/^[\w-]{1,64}$/.test(profile.sub ?? '') || profile.aud !== channelId || profile.nonce !== nonce) throw new Error('ID token 內容不符');
  } catch (e) {
    console.error('LINE 登入失敗', e.message);
    return c.redirect('/?login=failed');
  }
  await signIn(c, profile);
  return c.redirect('/');
}

async function signIn(c, profile) {
  const { sid: SID, cookie } = site(c), sid = rand();
  await c.var.store.login({ id: profile.sub, name: profile.name || 'LINE 使用者', picture: profile.picture || null }, hash(sid), SESSION_DAYS, c.var.owners.includes(hash(profile.sub)));      // 開發者不記登入時間
  setCookie(c, SID, sid, { ...cookie, maxAge: SESSION_DAYS * 86_400 });
}

/** 從 LINE 裡（LIFF）打開時：用 LINE 給的 ID token 直接登入，不用再按登入 */
export async function liffLogin(c) {
  const { line, channelId } = c.var, { idToken } = await c.req.json().catch(() => ({}));
  if (typeof idToken !== 'string' || idToken.length > 5000) throw new HttpError(400, '登入資料不正確');
  let profile;
  try {
    // 簽章和期限由 LINE 驗證，再確認這個 token 是發給我們的 channel
    profile = await postForm(line.verify, { id_token: idToken, client_id: channelId });
    if (!/^[\w-]{1,64}$/.test(profile.sub ?? '') || profile.aud !== channelId) throw new Error('ID token 內容不符');
  } catch (e) {
    console.error('LIFF 登入失敗', e.message);
    throw new HttpError(401, 'LINE 登入沒有成功，請關掉再重新打開');
  }
  await signIn(c, profile);
  return c.body(null, 204);
}

/** 有登入就給人，沒登入給 null */
export const loginOf = async c => { const sid = getCookie(c, site(c).sid); return sid ? await c.var.store.session(hash(sid)) : null; };

/** 只確認登入，不管身分，也不會變成等審核的人 */
export async function requireLogin(c, next) {
  const sid = getCookie(c, site(c).sid), user = sid && await c.var.store.session(hash(sid));
  if (!user) throw new HttpError(401, '請先登入');
  c.set('login', user);
  await next();
}

export async function requireUser(c, next) {
  const sid = getCookie(c, site(c).sid);
  const user = sid && await c.var.store.session(hash(sid));
  if (!user) throw new HttpError(401, '請先登入');
  const u = await withRole(c, user), as = ['dev', 'admin'].includes(u.role) && c.req.header('X-View-As');
  c.set('user', as ? await viewAs(c, u, as) : u);
  await next();
}

/** 開發者和管理員看別人的畫面：照那個人現在的權限給資料，任何會改到東西的請求都擋掉。別人帶這個標頭沒有作用 */
async function viewAs(c, dev, id) {
  if (c.req.method !== 'GET') throw new HttpError(403, '你在看別人的畫面，只能看，不會存');
  const m = /^[\w-]{1,64}$/.test(id) && await c.var.store.member(id);
  if (!m || m.owner !== dev.ledger || !['admin', 'staff'].includes(m.role)) throw new HttpError(404, '找不到這個人，可能已經移除了');
  return { id, name: m.name, picture: m.picture, role: m.role, edit: m.role === 'admin' || m.edit, stores: m.stores, ledger: m.owner, code: hash(id).slice(0, 6) };
}

/** 開發者不露出自己的 LINE 名字和大頭貼，畫面上一律寫這個 */
export const DEV = '開發者';

/**
 * 身分：dev 開發者、admin 管理員（全部分店）、staff 店長（指定分店）、pending 等審核、blocked 踢掉了（可以自己重新申請）。
 * 每次請求都重新讀，改權限或移除會馬上生效。ledger 是帳本主人，大家共用開發者那一本。
 */
async function withRole(c, user) {
  const code = hash(user.id);
  if (c.var.owners.includes(code)) return { ...user, name: DEV, picture: null, lineName: user.name, role: 'dev', edit: true, ledger: user.id, code: code.slice(0, 6) };
  let m = await c.var.store.member(user.id);
  // 台主不是來記帳的，不用排審核；他要申請記帳會另外按（/join）
  if (!m && !c.req.path.endsWith('/join') && (await c.var.store.tenantIndex(user.id))) return { ...user, role: 'tenant', edit: false, stores: [], ledger: null, code: code.slice(0, 6) };
  if (!m || m.name !== user.name || m.picture !== user.picture) m = await c.var.store.askJoin(user);
  return { ...user, role: m.role, edit: m.role === 'admin' || (m.role === 'staff' && m.edit), stores: m.stores, ledger: m.owner, code: code.slice(0, 6) };
}
export async function requireMember(c, next) {
  if (!['dev', 'admin', 'staff'].includes(c.var.user.role)) throw new HttpError(403, '還沒通過審核');
  await next();
}

export async function logout(c) {
  const { sid: SID, cookie } = site(c), sid = getCookie(c, SID);
  if (sid) await c.var.store.logout(hash(sid));
  deleteCookie(c, SID, cookie);
  return c.body(null, 204);
}
