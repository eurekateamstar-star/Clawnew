// 取代原本的 Firebase SDK：函式名稱和用法相同，底層改呼叫自己的 API（資料存在 Firebase Firestore）。
// 這個模組會先確認 LINE 登入；沒登入就顯示登入畫面，後面的程式不會執行。

class ApiError extends Error {}

async function call(method, path, body, headers = {}) {
  const raw = body instanceof Blob;
  let r;
  try {
    r = await fetch(`/api${path}`, {
      method, body: raw ? body : body && JSON.stringify(body),
      headers: { 'X-Requested-With': 'claw', ...(body && { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), ...headers },
    });
  } catch { throw new ApiError('連不上伺服器，請檢查網路後再試一次'); }
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && me) showLogin('登入已過期，請重新登入');
    throw Object.assign(new ApiError(data.error || '系統發生錯誤，請稍後再試'), { status: r.status });
  }
  return data;
}

/* ── LINE 登入 ── */
const LOGIN_MSG = {
  cancelled: '你取消了 LINE 登入', expired: '登入逾時或中途換了瀏覽器，請再按一次登入', failed: 'LINE 登入沒有成功，請再試一次',
};
function showLogin(msg = '', retry = false) {
  if (document.getElementById('login-overlay')) return;
  const el = document.createElement('div');
  el.id = 'login-overlay';
  el.style.cssText = 'position:fixed; inset:0; z-index:50000; background:#FFF9F0; display:flex; align-items:center; justify-content:center; padding:24px;';
  el.innerHTML = `
    <div style="width:100%; max-width:360px; text-align:center;">
      <img src="icon.jpg" alt="" style="width:120px; height:120px; object-fit:cover; border-radius:35px; border:4px solid white; box-shadow:0 8px 0 #FED7AA;">
      <h1 style="font-size:28px; font-weight:900; color:#7C2D12; margin:24px 0 6px;">小抓抓台主助手</h1>
      <p style="font-size:15px; font-weight:800; color:#9A3412;">巡台記帳，收幣、洞數、均出一次算好</p>
      <p role="alert" style="margin-top:18px; padding:12px; border-radius:15px; background:#FEF2F2; color:#B91C1C; font-weight:900; font-size:14px;"></p>
      <a style="display:block; margin-top:22px; padding:17px; border-radius:20px; background:#06C755; box-shadow:0 5px 0 #048F3D; color:#04210F; font-size:18px; font-weight:900; text-decoration:none;"></a>
      <p style="margin-top:22px; font-size:12px; line-height:1.7; color:#78716C; font-weight:700;">第一次登入會自動建立你的帳本。我們只取得 LINE 名稱、大頭貼和使用者識別碼，其他台主看不到你的資料。</p>
    </div>`;
  const alertEl = el.querySelector('[role=alert]'), a = el.querySelector('a');
  alertEl.textContent = msg;
  alertEl.hidden = !msg;
  a.textContent = retry ? '重新載入' : '使用 LINE 登入';
  a.href = retry ? '/' : '/auth/line';
  document.body.append(el);
  // 從 LINE 選單點「快速巡台」但還沒登入：記住，登入後直接打開
  try { if (new URLSearchParams(location.search).has('patrol')) sessionStorage.setItem('claw_patrol', '1'); } catch {}
}

let me = null;
const loginStatus = new URLSearchParams(location.search).get('login');
if (loginStatus) history.replaceState(null, '', '/');
try { me = await call('GET', '/me'); }
catch (e) {
  if (e.status === 401) showLogin(LOGIN_MSG[loginStatus]); else showLogin(e.message, true);
  await new Promise(() => {});                 // 停在登入畫面
}
try {
  if (sessionStorage.getItem('claw_patrol')) { sessionStorage.removeItem('claw_patrol'); history.replaceState(null, '', '/?patrol=1'); }
} catch {}
export const currentUser = me;
export async function logout() { await call('POST', '/logout'); location.href = '/'; }

// 原本的畫面有些地方沒有處理儲存失敗，統一在這裡提示，不會默默沒存到
addEventListener('unhandledrejection', e => {
  if (e.reason instanceof ApiError && e.reason.status !== 401) window.appAlert?.(`沒有存成功：${e.reason.message}`);
});

/* ── 和 Firestore 相同的介面 ── */
export const collection = (_db, name) => ({ name });
export const doc = (_db, name, id) => ({ name, id });
export const orderBy = () => null;             // getDocs 固定依 timestamp 排序
export const query = c => c;

const batch = async ops => (await call('POST', '/records/batch', { ops })).ids;
export async function getDocs() {
  // 伺服器回傳一包一包的紀錄，在這裡攤平並依時間排序
  const rows = (await call('GET', '/records')).flatMap(pack => Object.entries(pack).map(([id, data]) => ({ id, data })))
    .sort((a, b) => a.data.timestamp - b.data.timestamp);
  return { forEach: fn => rows.forEach(r => fn({ id: r.id, data: () => r.data })) };
}
export const addDoc = async (_c, data) => ({ id: (await batch([{ op: 'add', data }]))[0] });
export const updateDoc = (d, data) => batch([{ op: 'update', id: d.id, data }]);
export const deleteDoc = d => batch([{ op: 'delete', id: d.id }]);
/** 多筆一起寫入：全部成功或全部不寫 */
export function writeBatch() {
  const ops = [];
  return {
    add: data => ops.push({ op: 'add', data }),
    update: (id, data) => ops.push({ op: 'update', id, data }),
    commit: () => batch(ops),
  };
}
export async function getDoc(d) {
  const data = await call('GET', `/settings/${d.id}`);
  return { exists: () => data !== null, data: () => data };
}
export const setDoc = (d, data) => call('PUT', `/settings/${d.id}`, data);

/** 上傳獎品照片：手機端先壓成 800px 大圖和 240px 縮圖 */
export async function uploadImage(file) {
  const [full, thumb] = await Promise.all([window.compressImage(file, 800, 0.78), window.compressImage(file, 240, 0.7)]);
  return (await call('POST', '/images', new Blob([thumb, full]), { 'X-Thumb-Size': String(thumb.size) })).url;
}
