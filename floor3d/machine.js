// 娃娃機模型，照台主店裡的「選物販賣機 II 代」做的；單位大約是公分，正面朝 +z
import * as T from 'three';
const tx = u => { const t = new T.TextureLoader().load(`/floor/${u}.webp`); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; return t; };
let M;
const mats = () => M ||= {
  white: new T.MeshStandardMaterial({ color: 0xf1f4f8, roughness: .42, metalness: .12 }), dark: new T.MeshStandardMaterial({ color: 0x2b303c, roughness: .6 }),
  metal: new T.MeshStandardMaterial({ color: 0xc9d0d8, roughness: .25, metalness: .85 }), red: new T.MeshStandardMaterial({ color: 0xc8372d, roughness: .4 }), yellow: new T.MeshStandardMaterial({ color: 0xffc21a, roughness: .35 }), green: new T.MeshStandardMaterial({ color: 0x3cb54a, roughness: .35, emissive: 0x1a6b26, emissiveIntensity: .5 }), blue: new T.MeshStandardMaterial({ color: 0x3f74d8, roughness: .4 }),
  glass: new T.MeshPhysicalMaterial({ color: 0xdff0ff, transparent: true, opacity: .13, roughness: .05, depthWrite: false, side: T.DoubleSide }), sign: new T.MeshStandardMaterial({ map: tx('sign'), roughness: .5, emissive: 0xffffff, emissiveMap: tx('sign'), emissiveIntensity: .12 }),
  sky: new T.MeshStandardMaterial({ map: tx('sky'), roughness: .6 }), back: new T.MeshStandardMaterial({ map: tx('sky'), roughness: .7, emissive: 0xffffff, emissiveMap: tx('sky'), emissiveIntensity: .1 }), gl: new T.MeshStandardMaterial({ map: tx('godl'), roughness: .5 }), gr: new T.MeshStandardMaterial({ map: tx('godr'), roughness: .5 }), desk: new T.MeshStandardMaterial({ color: 0xe5407f, roughness: .45 }),
  toys: [0xffb3c7, 0xffd66b, 0x9fd8a4, 0xa9c8ff, 0xffffff, 0xd9b48a, 0xc9a7f0].map(c => new T.MeshStandardMaterial({ color: c, roughness: .85 })), ink: new T.MeshStandardMaterial({ color: 0x171a3d, roughness: .5 }),
};
export function machine(lite) {
  const m = mats(), g = new T.Group(), W = 80, D = 78;
  const box = (w, h, d, x, y, z, k, p = g) => { const o = new T.Mesh(new T.BoxGeometry(w, h, d), k); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; p.add(o); return o; };
  const cyl = (r, r2, h, x, y, z, k, p = g, n = 20) => { const o = new T.Mesh(new T.CylinderGeometry(r, r2, h, n), k); o.position.set(x, y, z); o.castShadow = true; p.add(o); return o; };
  const face = (w, h, x, y, z, k, ry = 0, rx = 0) => { const o = new T.Mesh(new T.PlaneGeometry(w, h), k); o.position.set(x, y, z); o.rotation.set(rx, ry, 0); o.receiveShadow = true; g.add(o); return o; };
  // 鋁框
  for (const x of [-1, 1]) for (const z of [-1, 1]) { box(5, 184, 5, x * (W / 2 - 2.5), 96, z * (D / 2 - 2.5), m.white); if (!lite) cyl(3, 3, 4, x * (W / 2 - 6), 2, z * (D / 2 - 6), m.dark); }
  box(W, 5, D, 0, 187.5, 0, m.white); box(W, 5, D, 0, 157, 0, m.white); box(W, 6, D, 0, 72, 0, m.white); box(W, 4, D, 0, 6, 0, m.white);
  // 招牌燈箱
  box(W - 6, 26, D - 6, 0, 172, 0, m.white); face(W - 10, 26, 0, 172, D / 2 + .1, m.sign); face(D - 10, 26, W / 2 - 2.4, 172, 0, m.sky, Math.PI / 2); face(D - 10, 26, -W / 2 + 2.4, 172, 0, m.sky, -Math.PI / 2);
  // 玻璃門：白框＋把手＋鉸鍊
  const zf = D / 2 + 1; for (const [w, h, x, y] of [[70, 5, 0, 151], [70, 5, 0, 78], [5, 78, -33, 114.5], [5, 78, 33, 114.5]]) box(w, h, 3, x, y, zf, m.white);
  if (!lite) { box(9, 1.6, 2, -26, 151, zf + 2.2, m.metal); box(9, 1.6, 2, -26, 78, zf + 2.2, m.metal); for (const y of [90, 105, 120, 135]) box(1.2, 6, 1.5, 35.4, y, zf + 1.6, m.metal); }
  // 裡面：背板天空、地板、娃娃
  face(W - 10, 80, 0, 114.5, -D / 2 + 3, m.back); box(W - 8, 2, D - 8, 0, 76, 0, m.white); box(W - 8, 1.5, D - 8, 0, 154, 0, m.dark);
  const glass = [face(62, 69, 0, 114.5, zf, m.glass), face(D - 10, 79, W / 2 - 1.5, 114.5, 0, m.glass, Math.PI / 2), face(D - 10, 79, -W / 2 + 1.5, 114.5, 0, m.glass, Math.PI / 2)]; glass.forEach(o => { o.receiveShadow = false; o.renderOrder = 5; });
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0, n = lite ? 13 : 30; i < n; i++) {
    const r = 6.5 + rnd() * 2, p = new T.Group(), k = m.toys[i % 7]; p.position.set(-22 + rnd() * 46, 77 + r + (i > n * .6 ? 9 : 0), -24 + rnd() * 48); p.rotation.set((rnd() - .5) * .8, (rnd() - .5) * 1.6, (rnd() - .5) * .9);
    if (p.position.x < -14 && p.position.z > 10) p.position.z -= 26;
    const sp = (R, x, y, z, q) => { const o = new T.Mesh(new T.SphereGeometry(R, lite ? 10 : 20, lite ? 8 : 16), q); o.position.set(x, y, z); o.castShadow = !lite; p.add(o); };
    sp(r, 0, 0, 0, k); sp(r * .33, -r * .68, r * .75, 0, k); sp(r * .33, r * .68, r * .75, 0, k); if (!lite) { sp(r * .1, -r * .34, r * .12, r * .92, m.ink); sp(r * .1, r * .34, r * .12, r * .92, m.ink); sp(r * .34, 0, -r * .2, r * .74, m.toys[4]); sp(r * .09, 0, -r * .1, r * 1.07, m.ink); }
    g.add(p);
  }
  if (!lite) { box(20, 14, 1.5, -26, 84, 14, m.glass); box(1.5, 14, 22, -16, 84, 25, m.glass); }
  // 天車和夾子
  const c = new T.Group(); g.add(c); g.userData.claw = c; box(64, 2.5, 3, 0, 150.5, -2, m.metal); c.position.set(-12, 0, -2);
  box(15, 7, 13, 0, 146, 0, m.metal, c); const h = new T.Group(); c.add(h); g.userData.head = h; cyl(.5, .5, 16, 0, 137, 0, m.dark, h, 8); cyl(4, 4, 9, 0, 128, 0, m.metal, h); cyl(4.5, 4.5, 4, 0, 122, 0, m.red, h); cyl(3, 2, 4, 0, 118, 0, m.dark, h);
  for (let i = 0; i < 3; i++) { const a = new T.Group(); a.rotation.y = i * Math.PI * 2 / 3 + .5; h.add(a); const t = new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3([[2, 118], [9, 115], [12, 108], [10, 101], [6, 97]].map(q => new T.Vector3(q[0], q[1], 0))), 16, .8, 7), m.metal); t.castShadow = true; a.add(t); }
  // 下半身：貼紙、控制台、搖桿、投幣口、出貨口
  box(W - 5, 64, D - 5, 0, 39, 0, m.white); face(W - 10, 62, 0, 39, D / 2 + .1, m.sky); for (const q of [-1, 1]) face(D - 10, 62, q * (W / 2 - 2.3), 39, 0, m.sky, q * Math.PI / 2); face(72, 182, 0, 97, -D / 2 - .1, m.white, Math.PI);
  for (let i = 0; i < 6; i++) box(34, 2, .6, 0, 34 + i * 5, -D / 2 - .4, m.toys[3]); for (const [w, h, y] of [[56, 1.4, 70], [56, 1.4, 154]]) box(w, h, .6, 0, y, -D / 2 - .4, m.metal); box(24, 14, .6, 0, 112, -D / 2 - .4, m.yellow); box(16, 1.6, .4, 0, 114.500, -D / 2 - .8, m.dark); box(16, 1.6, .4, 0, 109.500, -D / 2 - .8, m.dark);
  face(19.5, 34, -24.8, 51, D / 2 + .3, m.gl); face(18.5, 34, 25.3, 51, D / 2 + .3, m.gr);
  const zc = D / 2 + 7; box(30, 48, 14, 0, 30, zc, m.white); const top = new T.Group(); top.position.set(0, 57, zc + 1); top.rotation.x = .35; g.add(top); box(33, 3, 18, 0, 0, 0, m.white, top); const dk = new T.Mesh(new T.PlaneGeometry(32, 17), m.desk); dk.rotation.x = -Math.PI / 2; dk.position.y = 1.6; if (!lite) top.add(dk); else { const q = box(32, .4, 17, 0, 1.7, 0, m.desk, top); }
  cyl(3.4, 3.8, 1.6, -2, 2.5, 0, m.blue, top); cyl(.9, .9, 9, -2, 7, 0, m.yellow, top); const kn = new T.Mesh(new T.SphereGeometry(2.6, 20, 16), m.yellow); kn.position.set(-2, 12, 0); kn.castShadow = true; top.add(kn); cyl(3, 3, 2, -11, 2.7, 1, m.dark, top); cyl(2.3, 2.3, 1.6, -11, 4, 1, m.green, top);
  const zz = zc + 7; if (!lite) { box(25, 38, .8, 0, 29, zz + .2, m.white); box(1.4, 3, 1, 10.5, 30, zz + 1, m.metal); }
  for (const x of [-5.5, 5.5]) { box(7, 13, 1, x, 39, zz + .9, m.metal); box(.9, 5, .4, x, 41, zz + 1.5, m.dark); box(3.4, 3, .4, x, 35.5, zz + 1.5, m.dark); }
  box(21, 17, 1, -25.5, 20, D / 2 + .6, m.white); box(17, 13, .6, -25.5, 20, D / 2 + 1.2, m.dark);
  return g;
}
export { T };
