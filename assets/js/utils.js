/* =========================================================
   RNADocs — fungsi pembantu (murni, tanpa DOM)
   Taruh file ini di: assets/js/utils.js
   Bagian ini punya pengujian otomatis: jalankan  node --test tests/
   ========================================================= */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RNAUtils = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  const fmtBytes = (b) =>
    b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(2)} MB`;

  const stripExt = (name) => String(name).replace(/\.[^/.]+$/, '');

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const toBytes = (value, unit) => (Number(value) || 0) * (unit === 'MB' ? 1048576 : 1024);

  /* "1-3, 5, 8-"  ->  { pages: [0,1,2,4,7,...] }  (nomor mulai dari 0) atau { error: '...' } */
  function parsePageRanges(text, total) {
    const src = String(text || '').trim();
    if (!src) return { error: 'Isi nomor halamannya dulu, misalnya 1-3, 5.' };
    const out = [];
    const seen = new Set();
    for (const raw of src.split(',')) {
      const part = raw.trim();
      if (!part) continue;
      let a, b, m;
      if ((m = /^(\d+)$/.exec(part))) {
        a = b = Number(m[1]);
      } else if ((m = /^(\d+)\s*-\s*(\d*)$/.exec(part))) {
        a = Number(m[1]);
        b = m[2] === '' ? total : Number(m[2]);
      } else {
        return { error: `"${part}" belum dimengerti. Tulis seperti: 1-3, 5, 8-` };
      }
      if (a < 1 || b < 1 || a > total || b > total) {
        return { error: `Nomor halaman harus antara 1 dan ${total}.` };
      }
      if (a > b) return { error: `"${part}" terbalik. Tulis dari yang kecil ke yang besar.` };
      for (let i = a; i <= b; i++) {
        if (!seen.has(i)) { seen.add(i); out.push(i - 1); }
      }
    }
    if (!out.length) return { error: 'Isi nomor halamannya dulu, misalnya 1-3, 5.' };
    return { pages: out };
  }

  /* Bagian foto yang diambil untuk pas foto (isi penuh kotak, bisa digeser dan diperbesar). */
  function coverCrop(srcW, srcH, outW, outH, zoom = 1, cx = 0.5, cy = 0.5) {
    const base = Math.max(outW / srcW, outH / srcH);
    const scale = base * Math.max(1, zoom);
    const sw = outW / scale;
    const sh = outH / scale;
    const sx = clamp(cx * srcW - sw / 2, 0, Math.max(0, srcW - sw));
    const sy = clamp(cy * srcH - sh / 2, 0, Math.max(0, srcH - sh));
    return { sx, sy, sw, sh };
  }

  /* Skala supaya sisi terpanjang tidak lebih dari maxSide (tidak pernah memperbesar). */
  const fitScale = (w, h, maxSide) => Math.min(1, maxSide / Math.max(w, h, 1));

  /* Ukuran halaman PDF dan posisi foto di dalamnya (satuan: poin). */
  function pageLayout({ imgW, imgH, pageMode = 'a4', marginPt = 0 }) {
    let pageW, pageH, drawW, drawH;
    if (pageMode === 'photo') {
      drawW = imgW * 0.75;
      drawH = imgH * 0.75;
      pageW = drawW + 2 * marginPt;
      pageH = drawH + 2 * marginPt;
    } else {
      const A4W = 595.28, A4H = 841.89;
      const landscape = imgW > imgH;
      pageW = landscape ? A4H : A4W;
      pageH = landscape ? A4W : A4H;
      const s = Math.min((pageW - 2 * marginPt) / imgW, (pageH - 2 * marginPt) / imgH);
      drawW = imgW * s;
      drawH = imgH * s;
    }
    return { pageW, pageH, drawW, drawH, x: (pageW - drawW) / 2, y: (pageH - drawH) / 2 };
  }

  /* pdf-lib memutar gambar dari pojok kiri bawahnya. Ini menghitung titik itu
     supaya gambar berputar di sekitar titik tengah (cx, cy). */
  function rotatedOrigin(cx, cy, w, h, deg) {
    const t = (deg * Math.PI) / 180;
    const cos = Math.cos(t), sin = Math.sin(t);
    return {
      x: cx - (w / 2) * cos + (h / 2) * sin,
      y: cy - (w / 2) * sin - (h / 2) * cos
    };
  }

  /* Kotak terkecil yang membungkus bagian yang tidak transparan (untuk memotong tanda tangan). */
  function bboxOfAlpha(data, w, h, threshold = 20) {
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  /* Membuat latar putih/terang jadi transparan (untuk foto tanda tangan di atas kertas).
     Piksel yang sudah transparan tetap transparan. Mengubah array RGBA langsung. */
  function whiteToAlpha(data, lo = 170, hi = 235) {
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const a = lum >= hi ? 0 : lum <= lo ? 255 : Math.round((255 * (hi - lum)) / (hi - lo));
      if (a < data[i + 3]) data[i + 3] = a;
    }
    return data;
  }

  const padNum = (n, width) => String(n).padStart(width, '0');

  return { fmtBytes, stripExt, esc, clamp, toBytes, parsePageRanges, coverCrop, fitScale, pageLayout, rotatedOrigin, bboxOfAlpha, whiteToAlpha, padNum };
});
