/** 換幣的畫法：台主專區和店長的回覆頁共用 */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const KIND = { bill: '硬幣換鈔票', coin: '鈔票換硬幣' }, END = { done: '換好了', cancel: '取消了', late: '過期了' };
export const when = t => { const d = new Date(t + 288e5), z = n => String(n).padStart(2, '0'); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}`; };
export const headHtml = q => `<div class="sw-h ${q.end || ''}"><small>大約</small><b>$${q.a.toLocaleString()}</b><span>${KIND[q.kind]}${q.end ? `・${END[q.end]}` : ''}</span></div>${q.note ? `<p class="sw-n">${esc(q.note)}</p>` : ''}`;
const names = q => (q.who ?? []).map(esc).join('、');
/** 對話：自己說的在右邊。me 是不是台主在看 */
export const talkHtml = (q, me) => q.says.length ? `<ul class="sw-t">${q.says.map(s => `<li class="${!!s.me === me ? 'r' : ''}"><p>${esc(s.t)}</p><small>${!!s.me === me && me ? '' : `${esc(s.n)} `}${when(s.at)}</small></li>`).join('')}</ul>` : `<p class="sw-m">${when(q.at)} ${q.end ? '' : me ? q.told ? `通知了${names(q) || '店長'}，等回覆` : '沒有人收到通知，請直接找店長' : `還沒回覆，${q.told ? `已通知${names(q)}` : 'LINE 通知沒有傳到任何人'}`}</p>`;
