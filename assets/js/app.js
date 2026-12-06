/* =========================================================
   RNADocs — logika aplikasi
   Taruh file ini di: assets/js/app.js
   Butuh: assets/js/utils.js (dimuat lebih dulu di index.html)
   ========================================================= */
(function () {
  'use strict';

  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'libs/pdf.worker.min.js';

  const { fmtBytes, stripExt, esc, toBytes, parsePageRanges, coverCrop, fitScale,
    pageLayout, rotatedOrigin, bboxOfAlpha, whiteToAlpha, padNum } = window.RNAUtils;

  const $ = (id) => document.getElementById(id);
  const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const isImgFile = (f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name);
  const isHeic = (f) => /\.(heic|heif)$/i.test(f.name) || /heic|heif/i.test(f.type);

  class UserError extends Error {
    constructor(msg) { super(msg); this.name = 'UserError'; this.userMessage = msg; }
  }
  class CancelError extends Error {
    constructor() { super('dibatalkan'); this.name = 'CancelError'; }
  }

  let selectedFiles = [];
  let currentJob = null;
  let lastResult = null;
  const liveUrls = [];

  const uploadStage = $('uploadStage');
  const workspaceStage = $('workspaceStage');
  const textToolBox = $('textToolBox');
  const mainDropzone = $('mainDropzone');
  const mainFileInput = $('mainFileInput');
  const appendFileInput = $('appendFileInput');
  const smartActionGrid = $('smartActionGrid');
  const activeToolBox = $('activeToolBox');
  const finalResultBox = $('finalResultBox');
  const progressBox = $('progressBox');
  const progressBar = $('progressBar');
  const progressText = $('progressText');
  const cancelBtn = $('cancelBtn');

  /* ====================== Alat bantu ====================== */
  function trackUrl(blob) {
    const u = URL.createObjectURL(blob);
    liveUrls.push(u);
    return u;
  }
  function revokeUrls() {
    while (liveUrls.length) URL.revokeObjectURL(liveUrls.pop());
  }

  const scriptJobs = {};
  function loadScript(src) {
    if (!scriptJobs[src]) {
      scriptJobs[src] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = () => {
          delete scriptJobs[src];
          reject(new UserError('Bagian tambahan untuk fitur ini gagal dimuat. Periksa koneksi internet, lalu coba lagi.'));
        };
        document.head.appendChild(s);
      });
    }
    return scriptJobs[src];
  }
  const ensureHeic = async () => { if (!window.heic2any) await loadScript('libs/heic2any.min.js'); };
  const ensureOcr = async () => { if (!window.Tesseract) await loadScript('libs/tesseract.min.js'); };

  const canvasToBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
  const makeCanvas = (w, h) => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  };

  async function normalizeImageFile(file) {
    if (isHeic(file)) {
      await ensureHeic();
      const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
      return Array.isArray(out) ? out[0] : out;
    }
    return file;
  }
  async function decodeBitmap(file) {
    return createImageBitmap(await normalizeImageFile(file));
  }

  function technicalDetail(err) {
    if (err instanceof UserError || err instanceof CancelError) return '';
    const raw = String((err && (err.message || err.name)) || err || '');
    return raw.split('\n')[0].slice(0, 160);
  }

  function explainError(err) {
    if (err instanceof UserError) return err.userMessage;
    const n = (err && err.name) || '';
    const m = (err && err.message) || '';
    if (n === 'PasswordException' || /password|encrypt/i.test(n + ' ' + m)) {
      return 'PDF ini dikunci (dilindungi kata sandi atau pembatasan). Buka dulu di browser lalu pilih Cetak > Simpan sebagai PDF untuk mendapat salinan yang tidak terkunci, kemudian coba lagi.';
    }
    if (/memory|allocation|too large/i.test(m)) {
      return 'File terlalu besar untuk perangkat ini. Coba file yang lebih kecil atau kurangi jumlah file.';
    }
    return 'Maaf, proses ini gagal. Kemungkinan file rusak atau jenisnya tidak didukung. Coba pakai file lain.';
  }

  /* ====================== Pesan, progres, hasil ====================== */
  function showNotice(message, type = 'info', detail = '') {
    let box = $('noticeBox');
    if (!box) {
      box = document.createElement('div');
      box.id = 'noticeBox';
      box.setAttribute('role', 'alert');
      document.querySelector('.container').prepend(box);
    }
    box.className = 'notice ' + (type === 'error' ? 'notice-error' : 'notice-info');
    box.innerHTML = esc(message) + (detail ? `<small class="notice-detail">Detail teknis: ${esc(detail)}</small>` : '');
    box.style.display = 'block';
  }
  function hideNotice() {
    const box = $('noticeBox');
    if (box) box.style.display = 'none';
  }

  function setProgress(frac, text) {
    progressBar.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
    if (text != null) progressText.textContent = text;
  }
  async function tick(frac, text) {
    setProgress(frac, text);
    await new Promise((r) => setTimeout(r, 0));
    if (currentJob && currentJob.cancelled) throw new CancelError();
  }
  cancelBtn.addEventListener('click', () => {
    if (currentJob) {
      currentJob.cancelled = true;
      progressText.textContent = 'Membatalkan...';
    }
  });

  async function runSafely(btn, idleText, task, opts = {}) {
    hideNotice();
    finalResultBox.style.display = 'none';
    revokeUrls();
    currentJob = { cancelled: false };
    cancelBtn.hidden = opts.cancelable === false;
    progressBox.hidden = false;
    setProgress(0.02, 'Memulai...');
    if (btn) { btn.disabled = true; btn.textContent = 'Sedang bekerja...'; }
    try {
      await task();
    } catch (err) {
      if (err instanceof CancelError) {
        showNotice('Proses dibatalkan. Belum ada file yang dibuat.');
      } else {
        console.error(err);
        showNotice(explainError(err), 'error', technicalDetail(err));
      }
    } finally {
      progressBox.hidden = true;
      currentJob = null;
      if (btn) { btn.disabled = false; btn.textContent = idleText; }
    }
  }

  function showDownloadResult({ message, blob, name, preview = false, chain = true }) {
    const url = trackUrl(blob);
    lastResult = { blob, name };
    finalResultBox.innerHTML = `
      ${preview ? `<img class="result-thumb" src="${url}" alt="Pratinjau hasil" />` : ''}
      <div class="result-text">${message}</div>
      <div class="result-actions">
        <a class="btn-download" href="${url}" download="${esc(name)}">Unduh ${esc(name)}</a>
        ${chain ? '<button type="button" class="btn-outline" id="chainBtn">Olah lagi file ini</button>' : ''}
      </div>`;
    finalResultBox.style.display = 'flex';
    if (chain) {
      $('chainBtn').onclick = () => {
        const f = new File([blob], name, { type: blob.type || 'application/octet-stream' });
        startWorkspace([f], false);
      };
    }
    finalResultBox.scrollIntoView({ block: 'nearest' });
  }

  function cleanName(inputId, fallback, ext) {
    const inp = $(inputId);
    const base = ((inp ? inp.value : fallback) || '').trim() || fallback;
    return `${stripExt(base)}.${ext}`;
  }

  /* ====================== Pilih file ====================== */
  mainDropzone.addEventListener('click', (e) => {
    if (e.target === mainFileInput || e.target === appendFileInput) return;
    mainFileInput.click();
  });
  mainDropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); mainFileInput.click(); }
  });
  mainDropzone.addEventListener('dragover', (e) => { e.preventDefault(); mainDropzone.classList.add('dragover'); });
  mainDropzone.addEventListener('dragleave', () => mainDropzone.classList.remove('dragover'));
  mainDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    mainDropzone.classList.remove('dragover');
    if (e.dataTransfer.files.length) startWorkspace(Array.from(e.dataTransfer.files), false);
  });
  mainFileInput.addEventListener('change', (e) => {
    if (e.target.files.length) startWorkspace(Array.from(e.target.files), false);
    mainFileInput.value = '';
  });
  $('addMoreBtn').addEventListener('click', () => appendFileInput.click());
  appendFileInput.addEventListener('change', (e) => {
    if (e.target.files.length) startWorkspace(Array.from(e.target.files), true);
    appendFileInput.value = '';
  });

  $('changeFileBtn').addEventListener('click', () => {
    if (currentJob) currentJob.cancelled = true;
    selectedFiles = [];
    lastResult = null;
    revokeUrls();
    hideNotice();
    finalResultBox.style.display = 'none';
    activeToolBox.style.display = 'none';
    activeToolBox.innerHTML = '';
    workspaceStage.style.display = 'none';
    uploadStage.style.display = 'block';
    window.scrollTo(0, 0);
  });

  /* ====================== Ketik teks jadi PDF ====================== */
  $('openTextToolBtn').addEventListener('click', () => {
    hideNotice();
    uploadStage.style.display = 'none';
    workspaceStage.style.display = 'none';
    textToolBox.style.display = 'block';
    $('plainTextInput').focus();
  });
  $('closeTextToolBtn').addEventListener('click', () => {
    hideNotice();
    textToolBox.style.display = 'none';
    if (selectedFiles.length) workspaceStage.style.display = 'block';
    else uploadStage.style.display = 'block';
  });
  $('savePlainTextPdf').addEventListener('click', () => {
    hideNotice();
    const text = $('plainTextInput').value;
    if (!text.trim()) {
      showNotice('Tulisannya masih kosong. Ketik atau tempel tulisan dulu, lalu simpan.', 'error');
      return;
    }
    if (!window.jspdf) {
      showNotice('Bagian pembuat PDF belum termuat. Muat ulang halaman ini lalu coba lagi.', 'error');
      return;
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF('p', 'mm', 'a4');
    const marginX = 15, marginTop = 20, marginBottom = 20, lineHeight = 5.6, pageH = 297;
    doc.setFontSize(11);
    let y = marginTop;
    doc.splitTextToSize(text, 180).forEach((line) => {
      if (y > pageH - marginBottom) { doc.addPage(); y = marginTop; }
      doc.text(line, marginX, y);
      y += lineHeight;
    });
    const raw = ($('plainPdfName').value || 'Catatan_RNADocs').trim().replace(/\.pdf$/i, '');
    doc.save(`${raw || 'Catatan_RNADocs'}.pdf`);
    showNotice('PDF sudah dibuat. Cek folder Unduhan di perangkat kamu.');
  });

  /* ====================== Ruang kerja ====================== */
  function startWorkspace(files, append = false) {
    hideNotice();
    revokeUrls();
    const valid = files.filter((f) => isPdfFile(f) || isImgFile(f));
    const skipped = files.length - valid.length;
    if (!valid.length) {
      showNotice('File ini tidak bisa dipakai. Pilih file PDF atau foto (JPG, PNG, WebP, atau HEIC).', 'error');
      return;
    }
    selectedFiles = append ? [...selectedFiles, ...valid] : valid;

    const totalSize = selectedFiles.reduce((a, f) => a + f.size, 0);
    const notes = [];
    if (skipped) notes.push(`${skipped} file dilewati karena bukan PDF atau foto.`);
    if (totalSize > 50 * 1024 * 1024) {
      notes.push(`Total ukuran file ${fmtBytes(totalSize)}, cukup besar. Prosesnya bisa agak lama.`);
    }
    if (notes.length) showNotice(notes.join(' '));

    const allPdf = selectedFiles.every(isPdfFile);
    const allImg = selectedFiles.every(isImgFile);
    const mixed = !allPdf && !allImg;

    uploadStage.style.display = 'none';
    textToolBox.style.display = 'none';
    workspaceStage.style.display = 'block';
    finalResultBox.style.display = 'none';
    window.scrollTo(0, 0);

    $('detectedTypeTag').textContent = mixed ? 'PDF + FOTO' : allPdf ? 'PDF' : 'FOTO';
    $('summaryTitle').textContent = selectedFiles.length === 1 ? selectedFiles[0].name : `${selectedFiles.length} file dipilih`;
    $('summarySub').textContent = `Ukuran total: ${fmtBytes(totalSize)}`;

    let actions;
    if (mixed) {
      actions = [
        { id: 'mixed-merge', title: 'Gabung PDF dan foto jadi 1 PDF', desc: 'Semua file disatukan sesuai urutan yang kamu atur' }
      ];
    } else if (allPdf && selectedFiles.length === 1) {
      actions = [
        { id: 'pdf-compress', title: 'Perkecil ukuran PDF', desc: 'Supaya muat saat diunggah, misalnya di bawah 300 KB atau 500 KB' },
        { id: 'pdf-split', title: 'Ambil atau pisah halaman', desc: 'Ambil halaman tertentu, atau pisah tiap halaman jadi file sendiri' },
        { id: 'pdf-pages', title: 'Putar atau hapus halaman', desc: 'Lihat gambar tiap halaman, putar yang miring, buang yang tidak perlu' },
        { id: 'pdf-sign', title: 'Tambah tanda tangan atau tulisan pengaman', desc: 'Gambar tanda tangan langsung di layar, atau pasang tulisan di atas scan KTP' },
        { id: 'pdf-to-img', title: 'Ubah PDF jadi foto (JPG)', desc: 'Setiap halaman disimpan sebagai foto' }
      ];
    } else if (allPdf) {
      actions = [
        { id: 'mixed-merge', title: 'Gabung jadi 1 PDF', desc: 'Semua PDF disatukan sesuai urutan yang kamu atur' },
        { id: 'pdf-compress', title: 'Perkecil ukuran semua PDF', desc: 'Hasilnya dikumpulkan dalam 1 file ZIP' }
      ];
    } else if (selectedFiles.length === 1) {
      actions = [
        { id: 'img-compress', title: 'Perkecil ukuran foto', desc: 'Atur batas ukuran. Data lokasi (GPS) di foto ikut terhapus' },
        { id: 'mixed-merge', title: 'Ubah foto jadi PDF', desc: 'Pilih ukuran halaman dan jarak tepi' },
        { id: 'img-crop', title: 'Potong jadi pas foto', desc: 'Geser dan perbesar sendiri sampai wajah pas' },
        { id: 'img-convert', title: 'Ubah jenis foto (JPG, PNG, WebP)', desc: 'Cocok untuk foto iPhone (HEIC) yang tidak bisa dibuka di tempat lain' },
        { id: 'img-ocr', title: 'Salin tulisan dari foto', desc: 'Ambil teks dari foto dokumen tanpa mengetik ulang' }
      ];
    } else {
      actions = [
        { id: 'mixed-merge', title: 'Gabung semua foto jadi 1 PDF', desc: 'Atur urutan, ukuran halaman, dan jarak tepi' },
        { id: 'img-compress', title: 'Perkecil ukuran semua foto', desc: 'Hasilnya dikumpulkan dalam 1 file ZIP' },
        { id: 'img-convert', title: 'Ubah jenis semua foto', desc: 'Misalnya dari HEIC atau PNG ke JPG, hasilnya dalam 1 file ZIP' }
      ];
    }

    smartActionGrid.innerHTML = actions.map((a, i) => `
      <button type="button" class="action-btn ${i === 0 ? 'active' : ''}" data-act="${a.id}" aria-pressed="${i === 0}">
        <strong>${a.title}</strong>
        <span>${a.desc}</span>
      </button>`).join('');

    smartActionGrid.querySelectorAll('.action-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        smartActionGrid.querySelectorAll('.action-btn').forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-pressed', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-pressed', 'true');
        hideNotice();
        finalResultBox.style.display = 'none';
        renderToolUI(btn.dataset.act);
      });
    });
    renderToolUI(actions[0].id);
  }

  /* ====================== Potongan tampilan bersama ====================== */
  const sizeChips = (list, activeKb, labelFn) => `
    <div class="preset-row">
      ${list.map((kb) => `<button type="button" class="chip ${kb === activeKb ? 'active' : ''}" data-kb="${kb}">${labelFn(kb)}</button>`).join('')}
    </div>`;
  const sizeInput = (val) => `
    <p class="hint">Atau isi ukuran sendiri:</p>
    <div class="row-inline">
      <input type="number" id="targetVal" value="${val}" min="10" aria-label="Angka ukuran maksimal" />
      <select id="targetUnit" aria-label="Satuan ukuran"><option value="KB" selected>KB</option><option value="MB">MB</option></select>
    </div>`;
  const labelKb = (kb) => (kb >= 1024 ? `${kb / 1024} MB` : `${kb} KB`);
  const runBtn = (text, disabled = false) =>
    `<button type="button" class="btn-primary-lg btn-block" id="runActionBtn" ${disabled ? 'disabled' : ''}>${text}</button>`;
  const nameField = (value, label = 'Nama file hasil') => `
    <label class="field-label" for="outFileName">${label}</label>
    <input type="text" id="outFileName" value="${esc(value)}" />`;

  function bindPresetChips() {
    const chips = activeToolBox.querySelectorAll('.chip');
    chips.forEach((c) => c.onclick = () => {
      chips.forEach((x) => x.classList.remove('active'));
      c.classList.add('active');
      const kb = Number(c.dataset.kb);
      $('targetVal').value = kb >= 1024 ? kb / 1024 : kb;
      $('targetUnit').value = kb >= 1024 ? 'MB' : 'KB';
    });
  }
  const getTargetBytes = (fallbackKb) =>
    toBytes(parseFloat($('targetVal').value) || fallbackKb, $('targetUnit').value) || fallbackKb * 1024;

  /* ====================== Panel alat ====================== */
  const TOOLS = {};

  function renderToolUI(id) {
    revokeUrls();
    activeToolBox.style.display = 'block';
    (TOOLS[id] || (() => { activeToolBox.innerHTML = ''; }))();
  }

  /* ---------- Perkecil PDF ---------- */
  TOOLS['pdf-compress'] = () => {
    const multi = selectedFiles.length > 1;
    const defName = multi ? 'RNADocs_PDF_Kecil' : `${stripExt(selectedFiles[0].name)}_kecil`;
    activeToolBox.innerHTML = `
      <label class="field-label first">Ukuran PDF maksimal</label>
      ${sizeChips([300, 500, 1024, 2048], 500, labelKb)}
      ${sizeInput(500)}
      <label class="field-label" for="pdfModeSel">Cara mengecilkan</label>
      <select id="pdfModeSel">
        <option value="keep">Tulisan tetap bisa disalin (disarankan)</option>
        <option value="max">Paling kecil (halaman jadi gambar)</option>
      </select>
      <p class="hint" id="pdfModeHint"></p>
      ${nameField(defName, multi ? 'Nama file ZIP' : 'Nama file hasil')}
      ${runBtn('Perkecil PDF sekarang')}`;
    const hints = {
      keep: 'Hanya gambar di dalam PDF yang dikecilkan. Tulisan tetap tajam dan bisa disalin. Cocok untuk hasil scan dan dokumen bergambar.',
      max: 'Setiap halaman diubah jadi gambar. Hasilnya paling kecil, tapi tulisan tidak bisa lagi disalin atau dicari, dan bisa terlihat agak buram.'
    };
    const upd = () => { $('pdfModeHint').textContent = hints[$('pdfModeSel').value]; };
    $('pdfModeSel').onchange = upd;
    upd();
    bindPresetChips();
    $('runActionBtn').onclick = runCompressPdf;
  };

  /* ---------- Gabung / foto jadi PDF ---------- */
  const thumbCache = new WeakMap();
  function getThumb(file) {
    if (thumbCache.has(file)) return thumbCache.get(file);
    const p = (async () => {
      try {
        const MAX = 96;
        if (isPdfFile(file)) {
          const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
          const page = await doc.getPage(1);
          const v0 = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: MAX / Math.max(v0.width, v0.height) });
          const c = makeCanvas(vp.width, vp.height);
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          return c.toDataURL('image/jpeg', 0.7);
        }
        if (isHeic(file)) return null;
        const bmp = await createImageBitmap(file);
        const s = MAX / Math.max(bmp.width, bmp.height);
        const c = makeCanvas(bmp.width * Math.min(1, s), bmp.height * Math.min(1, s));
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', 0.7);
      } catch (e) { return null; }
    })();
    thumbCache.set(file, p);
    return p;
  }

  TOOLS['mixed-merge'] = () => {
    activeToolBox.innerHTML = `
      <label class="field-label first">Urutan file di hasil akhir</label>
      <p class="hint">Tahan dan geser untuk mengubah urutan, atau tekan panah. Kamu juga bisa menekan "Tambah file" di atas.</p>
      <div class="order-list" id="orderList"></div>
      <div id="mergeOptions"></div>
      ${nameField('Dokumen_RNADocs')}
      ${runBtn('Buat PDF sekarang')}`;
    $('runActionBtn').onclick = runMerge;
    setupOrderList();
  };

  let orderToken = 0;
  function setupOrderList() {
    const list = $('orderList');
    let dragFrom = null;

    const move = (from, to) => {
      if (from === to || to < 0 || to >= selectedFiles.length) return;
      const [f] = selectedFiles.splice(from, 1);
      selectedFiles.splice(to, 0, f);
      drawOrder();
    };

    function drawOrder() {
      const token = ++orderToken;
      list.innerHTML = selectedFiles.map((f, i) => `
        <div class="order-item" draggable="true" data-i="${i}">
          <span class="order-grip" aria-hidden="true">⋮⋮</span>
          <span class="order-thumb" data-thumb="${i}" aria-hidden="true">${isPdfFile(f) ? '📄' : '🖼️'}</span>
          <span class="order-name"><span class="badge-mini">${isPdfFile(f) ? 'PDF' : 'FOTO'}</span>${i + 1}. ${esc(f.name)}</span>
          <span class="order-btns">
            <button type="button" class="mini-btn" data-do="up" data-i="${i}" aria-label="Naikkan">↑</button>
            <button type="button" class="mini-btn" data-do="down" data-i="${i}" aria-label="Turunkan">↓</button>
            <button type="button" class="mini-btn" data-do="del" data-i="${i}" aria-label="Buang file ini">✕</button>
          </span>
        </div>`).join('');
      selectedFiles.forEach((f, i) => {
        getThumb(f).then((url) => {
          if (!url || token !== orderToken) return;
          const slot = list.querySelector(`[data-thumb="${i}"]`);
          if (slot) slot.innerHTML = `<img src="${url}" alt="" />`;
        });
      });
      renderMergeOptions();
    }

    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-do]');
      if (!b) return;
      const i = Number(b.dataset.i);
      if (b.dataset.do === 'up') move(i, i - 1);
      else if (b.dataset.do === 'down') move(i, i + 1);
      else {
        selectedFiles.splice(i, 1);
        if (!selectedFiles.length) { $('changeFileBtn').click(); return; }
        startWorkspace(selectedFiles, false);
      }
    });
    list.addEventListener('dragstart', (e) => {
      const it = e.target.closest('.order-item');
      if (!it) return;
      dragFrom = Number(it.dataset.i);
      it.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(dragFrom)); } catch (err) { /* abaikan */ }
    });
    list.addEventListener('dragover', (e) => {
      const it = e.target.closest('.order-item');
      if (!it || dragFrom === null) return;
      e.preventDefault();
      list.querySelectorAll('.over').forEach((x) => x.classList.remove('over'));
      it.classList.add('over');
    });
    list.addEventListener('dragend', () => {
      dragFrom = null;
      list.querySelectorAll('.dragging,.over').forEach((x) => x.classList.remove('dragging', 'over'));
    });
    list.addEventListener('drop', (e) => {
      const it = e.target.closest('.order-item');
      if (!it || dragFrom === null) return;
      e.preventDefault();
      const to = Number(it.dataset.i);
      const from = dragFrom;
      dragFrom = null;
      move(from, to);
    });
    drawOrder();
  }

  function renderMergeOptions() {
    const box = $('mergeOptions');
    if (!box) return;
    if (!selectedFiles.some(isImgFile)) { box.innerHTML = ''; return; }
    const keepPage = $('mergePageSel') ? $('mergePageSel').value : 'a4';
    const keepMargin = $('mergeMarginSel') ? $('mergeMarginSel').value : 'small';
    box.innerHTML = `
      <div class="row-inline">
        <div>
          <label class="field-label" for="mergePageSel">Ukuran halaman untuk foto</label>
          <select id="mergePageSel">
            <option value="a4">Kertas A4 (cocok untuk dicetak)</option>
            <option value="photo">Sesuai ukuran foto (tanpa ruang kosong)</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="mergeMarginSel">Jarak dari tepi</label>
          <select id="mergeMarginSel">
            <option value="none">Tanpa jarak</option>
            <option value="small">Kecil</option>
            <option value="normal">Sedang</option>
          </select>
        </div>
      </div>`;
    $('mergePageSel').value = keepPage;
    $('mergeMarginSel').value = keepMargin;
  }

  /* ---------- PDF jadi foto ---------- */
  TOOLS['pdf-to-img'] = () => {
    activeToolBox.innerHTML = `
      <p class="hint" style="margin-top:0">Setiap halaman PDF akan disimpan sebagai foto JPG yang jernih.</p>
      ${runBtn('Ubah ke foto JPG')}
      <div class="page-grid" id="previewPages"></div>`;
    $('runActionBtn').onclick = runPdfToImg;
  };

  /* ---------- Putar atau hapus halaman ---------- */
  TOOLS['pdf-pages'] = () => {
    activeToolBox.innerHTML = `
      <p class="hint" style="margin-top:0">Tekan "Putar" atau "Hapus" pada halaman yang ingin diubah.</p>
      <div class="page-grid" id="visualPageEditor">Sedang menyiapkan gambar halaman...</div>
      ${nameField(`${stripExt(selectedFiles[0].name)}_edit`)}
      ${runBtn('Simpan PDF baru', true)}`;
    initVisualPageEditor();
  };

  /* ---------- Ambil atau pisah halaman ---------- */
  let splitTotal = 0;
  TOOLS['pdf-split'] = () => {
    splitTotal = 0;
    activeToolBox.innerHTML = `
      <p class="hint" id="splitInfo" style="margin-top:0">Sedang membaca jumlah halaman...</p>
      <label class="field-label" for="splitModeSel">Mau diapakan?</label>
      <select id="splitModeSel">
        <option value="range">Ambil halaman tertentu jadi 1 PDF baru</option>
        <option value="each">Pisah tiap halaman jadi file sendiri (ZIP)</option>
      </select>
      <div id="splitRangeBox">
        <label class="field-label" for="splitRange">Halaman yang diambil</label>
        <input type="text" id="splitRange" placeholder="Contoh: 1-3, 5, 8-" />
        <p class="hint">Pisahkan dengan koma. "8-" artinya dari halaman 8 sampai terakhir.</p>
      </div>
      ${nameField(`${stripExt(selectedFiles[0].name)}_potongan`)}
      ${runBtn('Proses sekarang', true)}`;
    $('splitModeSel').onchange = () => {
      $('splitRangeBox').style.display = $('splitModeSel').value === 'range' ? 'block' : 'none';
    };
    $('runActionBtn').onclick = runSplit;
    (async () => {
      try {
        const doc = await PDFLib.PDFDocument.load(await selectedFiles[0].arrayBuffer());
        splitTotal = doc.getPageCount();
        if (!$('splitInfo')) return;
        $('splitInfo').textContent = `PDF ini punya ${splitTotal} halaman.`;
        $('runActionBtn').disabled = false;
      } catch (err) {
        if ($('splitInfo')) $('splitInfo').textContent = '';
        showNotice(explainError(err), 'error');
      }
    })();
  };

  /* ---------- Tanda tangan dan tulisan pengaman ---------- */
  let sigInk = false;
  TOOLS['pdf-sign'] = () => {
    sigInk = false;
    activeToolBox.innerHTML = `
      <label class="field-label first" for="wmTextInp">Tulisan pengaman (boleh dikosongkan)</label>
      <input type="text" id="wmTextInp" placeholder="Contoh: Khusus untuk lamaran kerja 2026" />
      <p class="hint">Muncul miring di setiap halaman supaya dokumen tidak mudah dipakai untuk keperluan lain.</p>

      <label class="field-label">Tanda tangan (boleh dikosongkan)</label>
      <p class="hint" style="margin-top:0">Gambar dengan jari atau mouse di kotak ini:</p>
      <div class="sig-pad-wrap"><canvas id="sigPad" width="640" height="240" aria-label="Kotak untuk menggambar tanda tangan"></canvas></div>
      <button type="button" class="btn-outline" id="sigClearBtn" style="margin-top:8px">Hapus gambar</button>
      <label class="field-label" for="sigFileInp">Atau pilih gambar tanda tangan dari perangkat</label>
      <input type="file" id="sigFileInp" accept="image/*,.heic,.heif" />
      <label class="check"><input type="checkbox" id="sigRemoveBg" checked /> Buang latar putih (untuk foto tanda tangan di atas kertas)</label>

      <div class="row-inline" style="margin-top:6px">
        <div>
          <label class="field-label" for="sigPageSel">Pasang di halaman</label>
          <select id="sigPageSel">
            <option value="last">Terakhir</option>
            <option value="first">Pertama</option>
            <option value="all">Semua halaman</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="sigPosSel">Letak</label>
          <select id="sigPosSel">
            <option value="right">Kanan bawah</option>
            <option value="center">Tengah bawah</option>
            <option value="left">Kiri bawah</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="sigSizeSel">Ukuran</label>
          <select id="sigSizeSel">
            <option value="110">Kecil</option>
            <option value="150" selected>Sedang</option>
            <option value="200">Besar</option>
          </select>
        </div>
      </div>
      ${nameField(`${stripExt(selectedFiles[0].name)}_resmi`)}
      ${runBtn('Tambahkan ke dokumen')}`;
    setupSigPad();
    $('runActionBtn').onclick = runSignWatermark;
  };

  function setupSigPad() {
    const c = $('sigPad');
    const ctx = c.getContext('2d');
    ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111'; ctx.fillStyle = '#111';
    let drawing = false, last = null;
    const pos = (e) => {
      const r = c.getBoundingClientRect();
      return { x: (e.clientX - r.left) * c.width / r.width, y: (e.clientY - r.top) * c.height / r.height };
    };
    c.addEventListener('pointerdown', (e) => {
      drawing = true; sigInk = true; last = pos(e);
      c.setPointerCapture(e.pointerId);
      ctx.beginPath(); ctx.arc(last.x, last.y, 2.5, 0, Math.PI * 2); ctx.fill();
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pos(e);
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      last = p;
    });
    const stop = () => { drawing = false; };
    c.addEventListener('pointerup', stop);
    c.addEventListener('pointercancel', stop);
    $('sigClearBtn').onclick = () => { ctx.clearRect(0, 0, c.width, c.height); sigInk = false; };
  }

  /* ---------- Perkecil foto ---------- */
  TOOLS['img-compress'] = () => {
    const multi = selectedFiles.length > 1;
    const defName = multi ? 'RNADocs_Foto_Kecil' : `${stripExt(selectedFiles[0].name)}_kecil`;
    activeToolBox.innerHTML = `
      <label class="field-label first">Ukuran foto maksimal</label>
      ${sizeChips([200, 300, 500, 1024], 300, labelKb)}
      ${sizeInput(300)}
      ${nameField(defName, multi ? 'Nama file ZIP' : 'Nama file hasil')}
      ${runBtn('Perkecil foto sekarang')}`;
    bindPresetChips();
    $('runActionBtn').onclick = runCompressImg;
  };

  /* ---------- Potong pas foto ---------- */
  const CROP_SIZES = { '3x4': [354, 472], '4x6': [472, 709], '1x1': [600, 600] };
  let crop = null;
  TOOLS['img-crop'] = () => {
    crop = { bmp: null, cx: 0.5, cy: 0.5, zoom: 1, rect: null };
    activeToolBox.innerHTML = `
      <label class="field-label first" for="cropRatioSel">Ukuran pas foto</label>
      <select id="cropRatioSel">
        <option value="3x4">3 × 4 cm (354 × 472 px)</option>
        <option value="4x6">4 × 6 cm (472 × 709 px)</option>
        <option value="1x1">Persegi 1 : 1 untuk foto profil (600 × 600 px)</option>
      </select>
      <p class="hint">Geser foto dengan jari atau mouse sampai wajah pas di kotak. Pakai penggeser untuk memperbesar.</p>
      <div class="crop-stage"><canvas id="cropCanvas" aria-label="Pratinjau pas foto"></canvas></div>
      <label class="field-label" for="cropZoom">Perbesar</label>
      <input type="range" id="cropZoom" min="1" max="3" step="0.02" value="1" />
      ${nameField('PasFoto_RNADocs')}
      ${runBtn('Simpan pas foto', true)}`;
    const cv = $('cropCanvas');
    const sizeNow = () => CROP_SIZES[$('cropRatioSel').value];
    const draw = () => {
      const [W, H] = sizeNow();
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      if (!crop.bmp) return;
      crop.rect = coverCrop(crop.bmp.width, crop.bmp.height, W, H, crop.zoom, crop.cx, crop.cy);
      const r = crop.rect;
      ctx.drawImage(crop.bmp, r.sx, r.sy, r.sw, r.sh, 0, 0, W, H);
    };
    draw();
    $('cropRatioSel').onchange = draw;
    $('cropZoom').oninput = () => { crop.zoom = Number($('cropZoom').value); draw(); };

    let drag = null;
    cv.addEventListener('pointerdown', (e) => {
      if (!crop.bmp) return;
      drag = { x: e.clientX, y: e.clientY, cx: crop.cx, cy: crop.cy };
      cv.setPointerCapture(e.pointerId);
      cv.style.cursor = 'grabbing';
      e.preventDefault();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!drag || !crop.rect) return;
      const box = cv.getBoundingClientRect();
      const srcPerCssX = crop.rect.sw / box.width;
      const srcPerCssY = crop.rect.sh / box.height;
      crop.cx = drag.cx - ((e.clientX - drag.x) * srcPerCssX) / crop.bmp.width;
      crop.cy = drag.cy - ((e.clientY - drag.y) * srcPerCssY) / crop.bmp.height;
      crop.cx = Math.min(1, Math.max(0, crop.cx));
      crop.cy = Math.min(1, Math.max(0, crop.cy));
      draw();
    });
    const end = () => { drag = null; cv.style.cursor = 'grab'; };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);

    const mine = crop;
    decodeBitmap(selectedFiles[0]).then((bmp) => {
      if (crop !== mine) return;
      crop.bmp = bmp;
      draw();
      $('runActionBtn').disabled = false;
    }).catch((err) => { showNotice(explainError(err), 'error'); });
    $('runActionBtn').onclick = runCrop;
  };

  /* ---------- Ubah jenis foto ---------- */
  TOOLS['img-convert'] = () => {
    activeToolBox.innerHTML = `
      <label class="field-label first" for="convFmtSel">Ubah menjadi</label>
      <select id="convFmtSel">
        <option value="image/jpeg">JPG: paling umum dan ringan</option>
        <option value="image/png">PNG: gambar lebih tajam, ukuran lebih besar</option>
        <option value="image/webp">WebP: hemat ruang, untuk dipakai di situs web</option>
      </select>
      ${runBtn('Ubah jenis foto')}`;
    $('runActionBtn').onclick = runConvert;
  };

  /* ---------- Salin tulisan dari foto ---------- */
  TOOLS['img-ocr'] = () => {
    activeToolBox.innerHTML = `
      <label class="field-label first" for="ocrLangSel">Bahasa tulisan di foto</label>
      <select id="ocrLangSel">
        <option value="ind">Bahasa Indonesia</option>
        <option value="eng">Bahasa Inggris</option>
      </select>
      <p class="hint">Hasil paling bagus kalau foto terang, lurus, dan tulisannya jelas. Saat pertama kali dipakai, fitur ini butuh internet untuk mengunduh data bahasa.</p>
      ${runBtn('Baca tulisan di foto')}
      <textarea id="ocrTextOut" rows="8" aria-label="Hasil tulisan dari foto" style="margin-top:14px;display:none;"></textarea>
      <div class="result-actions" id="ocrActions" style="margin-top:10px;display:none;">
        <button type="button" class="btn-outline" id="copyOcrBtn">Salin semua tulisan</button>
        <a class="btn-outline" id="saveOcrBtn" style="text-decoration:none;display:inline-flex;align-items:center;" download="tulisan.txt">Simpan sebagai file .txt</a>
      </div>`;
    $('runActionBtn').onclick = runOcr;
  };

  /* ====================== Proses: PDF ====================== */
  const N = (s) => PDFLib.PDFName.of(s);
  const numOf = (x) => (x && typeof x.asNumber === 'function' ? x.asNumber() : null);

  function readImageInfo(obj) {
    const { PDFRawStream, PDFArray, PDFName } = PDFLib;
    if (!(obj instanceof PDFRawStream)) return null;
    const d = obj.dict;
    const st = d.lookup(N('Subtype'));
    if (!st || st.toString() !== '/Image') return null;
    const im = d.lookup(N('ImageMask'));
    if (im && im.toString() === 'true') return null;
    if (d.has(N('Mask')) || d.has(N('Decode'))) return null;
    const width = numOf(d.lookup(N('Width')));
    const height = numOf(d.lookup(N('Height')));
    const bpc = numOf(d.lookup(N('BitsPerComponent'))) || 8;
    if (!width || !height || width * height < 40000 || obj.contents.length < 8000) return null;

    let filter = d.lookup(N('Filter'));
    if (filter instanceof PDFArray) {
      if (filter.size() !== 1) return null;
      filter = filter.lookup(0);
    }
    const fname = filter ? filter.toString() : '';

    let cs = d.lookup(N('ColorSpace'));
    let csName = '';
    if (cs instanceof PDFName) {
      csName = cs.toString();
    } else if (cs instanceof PDFArray && cs.size() >= 2) {
      const first = cs.lookup(0).toString();
      if (first === '/ICCBased') {
        const prof = cs.lookup(1);
        const n = prof && prof.dict ? numOf(prof.dict.lookup(N('N'))) : null;
        csName = n === 3 ? '/DeviceRGB' : n === 1 ? '/DeviceGray' : '';
      }
    }
    if (csName !== '/DeviceRGB' && csName !== '/DeviceGray') return null;

    let kind = null;
    if (fname === '/DCTDecode') kind = 'jpeg';
    else if (fname === '/FlateDecode' && bpc === 8 && typeof PDFLib.decodePDFRawStream === 'function') kind = 'flate';
    if (!kind) return null;
    return { kind, width, height, ncomp: csName === '/DeviceRGB' ? 3 : 1 };
  }

  async function reencodeImage(obj, info, level) {
    const scale = Math.min(1, level.side / Math.max(info.width, info.height));
    const w = Math.max(1, Math.round(info.width * scale));
    const h = Math.max(1, Math.round(info.height * scale));
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);

    if (info.kind === 'jpeg') {
      const blob = new Blob([obj.contents], { type: 'image/jpeg' });
      let bmp;
      try { bmp = await createImageBitmap(blob, { imageOrientation: 'none' }); }
      catch (e) { bmp = await createImageBitmap(blob); }
      ctx.drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();
    } else {
      const raw = PDFLib.decodePDFRawStream(obj).decode();
      const count = info.width * info.height;
      if (raw.length < count * info.ncomp) return null;
      const id = new ImageData(info.width, info.height);
      const px = id.data;
      for (let i = 0, j = 0, k = 0; i < count; i++) {
        if (info.ncomp === 3) { px[j++] = raw[k++]; px[j++] = raw[k++]; px[j++] = raw[k++]; }
        else { const v = raw[k++]; px[j++] = v; px[j++] = v; px[j++] = v; }
        px[j++] = 255;
      }
      if (scale === 1) {
        ctx.putImageData(id, 0, 0);
      } else {
        const tmp = makeCanvas(info.width, info.height);
        tmp.getContext('2d').putImageData(id, 0, 0);
        ctx.drawImage(tmp, 0, 0, w, h);
      }
    }
    const blob = await canvasToBlob(c, 'image/jpeg', level.q);
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
  }

  async function recompressImages(doc, level, onImage) {
    const { PDFRawStream } = PDFLib;
    const ctx = doc.context;
    const entries = ctx.enumerateIndirectObjects();
    let total = 0, replaced = 0;
    for (const [ref, obj] of entries) {
      const info = readImageInfo(obj);
      if (!info) continue;
      total++;
      await onImage(total);
      const res = await reencodeImage(obj, info, level);
      if (!res || res.bytes.length >= obj.contents.length * 0.95) continue;
      const dict = ctx.obj({
        Type: 'XObject', Subtype: 'Image', Width: res.w, Height: res.h,
        ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode'
      });
      const sm = obj.dict.get(N('SMask'));
      if (sm) dict.set(N('SMask'), sm);
      ctx.assign(ref, PDFRawStream.of(dict, res.bytes));
      replaced++;
    }
    return { total, replaced };
  }

  const KEEP_LEVELS = [
    { side: 2200, q: 0.82 }, { side: 1800, q: 0.70 }, { side: 1500, q: 0.58 },
    { side: 1200, q: 0.46 }, { side: 900, q: 0.36 }, { side: 700, q: 0.28 }
  ];

  async function compressPdfKeepText(file, targetBytes, report) {
    const original = await file.arrayBuffer();
    const origBlob = new Blob([original], { type: 'application/pdf' });
    if (original.byteLength <= targetBytes) {
      return { blob: origBlob, before: original.byteLength, state: 'already' };
    }
    let best = null, total = 0, replaced = 0;
    for (let li = 0; li < KEEP_LEVELS.length; li++) {
      await report(li / KEEP_LEVELS.length, `Mengecilkan gambar di dalam PDF (tahap ${li + 1} dari ${KEEP_LEVELS.length})...`);
      const doc = await PDFLib.PDFDocument.load(new Uint8Array(original), { updateMetadata: false });
      const r = await recompressImages(doc, KEEP_LEVELS[li], () => report(li / KEEP_LEVELS.length));
      total = r.total; replaced = r.replaced;
      if (!total) break;
      const bytes = await doc.save({ useObjectStreams: true });
      best = new Blob([bytes], { type: 'application/pdf' });
      if (best.size <= targetBytes) break;
    }
    if (!total) return { blob: origBlob, before: original.byteLength, state: 'noimages' };
    if (!best || best.size >= original.byteLength) {
      return { blob: origBlob, before: original.byteLength, state: 'nogain' };
    }
    return { blob: best, before: original.byteLength, state: 'done', replaced };
  }

  const RASTER_STEPS = [
    { s: 1.6, q: 0.75 }, { s: 1.3, q: 0.60 }, { s: 1.05, q: 0.45 }, { s: 0.8, q: 0.32 }
  ];

  async function compressPdfRaster(file, targetBytes, report) {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
    let best = null;
    for (let si = 0; si < RASTER_STEPS.length; si++) {
      const st = RASTER_STEPS[si];
      const out = await PDFLib.PDFDocument.create();
      for (let i = 1; i <= pdf.numPages; i++) {
        await report((si + (i - 1) / pdf.numPages) / RASTER_STEPS.length,
          `Memproses halaman ${i} dari ${pdf.numPages} (tahap ${si + 1} dari ${RASTER_STEPS.length})...`);
        const page = await pdf.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: st.s });
        const c = makeCanvas(vp.width, vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const jpg = new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', st.q)).arrayBuffer());
        const emb = await out.embedJpg(jpg);
        const p = out.addPage([base.width, base.height]);
        p.drawImage(emb, { x: 0, y: 0, width: base.width, height: base.height });
        c.width = 1; c.height = 1;
        if (page.cleanup) page.cleanup();
      }
      best = new Blob([await out.save({ useObjectStreams: true })], { type: 'application/pdf' });
      if (best.size <= targetBytes) break;
    }
    if (best.size >= buf.byteLength) {
      return { blob: new Blob([buf], { type: 'application/pdf' }), before: buf.byteLength, state: 'nogain' };
    }
    return { blob: best, before: buf.byteLength, state: 'done' };
  }

  function compressMessage(r, target, mode) {
    const after = r.blob.size;
    if (r.state === 'already') {
      return `<strong>Tidak perlu diperkecil.</strong> PDF ini sudah ${fmtBytes(after)}, di bawah batas ${fmtBytes(target)}.`;
    }
    if (r.state === 'noimages') {
      return `<strong>PDF ini hampir tidak berisi gambar,</strong> jadi tidak ada yang bisa dikecilkan tanpa merusak tulisan (tetap ${fmtBytes(after)}). Untuk hasil lebih kecil, pilih cara "Paling kecil", tapi tulisannya jadi tidak bisa disalin.`;
    }
    if (r.state === 'nogain') {
      return `<strong>Ukuran tidak bisa dikecilkan lagi</strong> (tetap ${fmtBytes(after)}). File aslinya saya pertahankan.${mode === 'keep' ? ' Kamu bisa coba cara "Paling kecil".' : ''}`;
    }
    if (after <= target) {
      return `<strong>Selesai.</strong> Dari ${fmtBytes(r.before)} jadi <strong>${fmtBytes(after)}</strong>.${mode === 'max' ? ' Tulisan di PDF ini sekarang berupa gambar.' : ' Tulisan tetap bisa disalin.'}`;
    }
    return `<strong>Sudah sekecil yang bisa dicapai:</strong> ${fmtBytes(after)} (dari ${fmtBytes(r.before)}). Belum sampai ${fmtBytes(target)}.${mode === 'keep' ? ' Coba cara "Paling kecil" untuk hasil lebih kecil.' : ''}`;
  }

  async function runCompressPdf() {
    const btn = $('runActionBtn');
    const mode = $('pdfModeSel').value;
    const target = getTargetBytes(500);
    await runSafely(btn, 'Perkecil PDF sekarang', async () => {
      const files = selectedFiles.slice();
      const results = [];
      for (let i = 0; i < files.length; i++) {
        const base = i / files.length, span = 1 / files.length;
        const prefix = files.length > 1 ? `File ${i + 1} dari ${files.length}: ` : '';
        const report = (f, t) => tick(base + (f || 0) * span, t ? prefix + t : undefined);
        results.push(mode === 'max'
          ? await compressPdfRaster(files[i], target, report)
          : await compressPdfKeepText(files[i], target, report));
      }
      if (files.length === 1) {
        const name = cleanName('outFileName', 'PDF_kecil', 'pdf');
        showDownloadResult({ message: compressMessage(results[0], target, mode), blob: results[0].blob, name });
      } else {
        const zip = new JSZip();
        results.forEach((r, i) => zip.file(`${stripExt(files[i].name)}_kecil.pdf`, r.blob));
        const zb = await zip.generateAsync({ type: 'blob' });
        const before = results.reduce((a, r) => a + r.before, 0);
        const after = results.reduce((a, r) => a + r.blob.size, 0);
        showDownloadResult({
          message: `<strong>Selesai.</strong> ${files.length} PDF diproses: total dari ${fmtBytes(before)} jadi ${fmtBytes(after)}.`,
          blob: zb, name: cleanName('outFileName', 'RNADocs_PDF', 'zip'), chain: false
        });
      }
    });
  }

  async function runMerge() {
    const btn = $('runActionBtn');
    const pageMode = $('mergePageSel') ? $('mergePageSel').value : 'a4';
    const marginPt = { none: 0, small: 14, normal: 28 }[$('mergeMarginSel') ? $('mergeMarginSel').value : 'small'];
    await runSafely(btn, 'Buat PDF sekarang', async () => {
      const { PDFDocument } = PDFLib;
      const files = selectedFiles.slice();
      const merged = await PDFDocument.create();
      for (let i = 0; i < files.length; i++) {
        await tick(i / files.length, `Menggabungkan file ${i + 1} dari ${files.length}...`);
        const f = files[i];
        if (isPdfFile(f)) {
          const src = await PDFDocument.load(await f.arrayBuffer());
          (await merged.copyPages(src, src.getPageIndices())).forEach((p) => merged.addPage(p));
        } else {
          const bmp = await decodeBitmap(f);
          const s = fitScale(bmp.width, bmp.height, 2600);
          const c = makeCanvas(bmp.width * s, bmp.height * s);
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(bmp, 0, 0, c.width, c.height);
          const jpg = new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', 0.92)).arrayBuffer());
          const emb = await merged.embedJpg(jpg);
          const L = pageLayout({ imgW: bmp.width, imgH: bmp.height, pageMode, marginPt });
          merged.addPage([L.pageW, L.pageH]).drawImage(emb, { x: L.x, y: L.y, width: L.drawW, height: L.drawH });
          if (bmp.close) bmp.close();
        }
      }
      await tick(0.97, 'Menyimpan PDF...');
      const blob = new Blob([await merged.save({ useObjectStreams: true })], { type: 'application/pdf' });
      showDownloadResult({
        message: `<strong>Selesai.</strong> PDF berisi ${merged.getPageCount()} halaman, ukuran ${fmtBytes(blob.size)}.`,
        blob, name: cleanName('outFileName', 'Dokumen_RNADocs', 'pdf')
      });
    });
  }

  async function runPdfToImg() {
    const btn = $('runActionBtn');
    const grid = $('previewPages');
    await runSafely(btn, 'Ubah ke foto JPG', async () => {
      grid.innerHTML = '';
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await selectedFiles[0].arrayBuffer()) }).promise;
      const zip = new JSZip();
      const width = String(pdf.numPages).length;
      for (let i = 1; i <= pdf.numPages; i++) {
        await tick((i - 1) / pdf.numPages, `Mengubah halaman ${i} dari ${pdf.numPages}...`);
        const page = await pdf.getPage(i);
        const vp = page.getViewport({ scale: 1.7 });
        const c = makeCanvas(vp.width, vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const blob = await canvasToBlob(c, 'image/jpeg', 0.92);
        zip.file(`Halaman-${padNum(i, width)}.jpg`, blob);
        const url = trackUrl(blob);
        grid.insertAdjacentHTML('beforeend',
          `<div class="page-card"><img src="${url}" alt="Halaman ${i}" /><a class="mini-btn" style="display:inline-block;text-decoration:none;" href="${url}" download="Halaman-${padNum(i, width)}.jpg">Unduh halaman ${i}</a></div>`);
        c.width = 1; c.height = 1;
      }
      await tick(0.97, 'Menyusun file ZIP...');
      const zb = await zip.generateAsync({ type: 'blob' });
      showDownloadResult({
        message: `<strong>Selesai.</strong> ${pdf.numPages} halaman sudah jadi foto.`,
        blob: zb, name: `${stripExt(selectedFiles[0].name)}_foto.zip`, chain: false
      });
    });
  }

  async function initVisualPageEditor() {
    const container = $('visualPageEditor');
    const saveBtn = $('runActionBtn');
    const file = selectedFiles[0];
    let rawBytes, states = [];
    try {
      rawBytes = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(rawBytes.slice(0)) }).promise;
      for (let i = 1; i <= pdf.numPages; i++) {
        if (!container.isConnected) return;
        container.textContent = `Menyiapkan halaman ${i} dari ${pdf.numPages}...`;
        const page = await pdf.getPage(i);
        const vp = page.getViewport({ scale: 0.45 });
        const c = makeCanvas(vp.width, vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        states.push({ index: i - 1, rot: 0, kept: true, thumb: c.toDataURL('image/jpeg', 0.75) });
      }
    } catch (err) {
      console.error(err);
      container.textContent = '';
      showNotice(explainError(err), 'error');
      return;
    }
    if (!container.isConnected) return;

    const draw = () => {
      container.innerHTML = states.map((st, i) => `
        <div class="page-card ${st.kept ? '' : 'excluded'}">
          <img src="${st.thumb}" alt="Halaman ${i + 1}" style="transform:rotate(${st.rot}deg);" />
          <div>Halaman ${i + 1}${st.kept ? '' : ' (akan dihapus)'}</div>
          <div class="card-controls">
            <button type="button" class="mini-btn" data-do="rot" data-i="${i}">Putar</button>
            <button type="button" class="mini-btn" data-do="del" data-i="${i}">${st.kept ? 'Hapus' : 'Batalkan'}</button>
          </div>
        </div>`).join('');
    };
    container.onclick = (e) => {
      const b = e.target.closest('[data-do]');
      if (!b) return;
      const st = states[Number(b.dataset.i)];
      if (b.dataset.do === 'rot') st.rot = (st.rot + 90) % 360; else st.kept = !st.kept;
      draw();
    };
    draw();
    saveBtn.disabled = false;

    saveBtn.onclick = async () => {
      const kept = states.filter((s) => s.kept);
      if (!kept.length) { showNotice('Sisakan minimal 1 halaman supaya PDF bisa disimpan.', 'error'); return; }
      await runSafely(saveBtn, 'Simpan PDF baru', async () => {
        await tick(0.3, 'Menyimpan PDF baru...');
        const src = await PDFLib.PDFDocument.load(rawBytes);
        const out = await PDFLib.PDFDocument.create();
        for (const item of kept) {
          const [p] = await out.copyPages(src, [item.index]);
          if (item.rot) p.setRotation(PDFLib.degrees((p.getRotation().angle + item.rot) % 360));
          out.addPage(p);
        }
        const blob = new Blob([await out.save()], { type: 'application/pdf' });
        showDownloadResult({
          message: `<strong>Selesai.</strong> PDF baru berisi ${kept.length} halaman.`,
          blob, name: cleanName('outFileName', 'Hasil_RNADocs', 'pdf')
        });
      });
    };
  }

  async function runSplit() {
    const btn = $('runActionBtn');
    const mode = $('splitModeSel').value;
    let wanted = null;
    if (mode === 'range') {
      const r = parsePageRanges($('splitRange').value, splitTotal);
      if (r.error) { showNotice(r.error, 'error'); return; }
      wanted = r.pages;
    }
    await runSafely(btn, 'Proses sekarang', async () => {
      const src = await PDFLib.PDFDocument.load(await selectedFiles[0].arrayBuffer());
      if (mode === 'range') {
        await tick(0.3, 'Mengambil halaman...');
        const out = await PDFLib.PDFDocument.create();
        (await out.copyPages(src, wanted)).forEach((p) => out.addPage(p));
        const blob = new Blob([await out.save()], { type: 'application/pdf' });
        showDownloadResult({
          message: `<strong>Selesai.</strong> PDF baru berisi ${wanted.length} halaman.`,
          blob, name: cleanName('outFileName', 'Potongan_RNADocs', 'pdf')
        });
      } else {
        const zip = new JSZip();
        const total = src.getPageCount();
        const width = String(total).length;
        const base = stripExt(selectedFiles[0].name);
        for (let i = 0; i < total; i++) {
          await tick(i / total, `Memisah halaman ${i + 1} dari ${total}...`);
          const out = await PDFLib.PDFDocument.create();
          const [p] = await out.copyPages(src, [i]);
          out.addPage(p);
          zip.file(`${base}_hal-${padNum(i + 1, width)}.pdf`, await out.save());
        }
        const zb = await zip.generateAsync({ type: 'blob' });
        showDownloadResult({
          message: `<strong>Selesai.</strong> ${total} halaman dipisah jadi ${total} file.`,
          blob: zb, name: cleanName('outFileName', 'Halaman_Terpisah', 'zip'), chain: false
        });
      }
    });
  }

  async function makeWatermarkPng(text) {
    const font = '700 56px "Segoe UI", Arial, sans-serif';
    const probe = makeCanvas(10, 10).getContext('2d');
    probe.font = font;
    const tw = Math.ceil(probe.measureText(text).width);
    const c = makeCanvas(tw + 40, 96);
    const ctx = c.getContext('2d');
    ctx.font = font;
    ctx.fillStyle = '#6B7280';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 20, c.height / 2);
    return { bytes: new Uint8Array(await (await canvasToBlob(c, 'image/png')).arrayBuffer()), w: c.width, h: c.height };
  }

  async function getSignaturePng() {
    if (sigInk) {
      const pad = $('sigPad');
      const data = pad.getContext('2d').getImageData(0, 0, pad.width, pad.height);
      const box = bboxOfAlpha(data.data, pad.width, pad.height);
      if (box) {
        const pad2 = 6;
        const c = makeCanvas(box.w + pad2 * 2, box.h + pad2 * 2);
        c.getContext('2d').drawImage(pad, box.x, box.y, box.w, box.h, pad2, pad2, box.w, box.h);
        return { bytes: new Uint8Array(await (await canvasToBlob(c, 'image/png')).arrayBuffer()), type: 'png' };
      }
    }
    const f = $('sigFileInp').files[0];
    if (f) {
      let bmp;
      try { bmp = await decodeBitmap(f); }
      catch (e) {
        throw new UserError('Gambar tanda tangan tidak bisa dibaca. Coba gambar lain (PNG, JPG, atau WebP), atau gambar langsung di kotak.');
      }
      const s = fitScale(bmp.width, bmp.height, 1000);
      const c = makeCanvas(bmp.width * s, bmp.height * s);
      const cctx = c.getContext('2d');
      cctx.drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      let src = c;
      if ($('sigRemoveBg').checked) {
        const id = cctx.getImageData(0, 0, c.width, c.height);
        whiteToAlpha(id.data);
        cctx.putImageData(id, 0, 0);
        const box = bboxOfAlpha(id.data, c.width, c.height);
        if (box) {
          const p = 6;
          src = makeCanvas(box.w + p * 2, box.h + p * 2);
          src.getContext('2d').drawImage(c, box.x, box.y, box.w, box.h, p, p, box.w, box.h);
        }
      }
      return { bytes: new Uint8Array(await (await canvasToBlob(src, 'image/png')).arrayBuffer()), type: 'png' };
    }
    return null;
  }

  async function runSignWatermark() {
    const btn = $('runActionBtn');
    const wmText = $('wmTextInp').value.trim();
    const hasSig = sigInk || $('sigFileInp').files.length > 0;
    if (!wmText && !hasSig) {
      showNotice('Isi tulisan pengaman atau buat tanda tangan dulu, minimal salah satu.', 'error');
      return;
    }
    const where = $('sigPageSel').value;
    const pos = $('sigPosSel').value;
    const sigW = Number($('sigSizeSel').value);
    await runSafely(btn, 'Tambahkan ke dokumen', async () => {
      const { PDFDocument, degrees } = PDFLib;
      await tick(0.1, 'Membuka dokumen...');
      let doc;
      try { doc = await PDFDocument.load(await selectedFiles[0].arrayBuffer()); }
      catch (e) { throw new UserError(explainError(e)); }
      const pages = doc.getPages();

      if (wmText) {
        await tick(0.3, 'Memasang tulisan pengaman...');
        const wm = await makeWatermarkPng(wmText);
        const img = await doc.embedPng(wm.bytes);
        for (const p of pages) {
          const { width, height } = p.getSize();
          const w = Math.min(width * 0.8, wm.w * 0.5 * Math.max(1, width / 595));
          const h = w * (wm.h / wm.w);
          const o = rotatedOrigin(width / 2, height / 2, w, h, 35);
          p.drawImage(img, { x: o.x, y: o.y, width: w, height: h, rotate: degrees(35), opacity: 0.3 });
        }
      }
      if (hasSig) {
        await tick(0.6, 'Memasang tanda tangan...');
        const sig = await getSignaturePng();
        if (sig) {
          const img = await doc.embedPng(sig.bytes);
          const targets = where === 'all' ? pages : where === 'first' ? [pages[0]] : [pages[pages.length - 1]];
          for (const p of targets) {
            const pw = p.getSize().width;
            const w = Math.min(sigW, pw - 100);
            const h = (img.height / img.width) * w;
            const x = pos === 'left' ? 50 : pos === 'center' ? (pw - w) / 2 : pw - w - 50;
            p.drawImage(img, { x, y: 55, width: w, height: h });
          }
        }
      }
      await tick(0.9, 'Menyimpan PDF...');
      const blob = new Blob([await doc.save()], { type: 'application/pdf' });
      showDownloadResult({
        message: '<strong>Selesai.</strong> Dokumen sudah diperbarui.',
        blob, name: cleanName('outFileName', 'Resmi_RNADocs', 'pdf')
      });
    });
  }

  /* ====================== Proses: foto ====================== */
  async function compressImgBlob(file, targetBytes) {
    const bmp = await decodeBitmap(file);
    const c = makeCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d');
    let scale = 1, smallest = null;
    for (let step = 0; step < 8; step++) {
      c.width = Math.max(80, Math.round(bmp.width * scale));
      c.height = Math.max(80, Math.round(bmp.height * scale));
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      let low = 0.1, high = 0.95, fit = null;
      for (let i = 0; i < 7; i++) {
        const mid = (low + high) / 2;
        const b = await canvasToBlob(c, 'image/jpeg', mid);
        if (b.size <= targetBytes) { fit = b; low = mid; } else { high = mid; }
      }
      if (fit) { if (bmp.close) bmp.close(); return fit; }
      smallest = await canvasToBlob(c, 'image/jpeg', 0.1);
      scale *= 0.8;
    }
    if (bmp.close) bmp.close();
    return smallest;
  }

  async function runCompressImg() {
    const btn = $('runActionBtn');
    const target = getTargetBytes(300);
    await runSafely(btn, 'Perkecil foto sekarang', async () => {
      const files = selectedFiles.slice();
      if (files.length === 1) {
        await tick(0.3, 'Memperkecil foto...');
        const out = await compressImgBlob(files[0], target);
        const msg = out.size > target
          ? `<strong>Sudah sekecil yang bisa dicapai:</strong> ${fmtBytes(out.size)} (dari ${fmtBytes(files[0].size)}).`
          : `<strong>Selesai.</strong> Dari ${fmtBytes(files[0].size)} jadi <strong>${fmtBytes(out.size)}</strong>.`;
        showDownloadResult({ message: msg, blob: out, name: cleanName('outFileName', 'foto_kecil', 'jpg'), preview: true });
      } else {
        const zip = new JSZip();
        let before = 0, after = 0;
        for (let i = 0; i < files.length; i++) {
          await tick(i / files.length, `Memperkecil foto ${i + 1} dari ${files.length}...`);
          const out = await compressImgBlob(files[i], target);
          before += files[i].size; after += out.size;
          zip.file(`${stripExt(files[i].name)}_kecil.jpg`, out);
        }
        const zb = await zip.generateAsync({ type: 'blob' });
        showDownloadResult({
          message: `<strong>Selesai.</strong> ${files.length} foto diperkecil: total dari ${fmtBytes(before)} jadi ${fmtBytes(after)}.`,
          blob: zb, name: cleanName('outFileName', 'RNADocs_Foto', 'zip'), chain: false
        });
      }
    });
  }

  async function runCrop() {
    const btn = $('runActionBtn');
    const ratio = $('cropRatioSel').value;
    await runSafely(btn, 'Simpan pas foto', async () => {
      await tick(0.4, 'Menyimpan pas foto...');
      const [W, H] = CROP_SIZES[ratio];
      const c = makeCanvas(W, H);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      const r = coverCrop(crop.bmp.width, crop.bmp.height, W, H, crop.zoom, crop.cx, crop.cy);
      ctx.drawImage(crop.bmp, r.sx, r.sy, r.sw, r.sh, 0, 0, W, H);
      const blob = await canvasToBlob(c, 'image/jpeg', 0.94);
      showDownloadResult({
        message: `<strong>Selesai.</strong> Pas foto ${ratio.replace('x', '×')} (${W}×${H} px) sudah siap.`,
        blob, name: cleanName('outFileName', `PasFoto_${ratio}`, 'jpg'), preview: true
      });
    }, { cancelable: false });
  }

  async function runConvert() {
    const btn = $('runActionBtn');
    const mime = $('convFmtSel').value;
    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const convertOne = async (file) => {
      const bmp = await decodeBitmap(file);
      const c = makeCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d');
      if (mime === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
      ctx.drawImage(bmp, 0, 0);
      if (bmp.close) bmp.close();
      return canvasToBlob(c, mime, 0.92);
    };
    await runSafely(btn, 'Ubah jenis foto', async () => {
      const files = selectedFiles.slice();
      if (files.length === 1) {
        await tick(0.3, 'Mengubah jenis foto...');
        const blob = await convertOne(files[0]);
        showDownloadResult({
          message: `<strong>Selesai.</strong> Foto sekarang berjenis ${ext.toUpperCase()} (${fmtBytes(blob.size)}).`,
          blob, name: `${stripExt(files[0].name)}.${ext}`, preview: true
        });
      } else {
        const zip = new JSZip();
        for (let i = 0; i < files.length; i++) {
          await tick(i / files.length, `Mengubah foto ${i + 1} dari ${files.length}...`);
          zip.file(`${stripExt(files[i].name)}.${ext}`, await convertOne(files[i]));
        }
        const zb = await zip.generateAsync({ type: 'blob' });
        showDownloadResult({
          message: `<strong>Selesai.</strong> ${files.length} foto sudah diubah ke ${ext.toUpperCase()}.`,
          blob: zb, name: 'RNADocs_Foto_Baru.zip', chain: false
        });
      }
    });
  }

  async function runOcr() {
    const btn = $('runActionBtn');
    const box = $('ocrTextOut');
    const lang = $('ocrLangSel').value;
    await runSafely(btn, 'Baca tulisan di foto', async () => {
      $('ocrActions').style.display = 'none';
      box.style.display = 'none';
      setProgress(0.05, 'Menyiapkan pembaca tulisan...');
      await ensureOcr();
      const img = await normalizeImageFile(selectedFiles[0]);
      const res = await Tesseract.recognize(img, lang, {
        logger: (m) => {
          if (m.status === 'recognizing text') setProgress(0.2 + m.progress * 0.8, `Membaca tulisan... ${Math.round(m.progress * 100)}%`);
          else setProgress(0.1, 'Menyiapkan data bahasa (butuh internet saat pertama kali)...');
        }
      });
      const text = (res.data.text || '').trim();
      if (!text) throw new UserError('Tidak ada tulisan yang terbaca. Coba foto yang lebih terang dan lurus.');
      box.value = text;
      box.style.display = 'block';
      $('ocrActions').style.display = 'flex';
      $('saveOcrBtn').href = trackUrl(new Blob([text], { type: 'text/plain;charset=utf-8' }));
      $('copyOcrBtn').onclick = async () => {
        try { await navigator.clipboard.writeText(box.value); }
        catch (e) { box.select(); document.execCommand('copy'); }
        $('copyOcrBtn').textContent = 'Sudah disalin';
        setTimeout(() => { $('copyOcrBtn').textContent = 'Salin semua tulisan'; }, 2000);
      };
    }, { cancelable: false });
  }
})();
