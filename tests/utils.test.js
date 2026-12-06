const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../assets/js/utils.js');

test('fmtBytes menulis satuan yang benar', () => {
  assert.equal(U.fmtBytes(500), '500 B');
  assert.equal(U.fmtBytes(2048), '2.0 KB');
  assert.equal(U.fmtBytes(5 * 1048576), '5.00 MB');
});

test('stripExt hanya membuang akhiran terakhir', () => {
  assert.equal(U.stripExt('foto.final.JPG'), 'foto.final');
  assert.equal(U.stripExt('tanpa-akhiran'), 'tanpa-akhiran');
});

test('esc mengamankan karakter HTML', () => {
  assert.equal(U.esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('toBytes membaca KB dan MB', () => {
  assert.equal(U.toBytes(300, 'KB'), 307200);
  assert.equal(U.toBytes(2, 'MB'), 2097152);
  assert.equal(U.toBytes('abc', 'KB'), 0);
});

test('parsePageRanges: contoh umum', () => {
  assert.deepEqual(U.parsePageRanges('1-3, 5', 10).pages, [0, 1, 2, 4]);
  assert.deepEqual(U.parsePageRanges('8-', 10).pages, [7, 8, 9]);
  assert.deepEqual(U.parsePageRanges(' 2 ,2, 1 ', 3).pages, [1, 0]);
});

test('parsePageRanges: input salah memberi pesan', () => {
  assert.ok(U.parsePageRanges('', 5).error);
  assert.ok(U.parsePageRanges('abc', 5).error);
  assert.ok(U.parsePageRanges('0', 5).error);
  assert.ok(U.parsePageRanges('6', 5).error);
  assert.ok(U.parsePageRanges('4-2', 5).error);
});

test('coverCrop: foto lebar dipotong kiri-kanan, tinggi penuh', () => {
  const r = U.coverCrop(4000, 3000, 354, 472);
  assert.ok(Math.abs(r.sh - 3000) < 1e-6);
  assert.ok(Math.abs(r.sw / r.sh - 354 / 472) < 1e-6);
  assert.ok(Math.abs(r.sx + r.sw / 2 - 2000) < 1e-6);
});

test('coverCrop: zoom memperkecil area, geser tidak keluar foto', () => {
  const z1 = U.coverCrop(1000, 1000, 600, 600, 1);
  const z2 = U.coverCrop(1000, 1000, 600, 600, 2);
  assert.ok(Math.abs(z2.sw - z1.sw / 2) < 1e-6);
  const edge = U.coverCrop(1000, 1000, 600, 600, 2, -5, 9);
  assert.equal(edge.sx, 0);
  assert.ok(Math.abs(edge.sy + edge.sh - 1000) < 1e-6);
});

test('fitScale tidak pernah memperbesar', () => {
  assert.equal(U.fitScale(1000, 500, 2000), 1);
  assert.equal(U.fitScale(4000, 2000, 2000), 0.5);
});

test('pageLayout A4: foto lebar membuat halaman mendatar dan pas di tengah', () => {
  const p = U.pageLayout({ imgW: 2000, imgH: 1000, pageMode: 'a4', marginPt: 14 });
  assert.ok(p.pageW > p.pageH);
  assert.ok(p.drawW <= p.pageW - 28 + 1e-6 && p.drawH <= p.pageH - 28 + 1e-6);
  assert.ok(Math.abs(p.x - (p.pageW - p.drawW) / 2) < 1e-6);
});

test('pageLayout sesuai ukuran foto', () => {
  const p = U.pageLayout({ imgW: 800, imgH: 400, pageMode: 'photo', marginPt: 0 });
  assert.equal(p.pageW, 600);
  assert.equal(p.pageH, 300);
  assert.equal(p.x, 0);
});

test('rotatedOrigin: sudut 0 sama dengan pusat dikurangi setengah ukuran', () => {
  const o = U.rotatedOrigin(100, 200, 40, 20, 0);
  assert.ok(Math.abs(o.x - 80) < 1e-9 && Math.abs(o.y - 190) < 1e-9);
});

test('rotatedOrigin: titik tengah gambar tetap di (cx, cy) setelah diputar', () => {
  const w = 60, h = 20, deg = 35, cx = 300, cy = 400;
  const o = U.rotatedOrigin(cx, cy, w, h, deg);
  const t = (deg * Math.PI) / 180;
  const midX = o.x + (w / 2) * Math.cos(t) - (h / 2) * Math.sin(t);
  const midY = o.y + (w / 2) * Math.sin(t) + (h / 2) * Math.cos(t);
  assert.ok(Math.abs(midX - cx) < 1e-9 && Math.abs(midY - cy) < 1e-9);
});

test('bboxOfAlpha menemukan kotak goresan', () => {
  const w = 10, h = 8;
  const d = new Uint8ClampedArray(w * h * 4);
  for (const [x, y] of [[2, 3], [6, 5]]) d[(y * w + x) * 4 + 3] = 255;
  assert.deepEqual(U.bboxOfAlpha(d, w, h), { x: 2, y: 3, w: 5, h: 3 });
  assert.equal(U.bboxOfAlpha(new Uint8ClampedArray(w * h * 4), w, h), null);
});

test('padNum', () => {
  assert.equal(U.padNum(7, 3), '007');
});

test('whiteToAlpha: putih jadi transparan, hitam tetap pekat, transparan tidak menjadi pekat', () => {
  const d = new Uint8ClampedArray([
    255, 255, 255, 255,   // putih
    0, 0, 0, 255,         // hitam
    0, 0, 0, 0,           // sudah transparan
    200, 200, 200, 255    // abu-abu: sebagian transparan
  ]);
  U.whiteToAlpha(d);
  assert.equal(d[3], 0);
  assert.equal(d[7], 255);
  assert.equal(d[11], 0);
  assert.ok(d[15] > 0 && d[15] < 255);
});
