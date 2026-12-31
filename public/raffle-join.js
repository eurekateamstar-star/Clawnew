// 摸彩券「月月抽」：幾間店聯合，上面一行小字、下面大字的獎品。4 種樣子，字跟店都可以改。畫法跟 raffle.html 共用（text、rr、bears）
/* eslint-disable no-undef */
const JOIN = (() => {
    const I = '#171A4D', N = '#20249A', CN = ['', '', '兩', '三', '四', '五', '六', '七', '八', '九', '十'];
    const pill = (g, t, x, y, w, h, z, bg, fg) => { rr(g, x, y, w, h, h * .32); g.fillStyle = bg; g.fill(); text(g, t, x + w / 2, y + h / 2 + z * .36, z, fg, 'H', w - 1.5, 'center'); };
    /** 描邊的大字；太長會自己縮小，回傳寬度 */
    const out = (g, t, x, y, z, fill, line, lw, mw, al = 'left') => { g.save(); g.translate(x, y); g.font = `400 100px Huninn, ${F}`; const W = g.measureText(t).width * z / 100, q = Math.min(1, mw / W), k = q * z / 100; g.scale(k, k); g.textAlign = al; g.lineJoin = 'round'; if (lw) { g.strokeStyle = line; g.lineWidth = lw / k * 2; g.strokeText(t, 0, 0); } g.fillStyle = g.strokeStyle = fill; g.fillText(t, 0, 0); g.lineWidth = 1.8; g.strokeText(t, 0, 0); g.restore(); return W * q; };
    const rays = (g, x, y, n, c) => { g.save(); g.translate(x, y); g.fillStyle = c; const k = 160 * Math.tan(Math.PI / n / 2); for (let i = 0; i < n; i++) { g.rotate(Math.PI * 2 / n); g.beginPath(); g.moveTo(0, 0); g.lineTo(-k, -160); g.lineTo(k, -160); g.fill(); } g.restore(); };
    /** 禮券的圖：7-ELEVEN 500 元商品卡（我們買來當獎品的卡），4 種擺法 GV；圖還沒載好先畫原本的小禮券 */
    const CARD = new Image(); CARD.src = 'gift-711.webp';
    CARD.onload = () => { try { drawn = null; } catch (e) {} if (typeof draw === 'function') draw(); };
    let GV = 2; try { GV = +(new URLSearchParams(location.search).get('gv') || 2) || 2; } catch (e) {}      // 用 2：扇形攤開
    const cardOk = () => CARD.complete && CARD.naturalWidth;
    const card = (g, x, y, a, h) => { const w = h * CARD.naturalWidth / CARD.naturalHeight; g.save(); g.translate(x, y); g.rotate(a); g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 1.4; g.shadowOffsetY = .4; g.drawImage(CARD, -w / 2, -h / 2, w, h); g.restore(); };
    const tag = (g, t, x, y, z, ln, bg = '#FFF') => { g.save(); g.font = `400 ${z}px Huninn, ${F}`; const w = g.measureText(t).width + z * 1.4; g.restore(); rr(g, x - w / 2, y - z * .85, w, z * 1.5, z * .75); g.fillStyle = bg; g.fill(); g.strokeStyle = ln; g.lineWidth = .4; g.stroke(); text(g, t, x, y + z * .3, z, ln, 'H', w, 'center'); };
    const cards = (g, x0, y, ln, money) => {
        const x = x0 - 2.6;
        if (GV === 2) {      // 扇形展開 5 張
            [-.46, -.23, 0, .23, .46].forEach(a => { g.save(); g.translate(x + 1.8, y + 5); g.rotate(a + .18); card(g, 0, -7, 0, 11.5); g.restore(); });
            if (money) tag(g, '總獎金2萬元', x + 2.6, y + 6.9, 2.4, ln);
        } else if (GV === 3) {      // 一張大卡＋大字 ×20
            g.save(); g.translate(1.2, 0); card(g, x - 4.4, y - .4, -.08, 15);
            g.save(); g.font = `400 7.4px Huninn, ${F}`; g.lineJoin = 'round'; g.textAlign = 'center'; g.strokeStyle = '#8A0E1A'; g.lineWidth = 1.6; g.strokeText('×20', x + 3.8, y + 1.6); g.fillStyle = '#FFE08A'; g.fillText('×20', x + 3.8, y + 1.6); g.restore();
            if (money) tag(g, '總獎金2萬元', x + 3.8, y + 5.6, 2.3, ln); g.restore();
        } else if (GV === 4) {      // 三張平鋪一排
            [-5.4, 0, 5.4].forEach((dx, i) => card(g, x + 1.2 + dx, y - 1.2, [-.07, 0, .07][i], 10.5));
            if (money) tag(g, '500元 × 20張', x + 1.2, y + 5.8, 2.3, ln);
        } else {      // 兩張疊
            card(g, x - 2.6, y - .6, -.2, 12); card(g, x + 2.4, y, .12, 12);
            if (money) tag(g, '總獎金2萬元', x, y + 6.4, 2.4, ln);
        }
    };
    const gift = (g, x, y, a, k, bg, ln, money) => { g.save(); g.translate(x, y); g.rotate(a); g.scale(k, k); rr(g, -13, -6.5, 26, 13, 1.4); g.fillStyle = bg; g.fill(); g.strokeStyle = ln; g.lineWidth = .5; g.stroke(); rr(g, -11.6, -5.1, 23.2, 10.2, .8); g.lineWidth = .25; g.stroke(); text(g, '禮券', 0, money ? -.7 : 2, money ? 3.4 : 5.4, ln, 'H', 20, 'center'); if (money) text(g, '10,000元', 0, 3.6, 3.6, ln, 'H', 20, 'center'); g.restore(); };
    /** 大字寫「總獎金2萬元禮券」這種：拆成 總獎金／2萬元／禮券，4 種排法 LV */
    let LV = 2; try { LV = +(new URLSearchParams(location.search).get('lv') || 2) || 2; } catch (e) {}      // 用 2：小字總獎金＋超大金額
    const TOT = b => { const q = /^(總獎金)?\s*([\d,.]+\s*萬?元?)\s*(禮券|禮卷)?$/.exec(b || ''); return q && q[1] ? { a: q[1], n: q[2].replace(/\s/g, ''), c: q[3] || '' } : null; };
    const head2 = (g, L, o, q) => {
        const Y = o.dy, Y1 = '#FFE08A', LN = '#8A0E1A';
        if (LV === 2) {      // 一行：小「總獎金」＋超大「2萬元」＋「禮券」
            text(g, o.t, L, 17.2 + Y, 5.6, '#FFF', 'H', 32.5);
            text(g, q.a, L, 26.6 + Y, 4, Y1, 'H', 13);
            const sh = CV === 2, w = out(g, q.n, L + 12.6, 28 + Y, sh ? 10.6 : 12.4, Y1, LN, .8, sh ? 14.5 : 19);
            if (q.c) out(g, q.c, L + 13.4 + w, 28 + Y, sh ? 5.2 : 6.2, Y1, LN, .6, sh ? 8 : 10);
        } else if (LV === 3) {      // 黃色橫幅：整句放在一條彩帶裡
            text(g, o.t, L, 16.6 + Y, 5.2, '#FFF', 'H', 32.5);
            rr(g, L - .4, 20.4 + Y, 34.4, 9.6, 2.2); g.fillStyle = Y1; g.fill(); g.strokeStyle = LN; g.lineWidth = .5; g.stroke();
            text(g, q.a + q.n + q.c, L + 16.8, 27.3 + Y, 6.2, '#9E1420', 'H', 32, 'center');
        } else if (LV === 4) {      // 超大「2萬元」，右邊上下兩行「總獎金／禮券」
            text(g, o.t, L, 16.6 + Y, 5.2, '#FFF', 'H', 32.5);
            const w = out(g, q.n, L, 29.4 + Y, 11.6, Y1, LN, .7, 24);
            text(g, q.a, L + w + 1.2, 23.4 + Y, 3.6, '#FFF', 'H', 10); out(g, q.c || '禮券', L + w + 1, 29.2 + Y, 5, Y1, LN, .5, 10);
        } else {      // 上面一行「公司台月月抽・總獎金」，大字「2萬元禮券」
            text(g, `${o.t}・${q.a}`, L, 17.4 + Y, 4.6, '#FFF', 'H', 32.5);
            out(g, q.n + q.c, L, 27.8 + Y, 9.2, Y1, LN, .7, 33.5);
        }
    };
    /** 大字是「總獎金…」時，商品卡要讓開「禮券」兩個字，4 種放法 CV */
    let CV = 1; try { CV = +(new URLSearchParams(location.search).get('cv') || 1) || 1; } catch (e) {}
    const cards2 = (g, x0, y) => {
        const x = x0 - 2.6;
        if (CV === 2) {      // 扇形不動，大字縮短（在 head2 處理）
            [-.46, -.23, 0, .23, .46].forEach(a => { g.save(); g.translate(x + 1.8, y + 5); g.rotate(a + .18); card(g, 0, -7, 0, 11.5); g.restore(); });
        } else if (CV === 3) {      // 右邊一疊三張，直直疊
            [0, 1, 2].forEach(i => card(g, x + 7.6 - i * 1.2, y - 3.4 + i * .8, .14 - i * .05, 10.5));
        } else if (CV === 4) {      // 三張小扇形，往右上翹
            [-.3, 0, .3].forEach(a => { g.save(); g.translate(x + 4.6, y + 2.2); g.rotate(a + .35); card(g, 0, -6, 0, 10); g.restore(); });
        } else {      // 縮小移到右上角
            [-.46, -.23, 0, .23, .46].forEach(a => { g.save(); g.translate(x + 3.6, y + 1.4); g.rotate(a + .18); card(g, 0, -5.6, 0, 9.4); g.restore(); });
        }
    };
    const HEAD = {
        jblue(g, R, L, o) {
            const bh = 18.6 + o.dy * 2; rr(g, L, 10.8, R - L * 2, bh, 3.4); g.fillStyle = N; g.fill();
            if (o.long) { const m = 10.8 + bh / 2; text(g, o.t, R / 2 - 3, m + 2.8, 8, '#FFF', 'H', 49, 'right'); text(g, o.b, R / 2 + 1, m + 4, 11.5, '#FFE08A', 'H', 50); }
            else { text(g, o.t, R / 2, 16.9 + o.dy, 5.2, '#FFF', 'H', 44, 'center'); text(g, o.b, R / 2, 26.8 + o.dy, 9.6, '#FFE08A', 'H', 45, 'center'); }
        },
        jred(g, R, L, o) {
            const x = R - (o.long ? 15.5 : 11.5), y = 21.3 + o.dy, m = /萬元/.test(o.b);
            if (o.long) { text(g, o.t, L, y + 2.6, 8, '#FFF', 'H', 46); out(g, o.b, L + 49, y + 3.6, 11, '#FFE08A', '#8A0E1A', .7, 44); }
            else if (TOT(o.b)) { head2(g, L, o, TOT(o.b)); }
            else { text(g, o.t, L, 17.4 + o.dy, 5.4, '#FFF', 'H', 32.5); out(g, o.b, L, 27.8 + o.dy, 9.2, '#FFE08A', '#8A0E1A', .7, 33.5); }
            if (cardOk() && TOT(o.b) && !o.long) cards2(g, x, y); else if (cardOk()) cards(g, x, y, '#9E1420', m && !TOT(o.b)); else { gift(g, x, y + 2.7, .16, .72, '#FFF2C9', '#9E1420', m); gift(g, x, y - 2.7, -.14, .72, '#FFE08A', '#9E1420', m); }
        },
        jgold(g, R, L, o) {
            if (o.long) { const y = 24 + o.dy; text(g, o.t, R / 2 - 3, y + 1, 8, '#F6E8C3', 'H', 49, 'right'); out(g, o.b, R / 2 + 1, y + 2.4, 12, '#F3D68C', '', 0, 50); }
            else { text(g, `— ${o.t} —`, R / 2, 16.4 + o.dy, 4.6, '#F6E8C3', 'H', 48, 'center'); out(g, o.b, R / 2, 28 + o.dy, 11.6, '#F3D68C', '', 0, 49, 'center'); }
        },
        jpop(g, R, L, o) {
            const m = /^(.+?)(月月抽)$/.exec(o.t), t = m ? m[1] : o.t, x = R - (o.long ? 20 : 14.5), y = 20.6 + o.dy;
            g.save(); g.translate(x, y); g.fillStyle = '#D3122B'; g.beginPath(); for (let i = 0; i < 32; i++) { const r = i % 2 ? 9 : 10.4, a = Math.PI * i / 16; g.lineTo(r * Math.cos(a), r * Math.sin(a)); } g.fill(); g.rotate(.12); text(g, m ? '月月' : '摸彩', 0, -.6, 6.2, '#FFF', 'H', 15, 'center'); text(g, m ? '抽' : '抽獎', 0, 6, 6.2, '#FFE45C', 'H', 15, 'center'); g.restore();
            if (o.long) { const w = Math.min(38, [...t].length * 8.4); text(g, t, L, y + 4, 8, N, 'H', 38); out(g, o.b, L + w + 3, y + 5, 11.5, '#D3122B', '#FFF', .9, 46); }
            else { text(g, t, L, 17.6 + o.dy, 6.4, N, 'H', 28); out(g, o.b, L, 28.2 + o.dy, 8.4, '#D3122B', '#FFF', .9, 30.5); }
        },
    };
    const back = {
        jblue(g, R, h) { const b = g.createLinearGradient(0, 0, 0, h); b.addColorStop(0, '#A3D0F6'); b.addColorStop(1, '#E6F2FD'); g.fillStyle = b; g.fillRect(0, 0, R, h); },
        jred(g, R, h) { g.fillStyle = '#C4202E'; g.fillRect(0, 0, R, h); rays(g, R * .5, h * .4, 18, 'rgba(255,224,138,.13)'); },
        jgold(g, R, h) { const b = g.createLinearGradient(0, 0, R, h); b.addColorStop(0, '#1E170C'); b.addColorStop(.5, '#0B0906'); b.addColorStop(1, '#1A140A'); g.fillStyle = b; g.fillRect(0, 0, R, h); g.strokeStyle = '#D9B45B'; g.lineWidth = .45; rr(g, 1.8, 1.8, R - 3.6, h - 3.6, 2.5); g.stroke(); },
        jpop(g, R, h) { g.fillStyle = '#FFD84D'; g.fillRect(0, 0, R, h); rays(g, R / 3, 22, 20, 'rgba(255,255,255,.42)'); },
    };
    const C = {
        jblue: { label: '藍底', hd: N, ht: '#FFF', lb: '#FFF', li: I, num: '#C8102E', sub: '#2F3470', cb: '#FFF', cf: N, ln: I, dash: I },
        jred: { label: '喜慶紅', hd: '#C4202E', ht: '#FFE9A8', lb: '#FFF9EC', li: '#5A1018', num: '#C4202E', sub: '#FFF4D6', cb: '#FFE08A', cf: '#9E1420', ln: '#D9AE58', dash: '#FFF' },
        jgold: { label: '黑金', hd: '#12100B', ht: '#EBCB7E', lb: '#FFFDF6', li: '#2A2110', num: '#8A5A00', sub: '#F6E8C3', cb: '#D9B45B', cf: '#15110A', ln: '#D9B45B', dash: '#FFF' },
        jpop: { label: '黃底', hd: N, ht: '#FFD84D', lb: '#FFF', li: I, num: '#C8102E', sub: I, cb: N, cf: '#FFF', ln: I, dash: I },
    };
    /** 哪一個月份：兩隻熊趴在日曆後面，日曆上寫大大的幾月 */
    const month = (g, x, y, m, c) => {
        bears(g, x + 2, y, 12); rr(g, x, y + 5.6, 16, 11.4, 1.8); g.fillStyle = '#FFF'; g.fill();
        g.save(); rr(g, x, y + 5.6, 16, 11.4, 1.8); g.clip(); g.fillStyle = '#D3122B'; g.fillRect(x, y + 5.6, 16, 2.5); g.restore();
        rr(g, x, y + 5.6, 16, 11.4, 1.8); g.strokeStyle = c.ln; g.lineWidth = .45; g.stroke();
        for (const q of [4, 12]) { rr(g, x + q - .5, y + 4.6, 1, 2.6, .5); g.fillStyle = '#FFF'; g.fill(); g.strokeStyle = I; g.lineWidth = .3; g.stroke(); }
        out(g, `${m}月`, x + 8, y + 15.3, 7, '#C8102E', '', 0, 14, 'center');
    };
    const plates = (w, h, s) => { const pw = Math.min(s - 5, 44); return [{ x: (s - pw) / 2, y: h - 12.8, w: pw, h: 9.3 }, { x: s + (w > 120 ? 9 : 5), y: h - 18.3, w: w > 120 ? 46 : 32, h: 7.8, k: 5.8 }]; };
    return Object.entries(C).map(([id, c]) => ({
        id, label: c.label, num: c.num, dash: c.dash, plates,
        whole(g, w, h, s, d) {
            const R = w - s, long = w > 120, L = long ? 9 : 5, S = joinShops(), n = S.length, big = h > 60, o = { t: v.jt.trim() || '公司台月月抽', b: v.jb.trim() || '總獎金2萬元禮券', long, dy: (h - 55.4) / 2 };
            g.fillStyle = c.lb; g.fillRect(0, 0, s, h); g.fillStyle = c.hd; g.fillRect(0, 0, s, 12.5);
            text(g, n > 1 ? `${CN[n] || n}店聯合` : S[0] || '摸彩券', s / 2, 8.8, 7, c.ht, 'H', s - 5, 'center'); text(g, v.jm ? `${v.jm}月份 ${o.t}` : o.t, s / 2, big ? 19.6 : 18.2, 3.9, c.num, 'H', s - 5, 'center');
            ['姓名', '電話'].forEach((t, i) => { const y = (big ? 31 : 25.8) + i * (big ? 11.5 : 7.8); text(g, t, 3.5, y, 3.5, c.li, 'B', 9); g.strokeStyle = c.li; g.lineWidth = .25; g.beginPath(); g.moveTo(11.5, y + .8); g.lineTo(s - 3.5, y + .8); g.stroke(); });
            text(g, '這一聯投入摸彩箱', s / 2, h - 14.6, 2.7, c.li, 'B', s - 5, 'center');
            g.save(); g.translate(s, 0); g.beginPath(); g.rect(0, 0, R, h); g.clip(); back[id](g, R, h); HEAD[id](g, R, L, o);
            brand(g, d.shop, L - 1, .3, 31) || text(g, d.shop, L, 8, 4.2, c.sub, 'H', R - L - 22); pill(g, '兌獎聯', R - L - 14.5, 3.6, 15, 5.8, 3.6, id === 'jblue' ? '#FFF' : c.cb, c.cf);
            // 有哪幾間店；分開編號的時候，前面寫是哪個英文字
            const cw = (R - L * 2 - (n - 1) * 1.6) / n; S.forEach((q, i) => pill(g, `${v.jn === 'abc' && n > 1 ? `${LETTER[i]} ` : ''}${q.replace(/(.)店$/, '$1')}`, L + i * (cw + 1.6), h - 24.5, cw, 5.1, 3.6, c.cb, c.cf));
            if (v.jm) { g.save(); g.translate(R - (long ? 26.3 : 20.4), h - 18.9); g.scale(.94, .94); month(g, 0, 0, v.jm, c); g.restore(); } else bears(g, R - (long ? 28 : 21.5), h - 17.4, 17);
            text(g, `抽獎日期 ${d.date}`, L, h - 7.2, 3.1, c.sub, 'B', long ? 60 : 32); if (!d.date) { g.strokeStyle = c.sub; g.lineWidth = .25; g.beginPath(); g.moveTo(L + 13.6, h - 6.5); g.lineTo(L + (long ? 46 : 32), h - 6.5); g.stroke(); }
            text(g, d.note, L, h - 3, 2.7, c.sub, 'B', long ? 60 : 32); g.restore();
            plates(w, h, s).forEach(p => { rr(g, p.x, p.y, p.w, p.h, 2); g.fillStyle = '#FFF'; g.fill(); g.strokeStyle = c.ln; g.lineWidth = .45; g.stroke(); });
        },
    }));
})();
