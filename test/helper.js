import http from 'node:http';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { Firestore } from '@google-cloud/firestore';

// 測試裡的「開發者」，各自有一本帳；其他人登入都要審核
const OWNERS = ['a', 'b', 'r', 'tx', 'img', 'many', 'race', 'exp', 'mp', 'out', 'ui', 'floor', 'ten', 'hide', 'zone', 'menu', 'care', 'ver', 'swap', 'coin', 'pay', 'cost', 'raffle'].map(x => `U-${x}`);

/** 假的 LINE 伺服器：檢查 client_secret、PKCE，並回傳指定的使用者 */
export function fakeLine() {
  const codes = new Map(), tokens = new Map();
  let count = 0;
  const s = { nextUser: { sub: 'U1', name: '阿明' }, tamperNonce: false, strangers: [], pushed: [], pushStatus: 200, menus: {}, alias: {}, mine: {}, all: null, menuN: 0, flaky: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/authorize') {
      const code = `code${++count}`, q = url.searchParams;
      codes.set(code, { user: s.nextUser, nonce: q.get('nonce'), challenge: q.get('code_challenge') });
      return res.writeHead(302, { location: `${q.get('redirect_uri')}?code=${code}&state=${q.get('state')}` }).end();
    }
    const raw = []; for await (const c of req) raw.push(c);
    const body = Buffer.concat(raw).toString();
    if (url.pathname.startsWith('/v2/bot/')) {              // 官方帳號
      const out = (st, o) => res.writeHead(st, { 'content-type': 'application/json' }).end(JSON.stringify(o));
      if (req.headers.authorization !== 'Bearer bot-token') return out(401, {});
      if (url.pathname.includes('/profile/')) return s.strangers.includes(url.pathname.split('/').pop()) ? out(404, {}) : out(200, { displayName: 'x' });
      const P = url.pathname.slice(8), M = req.method; let m;
      if (P === 'richmenu' && M === 'POST') { if (JSON.parse(body).areas.some(a => a.action.type === 'uri' && !/^https:\/\/liff\.line\.me\/\d+-\w+(\?[\w=&]+)?$/.test(a.action.uri))) return out(400, { message: 'invalid uri scheme' }); const id = `menu${++s.menuN}`; s.menus[id] = JSON.parse(body); return out(200, { richMenuId: id }); }
      if ((m = /^richmenu\/(menu\d+)\/content$/.exec(P))) { s.menus[m[1]].img = Buffer.concat(raw).subarray(6, 10).toString(); return out(200, {}); }
      if ((m = /^richmenu\/(menu\d+)$/.exec(P)) && M === 'DELETE') { delete s.menus[m[1]]; return out(200, {}); }
      if (P === 'richmenu/alias') { const q = JSON.parse(body); s.alias[q.richMenuAliasId] = q.richMenuId; return out(200, {}); }
      if ((m = /^richmenu\/alias\/(.+)$/.exec(P)) && s.flaky-- > 0) return out(400, { message: 'richmenu has no image' });
      if ((m = /^richmenu\/alias\/(.+)$/.exec(P))) { if (!s.alias[m[1]]) return out(404, {}); s.alias[m[1]] = JSON.parse(body).richMenuId; return out(200, {}); }
      if ((m = /^user\/all\/richmenu\/(.+)$/.exec(P))) { s.all = m[1]; return out(200, {}); }
      if (P === 'richmenu/bulk/link') { const q = JSON.parse(body); for (const u of q.userIds) s.mine[u] = q.richMenuId; return out(202, {}); }
      if ((m = /^user\/([^/]+)\/richmenu(?:\/(.+))?$/.exec(P))) { if (M === 'DELETE') delete s.mine[m[1]]; else s.mine[m[1]] = m[2]; return out(200, {}); }
      if (url.pathname.endsWith('/quota')) return out(200, { type: 'limited', value: 200 });
      if (url.pathname.endsWith('/consumption')) return out(200, { totalUsage: 3 });
      if (s.pushStatus !== 200) return out(s.pushStatus, {});
      s.pushed.push(JSON.parse(body)); return out(200, {});
    }
    const b = new URLSearchParams(body), json = (st, o) => res.writeHead(st, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (url.pathname === '/token') {
      const c = codes.get(b.get('code'));
      codes.delete(b.get('code'));
      if (!c || b.get('client_secret') !== 'secret' || createHash('sha256').update(b.get('code_verifier')).digest('base64url') !== c.challenge) return json(400, { error: 'invalid_grant' });
      tokens.set(`id${count}`, c);
      return json(200, { id_token: `id${count}` });
    }
    if (b.get('id_token')?.startsWith('liff-')) {          // LIFF 給的 token
      const good = b.get('id_token') === 'liff-good';
      return good || b.get('id_token') === 'liff-other' ? json(200, { ...s.nextUser, aud: good ? 'chan' : 'other' }) : json(400, { error: 'invalid_request' });
    }
    const c = tokens.get(b.get('id_token'));
    json(200, { ...c.user, aud: 'chan', nonce: s.tamperNonce ? 'bad' : c.nonce });
  });
  return Object.assign(s, { server });
}

