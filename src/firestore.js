// 用 REST 連 Firestore。Google 官方套件靠 gRPC，在 Cloudflare Workers 不能執行，所以這裡只實作用得到的部分。

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* ── 欄位值轉換 ── */
const enc = v =>
  v === null ? { nullValue: null }
  : typeof v === 'string' ? { stringValue: v }
  : v instanceof Date ? { timestampValue: v.toISOString() }
  : v instanceof Uint8Array ? { bytesValue: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') }
  : (() => { throw new Error('不支援的欄位型別'); })();
const dec = v =>
  'stringValue' in v ? v.stringValue
  : 'timestampValue' in v ? new Date(v.timestampValue)
  : 'bytesValue' in v ? Buffer.from(v.bytesValue, 'base64')
  : null;
const decode = fields => Object.fromEntries(Object.entries(fields ?? {}).map(([k, v]) => [k, dec(v)]));
const b64url = s => Buffer.from(s).toString('base64url');
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function connect({ serviceAccount, emulator }) {
  let key;
  if (emulator) key = { project_id: 'demo-claw' };
  else {
    try { key = JSON.parse(serviceAccount); } catch { throw new Error('FIREBASE_SERVICE_ACCOUNT 不是完整的 JSON，請貼上整個金鑰檔的內容'); }
    if (!key?.project_id || !key.client_email || !key.private_key) throw new Error('FIREBASE_SERVICE_ACCOUNT 缺少欄位，請確認是「服務帳戶」的私密金鑰');
  }
  const root = `projects/${key.project_id}/databases/(default)/documents`;
  const api = `${emulator ? `http://${emulator}` : 'https://firestore.googleapis.com'}/v1/${root}`;

  /* ── 用服務帳戶換 access token，一小時內重複使用 ── */
  let token, expires = 0;
  async function accessToken() {
    if (emulator) return 'owner';
    if (token && Date.now() < expires) return token;
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
      iss: key.client_email, scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    }))}`;
    const der = Buffer.from(key.private_key.replace(/-----[^-]+-----|\s/g, ''), 'base64');
    const pk = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pk, Buffer.from(body));
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${body}.${b64url(sig)}` }),
    });
    if (!r.ok) throw new Error(`Google 不接受這把服務帳戶金鑰（${r.status}）：${(await r.text()).slice(0, 200)}`);
    const t = await r.json();
    token = t.access_token;
    expires = Date.now() + (t.expires_in - 300) * 1000;
    return token;
  }

  async function call(path, body) {
    const r = await fetch(api + path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    });
    if (!r.ok) throw Object.assign(new Error(`Firestore ${r.status}：${(await r.text()).slice(0, 300)}`), { firestore: r.status });
    return r.json();
  }

  const write = {
    set: (path, data) => ({ update: { name: `${root}/${path}`, fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)])) } }),
    delete: path => ({ delete: `${root}/${path}` }),
  };

  async function getAll(paths, options = {}) {
    const rows = await call(':batchGet', { documents: paths.map(p => `${root}/${p}`), ...options });
    const found = new Map(rows.filter(r => r.found).map(r => [r.found.name.slice(root.length + 1), decode(r.found.fields)]));
    return { docs: paths.map(p => found.get(p) ?? null), transaction: rows.find(r => r.transaction)?.transaction };
  }

  return {
    ...write,
    get: async path => (await getAll([path])).docs[0],
    commit: writes => call(':commit', { writes }),

    /** 列出一個集合的全部文件，依文件 ID 的數字排序 */
    async list(path) {
      const out = [];
      let page = '';
      do {
        const r = await call(`/${path}?pageSize=100${page && `&pageToken=${encodeURIComponent(page)}`}`);
        for (const d of r.documents ?? []) out.push({ id: d.name.slice(d.name.lastIndexOf('/') + 1), data: decode(d.fields) });
        page = r.nextPageToken;
      } while (page);
      return out.sort((a, b) => a.id - b.id);
    },

    /** 找出某個時間欄位早於現在的文件 */
    async before(collection, field, limit) {
      const rows = await call(':runQuery', { structuredQuery: {
        from: [{ collectionId: collection }], limit, select: { fields: [{ fieldPath: '__name__' }] },
        where: { fieldFilter: { field: { fieldPath: field }, op: 'LESS_THAN', value: enc(new Date()) } },
      } });
      return rows.filter(r => r.document).map(r => r.document.name.slice(root.length + 1));
    },

    /**
     * 交易：fn 收到讀取函式，回傳 { writes, result }。
     * 期間資料被別人改過時 Firestore 會拒絕，這裡整段重來，所以同時寫入不會互相覆蓋。
     */
    async transaction(fn) {
      let retry;
      for (let attempt = 0; ; attempt++) {
        let transaction;
        const read = async paths => {
          const r = await getAll(paths, transaction ? { transaction } : { newTransaction: { readWrite: retry ? { retryTransaction: retry } : {} } });
          transaction ??= r.transaction;
          return r.docs;
        };
        try {
          const { writes, result } = await fn(read);
          await call(':commit', { writes, transaction });
          return result;
        } catch (e) {
          if (e.firestore === 409 && attempt < 7) {
            retry = transaction ?? retry;
            await sleep(Math.random() * 100 * 2 ** Math.min(attempt, 4));
            continue;
          }
          if (transaction) await call(':rollback', { transaction }).catch(() => {});
          throw e.firestore === 409 ? new HttpError(409, '同時有太多人在寫入，請再試一次') : e;
        }
      }
    },
  };
}
