// 場地圖的 3D 畫面：台子放哪裡、誰租的由 index.html 決定，這裡只負責畫和手指操作。改完要重新打包：npm run floor
import { machine, T } from './machine.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const U = 80 / 54, SIZE = 44 / 54, TOP = 191 * SIZE, MAX = 150;          // 地圖 1 格＝U 公分；SIZE 要跟 index.html 的 FL_W 一起改
const FOV = 36, TILT = .58;
const COLOR = { ok: '#1C7358', b: '#C42552', own: '#2F5FC4', e: '#FFFFFF', mv: '#20249A', on: '#FFC24A' };

export function createFloor(el, { pick, grab, move, drop }) {
    const gl = new T.WebGLRenderer({ antialias: true, alpha: true }); gl.shadowMap.enabled = true; gl.shadowMap.type = T.PCFShadowMap; gl.shadowMap.autoUpdate = false; gl.toneMapping = T.NeutralToneMapping; gl.toneMappingExposure = 1.04; el.replaceChildren(gl.domElement); gl.domElement.style.cssText = 'display:block; touch-action:none;';
    const scene = new T.Scene(), cam = new T.PerspectiveCamera(FOV, 1, 120, 6000), pm = new T.PMREMGenerator(gl); scene.environment = pm.fromScene(new RoomEnvironment(), .04).texture; scene.environmentIntensity = .6; pm.dispose();
    const sun = new T.DirectionalLight(0xffffff, 1.7); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0008; sun.shadow.normalBias = 1.4; scene.add(sun, sun.target);
    // 同材質合併成一個，全部台子一次畫完
    const proto = machine(true); proto.scale.setScalar(SIZE); proto.updateMatrixWorld(true); const by = new Map(), parts = [];
    proto.traverse(o => { if (!o.isMesh) return; const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone(); g.applyMatrix4(o.matrixWorld); by.set(o.material, [...(by.get(o.material) || []), g]); });
    for (const [m, gs] of by) { const p = new T.InstancedMesh(mergeGeometries(gs), m, MAX); p.castShadow = p.receiveShadow = !m.transparent; p.renderOrder = m.transparent ? 5 : 0; p.frustumCulled = false; p.count = 0; p.setColorAt(0, new T.Color()); parts.push(p); scene.add(p); }
    const base = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({ color: 0x20249a, roughness: .7 })), floor = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshStandardMaterial({ color: 0xf7faff, roughness: .9 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(base, floor);
    const grid = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ transparent: true, opacity: .5, toneMapped: false })); { const c = document.createElement('canvas'); c.width = c.height = 64; const k = c.getContext('2d'); k.fillStyle = '#FFF'; k.fillRect(0, 0, 64, 64); k.fillStyle = '#C5D2F2'; k.fillRect(0, 0, 64, 2); k.fillRect(0, 0, 2, 64); const t = new T.CanvasTexture(c); t.wrapS = t.wrapT = T.RepeatWrapping; grid.material.map = t; } grid.rotation.x = -Math.PI / 2; grid.position.y = .4; scene.add(grid);
    // 頂蓋：名字、號碼、繳了沒
    const tags = [], tagGeo = new T.PlaneGeometry(62, 58);
    const tag = i => tags[i] ||= (() => { const c = document.createElement('canvas'); c.width = c.height = 224; const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; const m = new T.Mesh(tagGeo, new T.MeshBasicMaterial({ map: t, toneMapped: false, transparent: true })); m.rotation.x = -Math.PI / 2; m.renderOrder = 6; scene.add(m); return { c, t, m, key: '' }; })();
    const paint = (g, d) => {
        const kind = d.on ? 'on' : d.k, key = [kind, d.no, d.n, d.off].join('|'); if (g.key === key) return; g.key = key;
        const k = g.c.getContext('2d'), ink = kind === 'e' ? '#4A4F85' : kind === 'on' ? '#171A4D' : '#FFF', name = [...(d.n || '空台')]; k.clearRect(0, 0, 224, 224);
        k.fillStyle = COLOR[kind]; k.beginPath(); k.roundRect(5, 5, 214, 214, 26); k.fill(); if (kind === 'e') { k.strokeStyle = '#B9C4EC'; k.lineWidth = 5; k.stroke(); }
        k.fillStyle = ink; k.textBaseline = 'middle'; k.textAlign = 'left'; k.font = '800 46px RoundNum, sans-serif'; k.fillText(d.no, 20, 42);
        k.textAlign = 'center'; const rows = name.length > 4 ? [name.slice(0, Math.ceil(name.length / 2)), name.slice(Math.ceil(name.length / 2))] : [name], size = Math.min(80, 200 / Math.max(...rows.map(r => r.length)), rows.length > 1 ? 56 : 80); k.font = `400 ${size}px Huninn, "PingFang TC", sans-serif`; rows.forEach((r, i) => k.fillText(r.join(''), 112, (rows.length > 1 ? 106 : 124) + i * size * 1.05));
        if (kind === 'b') { k.font = '400 42px Huninn, "PingFang TC", sans-serif'; k.fillText('沒繳', 112, 193); }
        if (kind === 'ok') { k.strokeStyle = ink; k.lineWidth = 13; k.lineCap = k.lineJoin = 'round'; k.beginPath(); k.moveTo(166, 40); k.lineTo(180, 55); k.lineTo(203, 26); k.stroke(); }
        g.t.needsUpdate = true;
    };
    let items = [], H = 420, edit = false, raf = 0, live = true, ready = false;
    const wx = x => (x - 180) * U, wz = y => (y - H / 2) * U, mt = new T.Matrix4(), ro = new T.Matrix4(), col = new T.Color();
    const place = (d, i) => { const up = d.lift ? 26 : 0; mt.makeTranslation(wx(d.x), up, wz(d.y)).multiply(ro.makeRotationY(d.r * Math.PI / 2)); col.set(d.off ? 0x59606e : d.k === 'e' ? 0xa4abba : 0xffffff); parts.forEach(p => { p.setMatrixAt(i, mt); p.setColorAt(i, col); p.instanceMatrix.needsUpdate = p.instanceColor.needsUpdate = true; }); const g = tag(i); g.m.visible = true; g.m.position.set(wx(d.x), TOP + 1 + up, wz(d.y)); g.m.material.opacity = d.off ? .25 : 1; paint(g, d); };
    const ctl = new OrbitControls(cam, gl.domElement); ctl.enablePan = false; ctl.enableDamping = true; ctl.minPolarAngle = .02; ctl.maxPolarAngle = 1.15; ctl.rotateSpeed = .6; ctl.addEventListener('change', () => draw());
    const draw = () => { if (!raf && live && ready) raf = requestAnimationFrame(() => { raf = 0; if (!edit) ctl.update(); gl.render(scene, cam); }); };
    /** 剛好把整個場地放進畫面 */
    const fit = () => {
        const w = el.clientWidth, h = el.clientHeight; if (!w || !h || !ready) return; gl.setPixelRatio(Math.min(2, devicePixelRatio)); gl.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
        const tilt = TILT, v = new T.Vector3(), X = 194 * U, Z = (H / 2 + 8) * U, pts = [[-X, 0, Z], [X, 0, Z], [-X, 0, -Z], [X, 0, -Z], [-X + 20, TOP, Z - 14], [X - 20, TOP, Z - 14], [-X + 30, TOP, -Z + 10], [X - 30, TOP, -Z + 10]]; let lo = 300, hi = 5000, oz = 0;
        for (let n = 0; n < 26; n++) { const d = (lo + hi) / 2; let a = 0, t = -9, b = 9; cam.position.set(0, d * Math.cos(tilt), d * Math.sin(tilt) + oz); cam.lookAt(0, 0, oz); cam.updateMatrixWorld(); pts.forEach(p => { v.set(...p).project(cam); a = Math.max(a, Math.abs(v.x)); t = Math.max(t, v.y); b = Math.min(b, v.y); }); oz -= (t + b) / 2 * d * Math.tan(FOV * Math.PI / 360); if (Math.max(a, (t - b) / 2) > .985) lo = d; else hi = d; }
        ctl.target.set(0, 0, oz); ctl.minDistance = hi * .45; ctl.maxDistance = hi * 1.15; ctl.update(); draw();
    };
    const P = new T.Vector2(), ray = new T.Raycaster(), plane = new T.Plane(new T.Vector3(0, 1, 0), -TOP), at = new T.Vector3();
    const aim = e => { const b = gl.domElement.getBoundingClientRect(); P.set((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2); ray.setFromCamera(P, cam); };
    const hit = e => { aim(e); parts.forEach(p => p.computeBoundingSphere()); const h = ray.intersectObjects([...parts, ...tags.filter(t => t.m.visible).map(t => t.m)])[0]; return h && items[h.instanceId ?? tags.findIndex(t => t.m === h.object)]; };
    let g = null, tap = null;
    const down = e => { if (g || !e.isPrimary) { if (g && !edit) g.mv = true; return; } const d = hit(e); g = { d, x: e.clientX, y: e.clientY, mv: false, id: e.pointerId }; if (edit && d) { ray.ray.intersectPlane(plane, at); g.ox = d.x - at.x / U; g.oy = d.y - at.z / U; gl.domElement.setPointerCapture(e.pointerId); grab?.(d.id); } };
    const mvv = e => { if (!g || e.pointerId !== g.id) return; if (!g.mv && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6) return; g.mv = true; if (!edit || !g.d) return; aim(e); if (!ray.ray.intersectPlane(plane, at)) return; const i = items.indexOf(g.d); if (i < 0) return; Object.assign(g.d, move(g.d.id, at.x / U + g.ox, at.z / U + g.oy), { lift: true }); place(g.d, i); gl.shadowMap.needsUpdate = true; draw(); };
    const up = e => { if (!g || e.pointerId !== g.id) return; const s = g; g = null; if (edit) { if (s.d) { s.d.lift = false; drop(s.d.id, s.mv); } } else tap = s.d && !s.mv && e.type === 'pointerup' ? s.d.id : null; };
    const cv = gl.domElement; cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', mvv); cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('click', () => { const id = tap; tap = null; if (id && !edit) pick(id); });      // 等 click 才打開小卡，不然同一下會點到後面的遮罩把它關掉
    T.DefaultLoadingManager.onLoad = () => draw();
    return {
        canvas: cv, fit,
        set(list, o) {
            items = list.map(d => ({ ...d })); const re = !ready || o.H !== H || o.edit !== edit; ready = true; H = o.H; edit = o.edit; ctl.enabled = !edit;
            parts.forEach(p => { p.count = items.length; }); items.forEach(place); tags.slice(items.length).forEach(t => { t.m.visible = false; });
            base.scale.set(384 * U, 26, (H + 24) * U); base.position.y = -13.4; base.material.color.set(edit ? 0xf0a81c : 0x20249a); floor.scale.set(364 * U, (H + 4) * U, 1); floor.position.y = .1; grid.scale.copy(floor.scale); grid.visible = edit; grid.material.map.repeat.set(13, (H + 4) / 28);
            sun.position.set(-260, 1100, 420); Object.assign(sun.shadow.camera, { left: -420, right: 420, top: 560, bottom: -560, near: 200, far: 2200 }); sun.shadow.camera.updateProjectionMatrix(); gl.shadowMap.needsUpdate = true; if (re) fit(); draw();
        },
        /** 目前畫面上某台頂蓋的位置（測試用） */
        spot(id) { const d = items.find(x => x.id === id), v = new T.Vector3(wx(d.x), TOP, wz(d.y)).project(cam), b = cv.getBoundingClientRect(); return [b.left + (v.x + 1) / 2 * b.width, b.top + (1 - v.y) / 2 * b.height]; },
        dispose() { live = false; cancelAnimationFrame(raf); ctl.dispose(); gl.dispose(); gl.forceContextLoss(); cv.remove(); },
    };
}