async function waitFor(port, name) {
  const up = () => new Promise(r => { const c = net.connect(port, '127.0.0.1', () => { c.destroy(); r(true); }).on('error', () => r(false)); });
  for (let i = 0; !(await up()); i++) {
    if (i > 300) throw new Error(`${name} 沒有啟動`);
    await new Promise(r => setTimeout(r, 100));
  }
}

export async function start() {
  // 沒有指定模擬器時，自己開一個；測試不會連到真正的 Firebase
  let emulator;
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    const port = 20000 + process.pid % 20000;
    emulator = spawn(process.execPath, [fileURLToPath(import.meta.resolve('hidane/bin/hidane.js')), '--host', '127.0.0.1', '--port', String(port)], { stdio: 'ignore' });
    await waitFor(port, 'Firestore 模擬器');
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${port}`;
  }
  const db = new Firestore({ projectId: 'demo-claw' });   // 用官方套件檢查寫進去的資料
  const line = fakeLine();
  await new Promise(r => line.server.listen(0, '127.0.0.1', r));
  const L = `http://127.0.0.1:${line.server.address().port}`;
  // 用 Cloudflare 的執行環境（workerd）跑，和正式環境相同
  const port = 40000 + process.pid % 20000;
  const root = fileURLToPath(new URL('..', import.meta.url));
  const vars = { TEST_LINE: L, TEST_FIRESTORE: process.env.FIRESTORE_EMULATOR_HOST, LINE_CHANNEL_ID: 'chan', LINE_CHANNEL_SECRET: 'secret', LINE_BOT_TOKEN: 'bot-token',
    OWNER_HASH: OWNERS.map(u => createHash('sha256').update(u).digest('hex')).join(',') };
  const worker = spawn(process.execPath, [`${root}node_modules/wrangler/bin/wrangler.js`, 'dev', 'test/worker.js', '--config', 'wrangler.jsonc',
    '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', '0', '--env-file', '/dev/null', ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
  { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  let log = '';
  for (const o of [worker.stdout, worker.stderr]) o.on('data', d => { log += d; if (process.env.WORKER_LOG) process.stderr.write(d); });
  await waitFor(port, 'Worker').catch(e => { throw new Error(`${e.message}\n${log}`); });
  const base = `http://127.0.0.1:${port}`;

  async function login(sub, name) {
    line.nextUser = { sub, name };
    const a = await fetch(`${base}/auth/line`, { redirect: 'manual' });
    const oauth = a.headers.getSetCookie()[0].split(';')[0];
    const b = await fetch(a.headers.get('location'), { redirect: 'manual' });
    const c = await fetch(b.headers.get('location'), { redirect: 'manual', headers: { cookie: oauth } });
    const sid = c.headers.getSetCookie().find(x => x.startsWith('sid='))?.split(';')[0];
    const call = async (method, path, body, more = {}) => {
      const r = await fetch(`${base}/api${path}`, {
        method, body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body),
        headers: { cookie: sid ?? '', 'X-Requested-With': 'claw', 'Content-Type': 'application/json', ...more },
      });
      const t = await r.text();
      let data; try { data = JSON.parse(t); } catch { data = t; }
      return { status: r.status, data };
    };
    return { call, sid, oauth, callbackUrl: b.headers.get('location'), location: c.headers.get('location') };
  }
  const stop = async () => { worker.kill(); line.server.close(); line.server.closeAllConnections(); await db.terminate(); emulator?.kill(); };
  return { db, line, base, login, stop };
}
