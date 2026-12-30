/** 地圖、換幣、兌幣機這幾頁：在記帳系統裡是疊在上面的視窗，按 ✕ 就回到原本的地方；從 LINE 直接打開的，按 ✕ 進記帳系統 */
const up = (() => { try { return parent !== window && parent.location.origin === location.origin ? parent : null; } catch { return null; } })();
/** 場主、管理員在「看他的畫面」裡打開：照那個人的權限看，只能看 */
export const AS = (id => id ? { 'X-View-As': id } : {})(up?._as || up?._viewAs || '');
export const leave = () => { const b = new URLSearchParams(location.search).get('b'); if (b === 'ver') location.replace('/ver'); else if (up?.popClose) up.popClose(); else location.replace('/'); };
/** 登入過期：整個畫面回去登入，不能只在小視窗裡登入 */
export const relogin = go => { (up && !Object.keys(AS).length ? parent : window).location.replace(`/?go=${go}`); return new Promise(() => {}); };
export const X = '<button type="button" id="hm" aria-label="關閉" style="flex:none;width:50px;padding:0;background:#FFF;color:#20249A;font:700 20px/1 sans-serif">✕</button>';
