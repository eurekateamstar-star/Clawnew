/** 照片縮成 小圖＋大圖（最長邊 1280）接在一起，cut 是小圖的長度。台主專區和店長的地圖共用 */
export async function pack(file) {
    const url = URL.createObjectURL(file), im = new Image(); im.src = url; try { await im.decode(); } catch { throw new Error('這張照片打不開，換一張試試'); }
    const shrink = (max, q) => { const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k)); const g = c.getContext('2d'); g.fillStyle = '#FFF'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height); return new Promise((y, n) => c.toBlob(b => b ? y(b) : n(new Error('照片處理失敗，換一張試試')), 'image/jpeg', q)); };
    const t = await shrink(320, .75); let b = await shrink(1280, .8); if (b.size > 800_000) b = await shrink(1000, .65); URL.revokeObjectURL(url);
    return { data: new Blob([t, b]), cut: String(t.size) };
}
export const WHY = ['夾子壞了', '吃錢', '沒反應', '搖桿按鈕', '燈不亮', '其他'];
