/** 立體場地圖的畫法：台主專區和報修的頁面共用。尺寸規則和 index.html 的 fl… 一樣 */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const flShrink = list => {
    const near = (a, b) => { const x = Math.abs(a.x - b.x), y = Math.abs(a.y - b.y); return (x <= 57 && y <= 30) || (y <= 57 && x <= 30); }, left = new Set(list), out = new Map();
    for (const s of list) {
        if (!left.delete(s)) continue; const g = [s];
        for (const a of g) for (const b of [...left]) if (near(a, b)) { left.delete(b); g.push(b); }
        const mid = k => (Math.min(...g.map(x => x[k])) + Math.max(...g.map(x => x[k]))) / 2, cx = mid('x'), cy = mid('y');
        g.forEach(x => out.set(x, { ...x, x: Math.round(cx + (x.x - cx) * 44 / 54), y: Math.round(cy + (x.y - cy) * 44 / 54) }));
    }
    return list.map(x => out.get(x));
};
/** 立體場地圖，和場主看到的同一張，只標出自己的台。尺寸規則和 index.html 的 fl… 一樣 */
/** 報修的箭頭放哪裡：走道、上面、自己的機身，挑一個最不會蓋到別台牌子的。list 是每台的 { x 中間, t 上緣, a 半寬, r 朝哪邊, fix } */
const fixArrows = (list, W, walls) => list.filter(o => o.fix).map(o => {
    const h = q => q.a > 30 ? 50 : 36, hit = (p, q) => Math.max(0, Math.min(p[0] + p[2], q[0] + q[2]) - Math.max(p[0], q[0])) * Math.max(0, Math.min(p[1] + p[3], q[1] + q[3]) - Math.max(p[1], q[1]));
    const m = o.t + h(o) / 2 - 15, at = { r: [o.x - o.a - 42, m, 44, 30], l: [o.x + o.a - 2, m, 44, 30], d: [o.x - 23, o.t - 36, 46, 45], u: [o.x - 23, o.t + h(o) - 3, 46, 45] };
    const cost = (k, i) => { const p = at[k]; return i * 8 + list.reduce((s, q) => s + (q === o ? 0 : hit(p, [q.x - q.a, q.t, q.a * 2, h(q)])), 0) + walls.reduce((s, q) => s + hit(p, q) * .15, 0) + (Math.max(0, -6 - p[0]) + Math.max(0, p[0] + p[2] - W - 6)) * 60; };
    const k = { 0: ['u', 'd', 'r', 'l'], 1: ['l', 'r', 'd', 'u'], 2: ['d', 'u', 'r', 'l'], 3: ['r', 'l', 'd', 'u'] }[o.r].map((k, i) => [cost(k, i), k]).sort((a, b) => a[0] - b[0])[0][1];
    return `<i class="ar ${k}" style="left:${at[k][0]}px;top:${at[k][1]}px"></i>`;
}).join('');
/** 兌幣機牌子下半格：現在有多少。只用機台自己的寬度，旁邊和前面貼著台子也不會互相擋到；一百萬以上寫幾萬 */
export const coinTag = v => { const t = v === null ? '還沒記' : v < 1_000_000 ? v.toLocaleString('en-US') : `${Math.floor(v / 10_000)}萬`; return `<u class="cq ${v === null ? 'z' : t.length > 6 ? 's' : t.length > 5 ? 'm' : ''}"><i>${t}</i></u>`; };
export function mapHtml(q, label = `${q.store}場地圖，你的台是 ${q.nos.join('、')} 號`) {
    const C = .814, T = 74, d = q.map, items = (d.v === 4 ? flShrink(d.items) : d.items), W = d.w || 374, H0 = d.h || Math.min(990, Math.max(396, Math.ceil((Math.max(0, ...items.map(x => x.y)) + 32) / 22) * 22)), H = T + H0 * C + 26;
    const kind = x => x.id[0] === 'C' ? 'coin' : x.big ? 'big' : x.quad ? 'quad' : 'n', half = { n: 22, big: 33, quad: 33, coin: 17 }, up = { n: 61, big: 62, quad: 62, coin: 61 };
    const doors = (d.doors || [{ s: 0, p: Math.round(W / 2), len: Math.min(88, W) }]).map(o => { const a = o.p - o.len / 2; return `<div class="fl-d s${o.s}" style="${o.s % 2 ? `left:${o.s === 1 ? W - 1 : -12}px;top:${T + a * C}px;width:13px;height:${o.len * C}px;z-index:0` : `left:${a}px;top:${T + (o.s ? -19 : H0 * C)}px;width:${o.len}px;height:19px;z-index:${o.s ? 0 : 2500}`}"><b>門口</b></div>`; });
    const walls = (d.walls || []).map(o => { const t = (o.t || 8) / 2, [a, b] = o.v ? [t, o.len / 2] : [o.len / 2, t]; return `<div class="fl-w" style="left:${o.x - a}px;top:${T + (o.y - b) * C - 26}px;width:${a * 2}px;height:${b * 2 * C + 26}px;z-index:${Math.round(o.y + b)};--d:${b * 2 * C}px"></div>`; });
    const coins = items.filter(x => x.id[0] === 'C').map(x => x.id).sort((a, b) => a.slice(1) - b.slice(1));      // 有兩台以上就編號
    const boxes = items.map(x => { const k = kind(x), a = half[k], no = esc(x.no ?? x.id.slice(1)), n = x.n ?? '空台', coin = k === 'coin'; return `<div class="fl-i r${x.r} ${k}${x.white ? ' wt' : ''} ${x.vers == null ? '' : 'hv'} ${coin ? '' : x.c ? x.c : x.me ? `me ${x.me}` : x.n ? 'no' : 'no vac'}" ${coin ? q.coin ? `role="button" tabindex="0" data-m="${esc(x.id)}" aria-label="兌幣機"` : '' : `role="button" tabindex="0" data-m="${esc(x.id)}" aria-label="${no} 號台，${esc(n)}${x.me ? '，你的台' : ''}${x.fix ? '，報修中' : ''}${x.vers == null ? '' : `，做了 ${esc(x.vers)} 版`}"`} style="left:${x.x - a}px;top:${T + (x.y - a) * C - up[k]}px;z-index:${Math.round(x.y + a)}"><em></em><span>${coin ? `<b${coins.length > 1 && q.coin ? ' class="n3"' : ''}>兌幣${coins.length > 1 && q.coin ? coins.indexOf(x.id) + 1 : ''}</b>` : `<q>${no}</q><b class="n${Math.min(5, [...n].length)}">${esc(n)}</b>`}</span>${x.vers == null ? '' : `<u class="vc ${x.vers ? '' : 'z'}">${esc(x.vers)}</u>`}${coin && x.left !== undefined ? coinTag(x.left) : ''}</div>`; }), arrows = fixArrows(items.map(x => { const k = kind(x), a = half[k]; return { x: x.x, t: T + (x.y - a) * C - up[k], a, r: x.r, fix: x.fix }; }), W, (d.walls || []).map(o => { const t = (o.t || 8) / 2, [a, b] = o.v ? [t, o.len / 2] : [o.len / 2, t]; return [o.x - a, T + (o.y - b) * C - 26, a * 2, b * 2 * C + 26]; }));
    return `<div class="mb" data-w="${W + 14}" data-h="${H}"><div class="mi" role="group" aria-label="${esc(label)}" style="width:${W}px;height:${H}px"><div class="fl-g" style="top:${T}px;height:${H0 * C}px"></div>${doors.join('')}${walls.join('')}${boxes.join('')}${arrows}</div></div>`;
}
