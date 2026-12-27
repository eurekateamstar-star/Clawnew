import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';

const SESSION_DAYS = 30;
const LINE = {
  authorize: 'https://access.line.me/oauth2/v2.1/authorize',
  token: 'https://api.line.me/oauth2/v2.1/token',
  verify: 'https://api.line.me/oauth2/v2.1/verify',
};
const rand = () => randomBytes(32).toString('base64url');
const sha256 = s => createHash('sha256').update(s).digest();
const hash = s => sha256(s).toString('hex');     // 資料庫只存雜湊，外洩也無法冒用登入
const same = (a, b) => timingSafeEqual(sha256(a), sha256(b));

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function createAuth({ store, baseUrl, channelId, channelSecret, line = LINE }) {
  const secure = baseUrl.startsWith('https://');
  const prefix = secure ? '__Host-' : '';
  const SID = `${prefix}sid`, OAUTH = `${prefix}oauth`;
  const cookie = { httpOnly: true, secure, sameSite: 'lax', path: '/' };
  const redirectUri = `${baseUrl}/auth/line/callback`;
  const router = Router();

  async function postForm(url, body) {
    const r = await fetch(url, {
      method: 'POST', body: new URLSearchParams(body), signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`LINE ${new URL(url).pathname} 回應 ${r.status}：${(await r.text()).slice(0, 300)}`);
    return r.json();
  }

  router.get('/auth/line', (req, res) => {
    const state = rand(), nonce = rand(), verifier = rand();
    res.cookie(OAUTH, [state, nonce, verifier].join('.'), { ...cookie, maxAge: 10 * 60_000 });
    const q = new URLSearchParams({
      response_type: 'code', client_id: channelId, redirect_uri: redirectUri,
      scope: 'openid profile', state, nonce,
      bot_prompt: 'aggressive',                // 登入同意後，另開一頁詢問要不要加官方帳號好友（要先在 LINE 後台連結）
      code_challenge: sha256(verifier).toString('base64url'), code_challenge_method: 'S256',
    });
    res.redirect(`${line.authorize}?${q}`);
  });

  router.get('/auth/line/callback', async (req, res) => {
    const saved = readCookie(req, OAUTH)?.split('.');
    res.clearCookie(OAUTH, cookie);
    const { code, state, error } = req.query;
    if (saved?.length !== 3 || typeof state !== 'string' || !same(state, saved[0])) return res.redirect('/?login=expired');
    if (error) return res.redirect(`/?login=${error === 'access_denied' ? 'cancelled' : 'failed'}`);
    if (typeof code !== 'string') return res.redirect('/?login=failed');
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
      return res.redirect('/?login=failed');
    }

    const sid = rand();
    await store.login({ id: profile.sub, name: profile.name || 'LINE 使用者', picture: profile.picture || null }, hash(sid), SESSION_DAYS);
    res.cookie(SID, sid, { ...cookie, maxAge: SESSION_DAYS * 86_400_000 });
    res.redirect('/');
  });

  async function requireUser(req, res, next) {
    const sid = readCookie(req, SID);
    const user = sid && await store.session(hash(sid));
    if (!user) return res.status(401).json({ error: '請先登入' });
    req.user = user;
    next();
  }

  async function logout(req, res) {
    const sid = readCookie(req, SID);
    if (sid) await store.logout(hash(sid));
    res.clearCookie(SID, cookie);
    res.status(204).end();
  }

  return { router, requireUser, logout };
}
