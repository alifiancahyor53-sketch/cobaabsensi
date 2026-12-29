/* =====================================================================
 * APLIKASI ABSENSI SISWA SMP (BARCODE)
 * Frontend HTML5 + Vanilla JS (tanpa build tools)
 * Terhubung ke Google Apps Script (Code.gs) -> Google Spreadsheet
 * ===================================================================== */

(function () {
  'use strict';

  // ---------- STATE ----------
  const LS_API_URL = 'absensi_api_url';
  const LS_SESSION = 'absensi_session';

  const state = {
    apiUrl: '',
    token: '',
    user: null,
    settings: {},
    kelas: [],
    mapel: [],
    siswaCache: [],
    absensiCache: [],
    rekapCache: [],
    rekapMeta: { dari: '', sampai: '' },
    scanLog: [],
    currentPage: 'dashboard',
    camera: {
      stream: null,
      active: false,
      detector: null,
      rafId: null,
      html5Qr: null,
      lastCode: '',
      lastTime: 0,
      mode: 'camera' // 'camera' | 'manual'
    }
  };

  // ---------- DOM HELPERS ----------
  const $ = (id) => document.getElementById(id);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function todayISO() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function addDaysISO(iso, delta) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function fmtDateID(iso) {
    if (!iso) return '-';
    try {
      const d = new Date(iso + 'T00:00:00');
      return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return iso; }
  }

  function toast(msg, type) {
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = msg;
    $('toastWrap').appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .3s';
      setTimeout(() => el.remove(), 320);
    }, 3600);
  }

  function statusBadge(st) {
    const map = {
      Hadir: 'badge-green',
      Terlambat: 'badge-amber',
      Izin: 'badge-blue',
      Sakit: 'badge-sky',
      Alpa: 'badge-rose'
    };
    const cls = map[st] || 'badge-gray';
    return `<span class="badge ${cls}">${esc(st || '-')}</span>`;
  }

  function isAdmin() {
    return state.user && String(state.user.role).toLowerCase() === 'admin';
  }

  function setBtnLoading(btn, loading, textWhile) {
    if (!btn) return;
    if (loading) {
      btn.dataset.origText = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = textWhile || 'Memproses...';
    } else {
      btn.disabled = false;
      if (btn.dataset.origText) btn.innerHTML = btn.dataset.origText;
    }
  }

  // ---------- API CLIENT ----------
  function getApiUrl() {
    const fromStorage = (localStorage.getItem(LS_API_URL) || '').trim();
    const fromConfig = (typeof DEFAULT_API_URL !== 'undefined' ? String(DEFAULT_API_URL || '') : '').trim();
    return (fromStorage || fromConfig || '').trim();
  }

  function saveApiUrl(url) {
    url = String(url || '').trim();
    state.apiUrl = url;
    if (url) localStorage.setItem(LS_API_URL, url);
    else localStorage.removeItem(LS_API_URL);
    updateConfigBanner();
  }

  function updateConfigBanner() {
    const url = getApiUrl();
    $('configBanner').classList.toggle('hidden', !!url);
  }

  /**
   * Kirim request ke Google Apps Script.
   * Penting: gunakan Content-Type 'text/plain;charset=utf-8' supaya tidak memicu CORS preflight OPTIONS
   * (Google Apps Script Web App tidak menangani OPTIONS). Body tetap JSON dan dibaca di e.postData.contents.
   */
  async function api(action, payload, opts) {
    opts = opts || {};
    const url = getApiUrl();
    if (!url) throw new Error('URL API belum diatur. Klik "Atur URL API" dan masukkan URL Web App Apps Script.');

    const body = Object.assign({ action: action }, payload || {});
    if (state.token && body.token === undefined) body.token = state.token;

    const timeout = opts.timeout || (typeof API_TIMEOUT_MS !== 'undefined' ? API_TIMEOUT_MS : 30000);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);

    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
    } catch (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('Koneksi ke server timeout. Periksa internet atau URL API.');
      throw new Error('Gagal menghubungi server. Pastikan URL Web App Apps Script benar dan bisa diakses (Anyone).');
    }
    clearTimeout(timer);

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      // Google kadang mengembalikan halaman login HTML jika akses deployment bukan "Anyone"
      if (text.indexOf('<html') !== -1 || text.indexOf('<!DOCTYPE') !== -1) {
        throw new Error('Server mengembalikan halaman HTML (bukan JSON). Pastikan akses deployment Web App diset ke "Anyone".');
      }
      throw new Error('Respon server tidak valid: ' + text.slice(0, 140));
    }

    if (!data.ok) {
      const err = new Error(data.error || 'Terjadi kesalahan pada server.');
      if (data.code === 'UNAUTH') {
        doLogout(true);
      }
      throw err;
    }
    return data;
  }

  // ---------- MODAL ----------
  function openModal(title, bodyHtml, footHtml, small) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    $('modalFoot').innerHTML = footHtml || '';
    $('modalBox').classList.toggle('modal-sm', !!small);
    $('modalOverlay').classList.remove('hidden');
  }

  function closeModal() {
    $('modalOverlay').classList.add('hidden');
    $('modalBody').innerHTML = '';
    $('modalFoot').innerHTML = '';
  }

  function confirmDialog(title, message, confirmLabel, onConfirm, danger) {
    openModal(
      title,
      `<p style="margin:0;color:#334155">${esc(message)}</p>`,
      `<button class="btn btn-ghost" id="mCancel">Batal</button>
       <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="mConfirm">${esc(confirmLabel || 'Ya')}</button>`,
      true
    );
    $('mCancel').onclick = closeModal;
    $('mConfirm').onclick = async () => {
      const btn = $('mConfirm');
      setBtnLoading(btn, true);
      try {
        await onConfirm();
        closeModal();
      } catch (e) {
        toast(e.message || String(e), 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
  }

  // ---------- AUTH ----------
  function saveSession(token, user) {
    state.token = token;
    state.user = user;
    localStorage.setItem(LS_SESSION, JSON.stringify({ token: token, user: user }));
  }

  function restoreSession() {
    try {
      const raw = localStorage.getItem(LS_SESSION);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (s && s.token && s.user) {
        state.token = s.token;
        state.user = s.user;
        return s;
      }
    } catch (e) {}
    return null;
  }

  function clearSession() {
    state.token = '';
    state.user = null;
    localStorage.removeItem(LS_SESSION);
  }

  function doLogout(silent) {
    stopCamera();
    clearSession();
    $('appView').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    if (!silent) toast('Anda telah keluar.');
  }

  function showApp() {
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    const u = state.user || {};
    $('userName').textContent = u.nama || u.username || '-';
    $('userAvatar').textContent = String(u.nama || u.username || 'A').charAt(0).toUpperCase();
    $('userRole').textContent = isAdmin() ? 'Administrator' : ('Guru ' + (u.mapel && u.mapel !== '-' ? u.mapel : 'Mapel'));
    $$('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin()));
    applySettingsToUi();
    showPage('dashboard');
  }

  function applySettingsToUi() {
    const s = state.settings || {};
    if (s.nama_sekolah) {
      $('brandSekolah').textContent = s.nama_sekolah;
      $('footerSchool').textContent = s.nama_sekolah + (s.tahun_ajaran ? ' • ' + s.tahun_ajaran : '');
    }
  }

  // ---------- NAVIGATION ----------
  const PAGE_META = {
    dashboard: ['Ringkasan', 'Dashboard'],
    scan: ['Pencatatan Kehadiran', 'Scan Absensi'],
    absensi: ['Riwayat', 'Data Absensi'],
    laporan: ['Rekap & Statistik', 'Laporan Absensi'],
    wa: ['Komunikasi Orang Tua', 'Notifikasi WhatsApp'],
    siswa: ['Master Data', 'Data Siswa'],
    guru: ['Manajemen Akun', 'Akun Guru Mapel'],
    master: ['Master Data', 'Kelas & Mapel'],
    pengaturan: ['Konfigurasi', 'Pengaturan']
  };

  function closeMobileSidebar() {
    $('sidebar').classList.remove('open');
    $('sidebarBackdrop').classList.add('hidden');
  }

  async function showPage(name) {
    if (!PAGE_META[name]) name = 'dashboard';
    if (name === 'pengaturan' && !isAdmin()) name = 'dashboard';
    if (['siswa', 'guru', 'master'].indexOf(name) !== -1 && !isAdmin()) name = 'dashboard';

    state.currentPage = name;
    $$('.page').forEach((p) => p.classList.add('hidden'));
    $('page-' + name).classList.remove('hidden');
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === name));
    $('pageEyebrow').textContent = PAGE_META[name][0];
    $('pageTitle').textContent = PAGE_META[name][1];
    closeMobileSidebar();

    if (name !== 'scan') stopCamera();

    try {
      if (name === 'dashboard') await loadDashboard();
      if (name === 'scan') await initScanPage();
      if (name === 'absensi') await initAbsensiPage();
      if (name === 'laporan') await initLaporanPage();
      if (name === 'wa') await initWaPage();
      if (name === 'siswa') await initSiswaPage();
      if (name === 'guru') await initGuruPage();
      if (name === 'master') await initMasterPage();
      if (name === 'pengaturan') initPengaturanPage();
    } catch (e) {
      toast(e.message || String(e), 'error');
    }
  }

  // ---------- MASTER LISTS (KELAS & MAPEL) ----------
  async function refreshKelasMapel() {
    const [rk, rm] = await Promise.all([api('listKelas'), api('listMapel')]);
    state.kelas = (rk.kelas || []).filter((k) => String(k.aktif).toUpperCase() !== 'TIDAK');
    state.mapel = (rm.mapel || []).filter((m) => String(m.aktif).toUpperCase() !== 'TIDAK');
    populateDropdowns();
  }

  function kelasOptionsHtml(selected, includeAll, allLabel) {
    let html = includeAll ? `<option value="">${esc(allLabel || 'Semua kelas')}</option>` : '';
    state.kelas.forEach((k) => {
      const sel = k.nama_kelas === selected ? ' selected' : '';
      html += `<option value="${esc(k.nama_kelas)}"${sel}>${esc(k.nama_kelas)}</option>`;
    });
    return html;
  }

  function mapelOptionsHtml(selected, includeAll, allLabel) {
    let html = includeAll ? `<option value="">${esc(allLabel || 'Semua mapel')}</option>` : '';
    let hasSelected = false;
    state.mapel.forEach((m) => {
      const sel = m.nama_mapel === selected ? ' selected' : '';
      if (sel) hasSelected = true;
      html += `<option value="${esc(m.nama_mapel)}"${sel}>${esc(m.nama_mapel)}</option>`;
    });
    if (selected && !hasSelected) {
      html = `<option value="${esc(selected)}" selected>${esc(selected)}</option>` + html;
    }
    return html;
  }

  function populateDropdowns() {
    $('filterKelas').innerHTML = kelasOptionsHtml($('filterKelas').value, true, 'Semua kelas');
    $('rekapKelas').innerHTML = kelasOptionsHtml($('rekapKelas').value, true, 'Semua kelas');
    $('siswaFilterKelas').innerHTML = kelasOptionsHtml($('siswaFilterKelas').value, true, 'Semua kelas');

    $('filterMapel').innerHTML = mapelOptionsHtml($('filterMapel').value, true, 'Semua mapel');
    $('rekapMapel').innerHTML = mapelOptionsHtml($('rekapMapel').value, true, 'Semua mapel');

    const defaultMapel = (state.user && state.user.mapel && state.user.mapel !== '-') ? state.user.mapel : ($('scanMapel').value || (state.mapel[0] && state.mapel[0].nama_mapel) || '');
    $('scanMapel').innerHTML = mapelOptionsHtml(defaultMapel, true, 'Umum / Gerbang / Piket');
    const gateOpt = $('scanMapel').querySelector('option[value=""]');
    if (gateOpt) { gateOpt.value = 'Umum'; gateOpt.textContent = 'Umum / Gerbang / Piket'; }
  }

  // ---------- DASHBOARD ----------
  async function loadDashboard() {
    const d = await api('getDashboard');
    state.settings = d.settings || state.settings || {};
    applySettingsToUi();
    const s = d.summary || {};
    $('statTotalSiswa').textContent = s.totalSiswa || 0;
    $('statHadir').textContent = s.hadirHariIni || 0;
    $('statTerlambat').textContent = s.terlambatHariIni || 0;
    $('statIzinSakit').textContent = (s.izinHariIni || 0) + (s.sakitHariIni || 0);
    $('statAlpa').textContent = s.alpaHariIni || 0;

    // recent
    const recent = d.recent || [];
    $('recentAbsensiBody').innerHTML = recent.length ? recent.map((r) => `
      <tr>
        <td>${esc(r.jam)}</td>
        <td>${esc(r.nama_siswa)}</td>
        <td>${esc(r.kelas)}</td>
        <td>${statusBadge(r.status)}</td>
      </tr>
    `).join('') : '<tr><td colspan="4" class="empty-cell">Belum ada data absensi hari ini.</td></tr>';

    // by class
    const bc = d.byClass || [];
    $('classRecapBody').innerHTML = bc.length ? bc.map((c) => `
      <tr>
        <td><strong>${esc(c.kelas)}</strong></td>
        <td>${c.Hadir || 0}</td>
        <td>${c.Terlambat || 0}</td>
        <td>${c.Izin || 0}</td>
        <td>${c.Sakit || 0}</td>
        <td>${c.Alpa || 0}</td>
        <td><strong>${c.Total || 0}</strong></td>
      </tr>
    `).join('') : '<tr><td colspan="7" class="empty-cell">Belum ada data absensi hari ini.</td></tr>';

    drawTrendChart(d.trend || []);
  }

  function drawTrendChart(trend) {
    const canvas = $('trendChart');
    const wrap = canvas.parentElement;
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth || 500;
    const h = wrap.clientHeight || 240;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const hasData = trend.some((t) => t.Total > 0);
    $('trendChartEmpty').classList.toggle('hidden', hasData);

    const pad = { l: 30, r: 12, t: 14, b: 28 };
    const cw = w - pad.l - pad.r;
    const ch = h - pad.t - pad.b;
    let maxVal = 5;
    trend.forEach((t) => {
      const sum = (t.Hadir || 0) + (t.Terlambat || 0) + (t.Izin || 0) + (t.Sakit || 0) + (t.Alpa || 0);
      if (sum > maxVal) maxVal = sum;
    });
    maxVal = Math.ceil(maxVal / 5) * 5 || 5;

    // grid lines
    ctx.strokeStyle = '#e2e8f0';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px sans-serif';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const val = Math.round((maxVal / 4) * i);
      const y = pad.t + ch - (ch * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + cw, y);
      ctx.stroke();
      ctx.fillText(String(val), 4, y + 3);
    }

    if (!trend.length) return;
    const barW = Math.min(38, (cw / trend.length) * 0.56);
    const step = cw / trend.length;
    const colors = [
      ['Hadir', '#16a34a'],
      ['Terlambat', '#f59e0b'],
      ['Izin', '#2563eb'],
      ['Sakit', '#0ea5e9'],
      ['Alpa', '#e11d48']
    ];

    trend.forEach((t, idx) => {
      const x = pad.l + step * idx + (step - barW) / 2;
      let yCursor = pad.t + ch;
      colors.forEach(([key, color]) => {
        const val = t[key] || 0;
        if (!val) return;
        const bh = (val / maxVal) * ch;
        ctx.fillStyle = color;
        ctx.fillRect(x, yCursor - bh, barW, bh);
        yCursor -= bh;
      });
      ctx.fillStyle = '#64748b';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(t.label || '', x + barW / 2, h - 8);
      ctx.textAlign = 'left';
    });
  }

  // ---------- SOUND & HAPTIC ----------
  let audioCtx = null;
  function beep(ok) {
    try {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
      }
      if (!audioCtx) return;
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = ok ? 'sine' : 'sawtooth';
      osc.frequency.value = ok ? 1150 : 320;
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + (ok ? 0.12 : 0.3));
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + (ok ? 0.13 : 0.31));
    } catch (e) {}
    if (navigator.vibrate) {
      try { navigator.vibrate(ok ? 60 : [80, 40, 80]); } catch (e) {}
    }
  }

  // ---------- SCAN PAGE ----------
  async function initScanPage() {
    try {
      await refreshKelasMapel();
    } catch (e) {
      toast(e.message, 'error');
    }
    if (!$('scanTanggal').value) $('scanTanggal').value = todayISO();

    // Guru mapel: defaultkan ke mapel guru, tetap bisa diganti bila mengajar >1 mapel
    if (state.user && state.user.mapel && state.user.mapel !== '-') {
      const sel = $('scanMapel');
      if (Array.from(sel.options).some((o) => o.value === state.user.mapel)) sel.value = state.user.mapel;
    }
    renderScanLog();
  }

  function setScanMode(mode) {
    state.camera.mode = mode;
    $('modeCameraBtn').classList.toggle('active', mode === 'camera');
    $('modeManualBtn').classList.toggle('active', mode === 'manual');
    $('cameraArea').classList.toggle('hidden', mode !== 'camera');
    $('manualArea').classList.toggle('hidden', mode !== 'manual');
    if (mode === 'camera') {
      setTimeout(() => { if (state.currentPage === 'scan') startCamera(); }, 100);
    } else {
      stopCamera();
      setTimeout(() => $('manualBarcode').focus(), 100);
    }
  }

  function showScanFeedback(ok, message, extraHtml) {
    const box = $('scanFeedback');
    box.className = 'scan-feedback ' + (ok ? 'ok' : 'err');
    box.innerHTML = `<div>${esc(message)}</div>` + (extraHtml || '');
    box.classList.remove('hidden');
    clearTimeout(box._timer);
    box._timer = setTimeout(() => box.classList.add('hidden'), 6000);
  }

  function renderScanLog() {
    const log = state.scanLog;
    if (!log.length) {
      $('scanLogBody').innerHTML = '<tr><td colspan="4" class="empty-cell">Belum ada riwayat scan.</td></tr>';
      $('scanLastCard').innerHTML = '<div class="scan-last-empty muted">Belum ada scan.</div>';
      return;
    }
    $('scanLogBody').innerHTML = log.slice(0, 50).map((r) => `
      <tr>
        <td>${esc(r.jam)}</td>
        <td>${esc(r.nis)}</td>
        <td>${esc(r.nama)}</td>
        <td>${statusBadge(r.status)}</td>
      </tr>
    `).join('');

    const last = log[0];
    $('scanLastCard').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
        <div>
          <div class="scan-last-name">${esc(last.nama)}</div>
          <div class="scan-last-meta">NIS: ${esc(last.nis)} &bull; Kelas: ${esc(last.kelas)}</div>
          <div class="scan-last-meta">${esc(last.mapel)} &bull; Jam ${esc(last.jam)}</div>
        </div>
        <div>${statusBadge(last.status)}</div>
      </div>
    `;
  }

  async function submitScanCode(rawCode, metode) {
    const code = String(rawCode || '').trim();
    if (!code) {
      showScanFeedback(false, 'Kode barcode / NIS kosong.');
      beep(false);
      return;
    }
    const now = Date.now();
    // anti double-scan 2.5 detik untuk kode yang sama
    if (code === state.camera.lastCode && now - state.camera.lastTime < 2500) return;
    state.camera.lastCode = code;
    state.camera.lastTime = now;

    const mapel = $('scanMapel').value || (state.user.mapel || 'Umum');
    const status = $('scanStatus').value || 'Hadir';
    const tanggal = $('scanTanggal').value || todayISO();

    try {
      const res = await api('scan', {
        barcode: code,
        mapel: mapel,
        status: status,
        tanggal: tanggal,
        keterangan: '',
        metode: metode || 'manual',
        forceStatus: $('scanAutoLate') ? !$('scanAutoLate').checked : true
      });
      const r = res.record || {};
      beep(true);
      const waNote = waScanNoteHtml(res.wa || null);
      const autoLateHint = (status === 'Hadir' && r.status === 'Terlambat')
        ? `<div class="small" style="font-weight:600;margin-top:3px;color:#b45309">Otomatis Terlambat karena jam scan (${esc(r.jam || '')}) melewati batas jam masuk ${esc(state.settings.batas_terlambat || '07:15')}.</div>`
        : '';
      showScanFeedback(true, `${r.nama || ''} — ${r.status || status} (${r.kelas || ''})`,
        `<div class="small" style="font-weight:500;margin-top:3px">${res.updated ? 'Data diperbarui' : 'Tersimpan'} pada jam ${esc(r.jam || '')} untuk ${esc(r.mapel || mapel)}.</div>` + autoLateHint + waNote);
      state.scanLog.unshift({
        jam: r.jam || new Date().toTimeString().slice(0, 8),
        nis: r.nis || code,
        nama: r.nama || '',
        kelas: r.kelas || '',
        status: r.status || status,
        mapel: r.mapel || mapel
      });
      renderScanLog();
    } catch (e) {
      beep(false);
      showScanFeedback(false, e.message || String(e));
    }
  }

  function loadScriptOnce(src, globalCheck) {
    return new Promise((resolve, reject) => {
      if (globalCheck && globalCheck()) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => {
        if (globalCheck && !globalCheck()) reject(new Error('Library tidak termuat.'));
        else resolve();
      };
      s.onerror = () => reject(new Error('Gagal memuat pustaka scan dari CDN (periksa internet).'));
      document.head.appendChild(s);
    });
  }

  async function populateCameras() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      const sel = $('cameraSelect');
      const prev = sel.value;
      sel.innerHTML = cams.map((c, i) => `<option value="${esc(c.deviceId)}">${esc(c.label || ('Kamera ' + (i + 1)))}</option>`).join('');
      if (prev && cams.some((c) => c.deviceId === prev)) sel.value = prev;
    } catch (e) {}
  }

  async function startCamera() {
    if (state.camera.active) return;
    if (state.camera.mode !== 'camera' || state.currentPage !== 'scan') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('cameraPlaceholder').classList.remove('hidden');
      $('cameraSupportNote').innerHTML = '<span style="color:#dc2626">Browser tidak mendukung kamera (butuh HTTPS atau localhost). Silakan gunakan <strong>Mode Manual / Scanner USB</strong>.</span>';
      return;
    }

    const stopBtn = $('btnStopCamera');
    const startBtn = $('btnStartCamera');
    startBtn.disabled = true;

    try {
      const selectedDeviceId = $('cameraSelect').value;
      const constraints = {
        audio: false,
        video: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
      };
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        // fallback kalau constraint spesifik gagal
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      await populateCameras();

      // 1) Coba BarcodeDetector bawaan browser (paling cepat & ringan)
      if ('BarcodeDetector' in window) {
        let formats = ['code_128', 'code_39', 'ean_13', 'ean_8', 'qr_code', 'upc_a', 'upc_e', 'codabar', 'itf'];
        try {
          const supported = await BarcodeDetector.getSupportedFormats();
          formats = formats.filter((f) => supported.indexOf(f) !== -1);
          if (!formats.length) formats = ['qr_code'];
          const detector = new BarcodeDetector({ formats: formats });

          const video = $('scanVideo');
          state.camera.stream = stream;
          state.camera.detector = detector;
          state.camera.active = true;
          video.srcObject = stream;
          await video.play().catch(() => {});
          $('cameraPlaceholder').classList.add('hidden');
          startBtn.disabled = true;
          stopBtn.disabled = false;
          $('cameraSupportNote').textContent = 'Kamera aktif (BarcodeDetector). Arahkan barcode kartu ke kotak hijau.';

          const loop = async () => {
            if (!state.camera.active) return;
            try {
              if (video.readyState >= 2) {
                const codes = await detector.detect(video);
                if (codes && codes.length) {
                  const val = codes[0].rawValue;
                  if (val) await submitScanCode(val, 'kamera');
                }
              }
            } catch (e) {
              // abaikan error deteksi per frame
            }
            if (state.camera.active) state.camera.rafId = setTimeout(loop, 350);
          };
          loop();
          return;
        } catch (bdErr) {
          // lanjut fallback html5-qrcode
          try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
          await startHtml5QrCamera(selectedDeviceId);
          return;
        }
      }

      // 2) Fallback: html5-qrcode (mengelola kamera sendiri)
      try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      await startHtml5QrCamera(selectedDeviceId);
    } catch (err) {
      state.camera.active = false;
      startBtn.disabled = false;
      stopBtn.disabled = true;
      $('cameraPlaceholder').classList.remove('hidden');
      const msg = err && err.name === 'NotAllowedError' ? 'Izin kamera ditolak. Izinkan kamera di browser atau gunakan Mode Manual.' : ('Tidak bisa membuka kamera: ' + (err.message || err.name || err));
      $('cameraSupportNote').innerHTML = `<span style="color:#dc2626">${esc(msg)}</span>`;
      toast(msg, 'error');
    }
  }

  async function startHtml5QrCamera(deviceId) {
    const startBtn = $('btnStartCamera');
    const stopBtn = $('btnStopCamera');
    try {
      await loadScriptOnce('https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js', () => typeof window.Html5Qrcode !== 'undefined');
      // Gunakan div penampung terpisah agar html5-qrcode bebas membuat elemen video-nya
      let holder = $('html5QrContainer');
      if (!holder) {
        holder = document.createElement('div');
        holder.id = 'html5QrContainer';
        holder.style.cssText = 'position:relative;width:100%;max-width:520px;margin:0 auto;';
        $('scanVideo').parentElement.insertAdjacentElement('afterend', holder);
      }
      holder.style.display = '';
      $('scanVideo').parentElement.style.display = 'none';

      const qr = new Html5Qrcode('html5QrContainer');
      state.camera.html5Qr = qr;
      const cfg = { fps: 8, qrbox: { width: 300, height: 150 }, aspectRatio: 1.333 };
      const cameraParam = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'environment' };
      await qr.start(cameraParam, cfg, (decoded) => {
        submitScanCode(decoded, 'kamera');
      }, () => {});

      state.camera.active = true;
      $('cameraPlaceholder').classList.add('hidden');
      startBtn.disabled = true;
      stopBtn.disabled = false;
      $('cameraSupportNote').textContent = 'Kamera aktif (ZXing fallback). Arahkan barcode ke area scan.';
    } catch (e) {
      startBtn.disabled = false;
      stopBtn.disabled = true;
      const box = $('scanVideo').parentElement;
      box.style.display = '';
      const holder = $('html5QrContainer');
      if (holder) holder.style.display = 'none';
      const msg = 'Gagal menjalankan kamera fallback: ' + (e.message || e);
      $('cameraSupportNote').innerHTML = `<span style="color:#dc2626">${esc(msg)}</span>`;
      toast(msg, 'error');
    }
  }

  function stopCamera() {
    state.camera.active = false;
    if (state.camera.rafId) { clearTimeout(state.camera.rafId); state.camera.rafId = null; }

    if (state.camera.stream) {
      try { state.camera.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      state.camera.stream = null;
    }
    const video = $('scanVideo');
    if (video) {
      try { video.srcObject = null; } catch (e) {}
    }

    if (state.camera.html5Qr) {
      const qr = state.camera.html5Qr;
      state.camera.html5Qr = null;
      try {
        if (qr.isScanning) {
          qr.stop().then(() => {
            try { qr.clear(); } catch (e) {}
          }).catch(() => {});
        } else {
          try { qr.clear(); } catch (e) {}
        }
      } catch (e) {}
      const holder = $('html5QrContainer');
      if (holder) {
        holder.style.display = 'none';
        holder.innerHTML = '';
      }
      const box = $('scanVideo').parentElement;
      if (box) box.style.display = '';
    }

    if ($('scanVideo')) $('cameraPlaceholder').classList.remove('hidden');
    if ($('btnStartCamera')) $('btnStartCamera').disabled = false;
    if ($('btnStopCamera')) $('btnStopCamera').disabled = true;
  }
  // ---------- DATA ABSENSI ----------
  async function initAbsensiPage() {
    try { await refreshKelasMapel(); } catch (e) { toast(e.message, 'error'); }
    if (!$('filterDari').value) $('filterDari').value = todayISO();
    if (!$('filterSampai').value) $('filterSampai').value = todayISO();
    await loadAbsensiList();
  }

  async function loadAbsensiList() {
    $('absensiBody').innerHTML = '<tr><td colspan="11" class="empty-cell">Memuat data...</td></tr>';
    try {
      const res = await api('listAbsensi', {
        dari: $('filterDari').value,
        sampai: $('filterSampai').value,
        kelas: $('filterKelas').value,
        mapel: $('filterMapel').value,
        status: $('filterStatus').value,
        q: $('filterCari').value.trim(),
        limit: 2000
      });
      state.absensiCache = res.absensi || [];
      renderAbsensiTable();
    } catch (e) {
      $('absensiBody').innerHTML = `<tr><td colspan="11" class="empty-cell">${esc(e.message)}</td></tr>`;
      toast(e.message, 'error');
    }
  }

  function waBadgeHtml(st, info) {
    const s = String(st || '').trim();
    let cls = 'badge-gray';
    let label = s || 'Belum dikirim';
    if (s.toLowerCase() === 'terkirim') { cls = 'badge-green'; label = 'WA Terkirim'; }
    else if (s.toLowerCase() === 'gagal') { cls = 'badge-rose'; label = 'WA Gagal'; }
    else if (s.toLowerCase() === 'tanpa nomor') { cls = 'badge-amber'; label = 'Tanpa No. WA'; }
    const title = info ? ` title="${esc(info)}"` : '';
    return `<span class="badge ${cls}"${title}>${esc(label)}</span>`;
  }

  function renderAbsensiTable() {
    const list = state.absensiCache || [];
    $('absensiMeta').textContent = `Menampilkan ${list.length} data.`;
    if (!list.length) {
      $('absensiBody').innerHTML = '<tr><td colspan="11" class="empty-cell">Tidak ada data absensi untuk filter ini.</td></tr>';
      return;
    }
    $('absensiBody').innerHTML = list.map((r) => `
      <tr>
        <td>${esc(r.tanggal)}</td>
        <td>${esc(r.jam)}</td>
        <td>${esc(r.nis)}</td>
        <td>${esc(r.nama_siswa)}</td>
        <td>${esc(r.kelas)}</td>
        <td>${statusBadge(r.status)}</td>
        <td>${esc(r.mapel)}</td>
        <td>${esc(r.guru_nama)}</td>
        <td>${esc(r.keterangan || '')}</td>
        <td><div class="wa-cell-btns">${waBadgeHtml(r.wa_status, r.wa_info)}<button class="btn btn-ghost btn-sm btn-wa-abs" data-id="${esc(r.id)}">${r.wa_status ? 'WA / Ulangi' : 'Kirim WA'}</button></div></td>
        <td class="admin-only">${isAdmin() ? `<button class="btn btn-danger btn-sm btn-del-abs" data-id="${esc(r.id)}">Hapus</button>` : ''}</td>
      </tr>
    `).join('');
    if (!isAdmin()) $$('.admin-only', $('absensiTable')).forEach((el) => el.classList.add('hidden'));

    $$('.btn-wa-abs', $('absensiBody')).forEach((btn) => {
      btn.onclick = () => {
        const row = (state.absensiCache || []).find((x) => x.id === btn.dataset.id);
        if (row) openWaSendModal(row, false);
      };
    });

    $$('.btn-del-abs').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        confirmDialog('Hapus Data Absensi', 'Yakin ingin menghapus data absensi ini dari spreadsheet?', 'Hapus', async () => {
          await api('deleteAbsensi', { id: id });
          toast('Data absensi dihapus.', 'success');
          await loadAbsensiList();
        }, true);
      };
    });
  }

  function exportCsv(filename, headers, rows) {
    const quote = (v) => {
      const s = String(v == null ? '' : v);
      if (/[";\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
      return s;
    };
    // Gunakan separator ';' + BOM agar langsung terbuka rapi di Microsoft Excel Indonesia
    const lines = [headers.map(quote).join(';')];
    rows.forEach((r) => lines.push(r.map(quote).join(';')));
    const content = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function printHtmlContent(html, landscape) {
    $('printTableArea').innerHTML = html;
    const st = document.createElement('style');
    st.id = 'printPageOrientation';
    st.textContent = '@media print { @page { size: A4 ' + (landscape ? 'landscape' : 'portrait') + '; margin: 10mm; } .print-only { display: none !important; } #printTableArea { display: block !important; } }';
    document.head.appendChild(st);
    window.print();
    setTimeout(() => {
      $('printTableArea').innerHTML = '';
      const el = $('printPageOrientation');
      if (el) el.remove();
    }, 1500);
  }

  function printAbsensi() {
    const list = state.absensiCache || [];
    if (!list.length) return toast('Tidak ada data untuk dicetak.', 'error');
    const s = state.settings || {};
    const rows = list.map((r, i) => `
      <tr>
        <td>${i + 1}</td><td>${esc(r.tanggal)}</td><td>${esc(r.jam)}</td><td>${esc(r.nis)}</td>
        <td>${esc(r.nama_siswa)}</td><td>${esc(r.kelas)}</td><td>${esc(r.status)}</td>
        <td>${esc(r.mapel)}</td><td>${esc(r.guru_nama)}</td><td>${esc(r.keterangan || '')}</td>
      </tr>
    `).join('');
    const html = `
      <h2 style="text-align:center;margin-bottom:2px">${esc(s.nama_sekolah || 'SMP')}</h2>
      <h3 style="text-align:center">Laporan Data Absensi Siswa</h3>
      <p>Periode: ${esc($('filterDari').value)} s.d. ${esc($('filterSampai').value)} | Dicetak: ${new Date().toLocaleString('id-ID')}</p>
      <table>
        <thead><tr><th>No</th><th>Tanggal</th><th>Jam</th><th>NIS</th><th>Nama Siswa</th><th>Kelas</th><th>Status</th><th>Mapel</th><th>Guru</th><th>Ket</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="margin-top:24px;text-align:right;padding-right:24px">
        <p>Mengetahui,<br/>Guru / Petugas Piket</p>
        <p style="margin-top:48px">(___________________________)</p>
      </div>
    `;
    printHtmlContent(html, true);
  }

  // ---------- LAPORAN / REKAP ----------
  async function initLaporanPage() {
    try { await refreshKelasMapel(); } catch (e) { toast(e.message, 'error'); }
    if (!$('rekapDari').value) {
      const now = new Date();
      const first = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      $('rekapDari').value = first;
      $('rekapSampai').value = todayISO();
    }
    await loadRekap();
  }

  async function loadRekap() {
    const dari = $('rekapDari').value || todayISO();
    const sampai = $('rekapSampai').value || dari;
    const mode = $('rekapMode').value || 'siswa';
    $('rekapBody').innerHTML = '<tr><td class="empty-cell">Memuat rekap...</td></tr>';
    try {
      const res = await api('rekapAbsensi', {
        dari: dari, sampai: sampai, mode: mode,
        kelas: $('rekapKelas').value, mapel: $('rekapMapel').value
      });
      state.rekapCache = res.rows || [];
      state.rekapMeta = { dari: res.dari, sampai: res.sampai, mode: res.mode };
      renderRekapTable();
    } catch (e) {
      $('rekapBody').innerHTML = `<tr><td class="empty-cell">${esc(e.message)}</td></tr>`;
      toast(e.message, 'error');
    }
  }

  function renderRekapTable() {
    const list = state.rekapCache || [];
    const mode = state.rekapMeta.mode || 'siswa';
    const totals = { Hadir: 0, Terlambat: 0, Izin: 0, Sakit: 0, Alpa: 0 };
    list.forEach((r) => {
      totals.Hadir += Number(r.Hadir || 0);
      totals.Terlambat += Number(r.Terlambat || 0);
      totals.Izin += Number(r.Izin || 0);
      totals.Sakit += Number(r.Sakit || 0);
      totals.Alpa += Number(r.Alpa || 0);
    });
    const allTotal = totals.Hadir + totals.Terlambat + totals.Izin + totals.Sakit + totals.Alpa;

    $('rekapSummary').innerHTML = `
      <span class="summary-chip">Periode: ${fmtDateID(state.rekapMeta.dari)} &ndash; ${fmtDateID(state.rekapMeta.sampai)}</span>
      <span class="summary-chip">Total catatan: ${allTotal}</span>
      <span class="summary-chip" style="color:#166534">Hadir: ${totals.Hadir}</span>
      <span class="summary-chip" style="color:#92400e">Terlambat: ${totals.Terlambat}</span>
      <span class="summary-chip" style="color:#1e40af">Izin: ${totals.Izin}</span>
      <span class="summary-chip" style="color:#075985">Sakit: ${totals.Sakit}</span>
      <span class="summary-chip" style="color:#9f1239">Alpa: ${totals.Alpa}</span>
    `;

    if (mode === 'harian') {
      $('rekapHead').innerHTML = '<tr><th>Tanggal</th><th>Hari</th><th>Hadir</th><th>Terlambat</th><th>Izin</th><th>Sakit</th><th>Alpa</th><th>Total</th></tr>';
      $('rekapBody').innerHTML = list.length ? list.map((r) => {
        const hari = new Date(r.tanggal + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'long' });
        return `<tr><td>${esc(r.tanggal)}</td><td>${esc(hari)}</td><td>${r.Hadir}</td><td>${r.Terlambat}</td><td>${r.Izin}</td><td>${r.Sakit}</td><td>${r.Alpa}</td><td><strong>${r.Total}</strong></td></tr>`;
      }).join('') : '<tr><td colspan="8" class="empty-cell">Tidak ada data pada rentang ini.</td></tr>';
    } else {
      $('rekapHead').innerHTML = '<tr><th>NIS</th><th>Nama Siswa</th><th>Kelas</th><th>Hadir</th><th>Terlambat</th><th>Izin</th><th>Sakit</th><th>Alpa</th><th>Total</th><th>% Hadir</th></tr>';
      $('rekapBody').innerHTML = list.length ? list.map((r) => `
        <tr>
          <td>${esc(r.nis)}</td><td>${esc(r.nama)}</td><td>${esc(r.kelas)}</td>
          <td>${r.Hadir}</td><td>${r.Terlambat}</td><td>${r.Izin}</td><td>${r.Sakit}</td><td>${r.Alpa}</td>
          <td><strong>${r.Total}</strong></td><td><strong>${r.persen_hadir || 0}%</strong></td>
        </tr>
      `).join('') : '<tr><td colspan="10" class="empty-cell">Tidak ada data siswa.</td></tr>';
    }
  }

  function exportRekapCsv() {
    const list = state.rekapCache || [];
    if (!list.length) return toast('Tidak ada data rekap untuk diekspor.', 'error');
    const mode = state.rekapMeta.mode;
    let headers, rows;
    if (mode === 'harian') {
      headers = ['Tanggal', 'Hadir', 'Terlambat', 'Izin', 'Sakit', 'Alpa', 'Total'];
      rows = list.map((r) => [r.tanggal, r.Hadir, r.Terlambat, r.Izin, r.Sakit, r.Alpa, r.Total]);
    } else {
      headers = ['NIS', 'Nama Siswa', 'Kelas', 'Hadir', 'Terlambat', 'Izin', 'Sakit', 'Alpa', 'Total', 'Persen Hadir (%)'];
      rows = list.map((r) => [r.nis, r.nama, r.kelas, r.Hadir, r.Terlambat, r.Izin, r.Sakit, r.Alpa, r.Total, r.persen_hadir || 0]);
    }
    exportCsv(`Rekap_Absensi_${state.rekapMeta.dari}_${state.rekapMeta.sampai}.csv`, headers, rows);
  }

  function printRekap() {
    const list = state.rekapCache || [];
    if (!list.length) return toast('Tidak ada data untuk dicetak.', 'error');
    const s = state.settings || {};
    const mode = state.rekapMeta.mode;
    let thead, rows;
    if (mode === 'harian') {
      thead = '<tr><th>No</th><th>Tanggal</th><th>Hadir</th><th>Terlambat</th><th>Izin</th><th>Sakit</th><th>Alpa</th><th>Total</th></tr>';
      rows = list.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.tanggal)}</td><td>${r.Hadir}</td><td>${r.Terlambat}</td><td>${r.Izin}</td><td>${r.Sakit}</td><td>${r.Alpa}</td><td>${r.Total}</td></tr>`).join('');
    } else {
      thead = '<tr><th>No</th><th>NIS</th><th>Nama Siswa</th><th>Kelas</th><th>H</th><th>T</th><th>I</th><th>S</th><th>A</th><th>Total</th><th>%</th></tr>';
      rows = list.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.nis)}</td><td>${esc(r.nama)}</td><td>${esc(r.kelas)}</td><td>${r.Hadir}</td><td>${r.Terlambat}</td><td>${r.Izin}</td><td>${r.Sakit}</td><td>${r.Alpa}</td><td>${r.Total}</td><td>${r.persen_hadir || 0}%</td></tr>`).join('');
    }
    const filterInfo = [];
    if ($('rekapKelas').value) filterInfo.push('Kelas: ' + $('rekapKelas').value);
    if ($('rekapMapel').value) filterInfo.push('Mapel: ' + $('rekapMapel').value);
    if (!isAdmin() && state.user) filterInfo.push('Guru: ' + state.user.nama);

    const html = `
      <h2 style="text-align:center;margin-bottom:2px">${esc(s.nama_sekolah || 'SMP')}</h2>
      <h3 style="text-align:center">Rekap Absensi Siswa (${mode === 'harian' ? 'Per Hari' : 'Per Siswa'})</h3>
      <p>Periode: ${esc(state.rekapMeta.dari)} s.d. ${esc(state.rekapMeta.sampai)} ${filterInfo.length ? '| ' + esc(filterInfo.join(' | ')) : ''}</p>
      <p class="small">Keterangan: H = Hadir, T = Terlambat, I = Izin, S = Sakit, A = Alpa.</p>
      <table>
        <thead>${thead}</thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="margin-top:28px;display:flex;justify-content:space-between;padding:0 30px">
        <div style="text-align:center">
          <p>Kepala Sekolah,</p>
          <p style="margin-top:48px">(___________________________)</p>
        </div>
        <div style="text-align:center">
          <p>Guru Mata Pelajaran / Petugas,</p>
          <p style="margin-top:48px">(${esc(isAdmin() ? 'Administrator' : (state.user && state.user.nama))})</p>
        </div>
      </div>
    `;
    printHtmlContent(html, mode !== 'siswa' ? false : true);
  }
  // ---------- DATA SISWA (ADMIN) ----------
  async function initSiswaPage() {
    try { await refreshKelasMapel(); } catch (e) { toast(e.message, 'error'); }
    await loadSiswaList();
  }

  async function loadSiswaList() {
    $('siswaBody').innerHTML = '<tr><td colspan="8" class="empty-cell">Memuat data siswa...</td></tr>';
    try {
      const res = await api('listSiswa', {
        kelas: $('siswaFilterKelas').value,
        q: $('siswaSearch').value.trim()
      });
      state.siswaCache = res.siswa || [];
      renderSiswaTable();
    } catch (e) {
      $('siswaBody').innerHTML = `<tr><td colspan="8" class="empty-cell">${esc(e.message)}</td></tr>`;
      toast(e.message, 'error');
    }
  }

  function renderSiswaTable() {
    const list = state.siswaCache || [];
    $('siswaMeta').textContent = `Total ${list.length} siswa ditampilkan.`;
    if (!list.length) {
      $('siswaBody').innerHTML = '<tr><td colspan="8" class="empty-cell">Belum ada data siswa.</td></tr>';
      return;
    }
    $('siswaBody').innerHTML = list.map((s) => {
      const aktif = String(s.aktif).toUpperCase() !== 'TIDAK';
      return `
      <tr>
        <td>${esc(s.nis)}</td>
        <td>${esc(s.nisn || '-')}</td>
        <td><strong>${esc(s.nama)}</strong></td>
        <td>${esc(s.kelas)}</td>
        <td>${esc(s.jk || '-')}</td>
        <td><code>${esc(s.barcode || s.nis)}</code></td>
        <td>${aktif ? '<span class="badge badge-green">Aktif</span>' : '<span class="badge badge-gray">Nonaktif</span>'}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm btn-siswa-card" data-id="${esc(s.id)}">Kartu</button>
            <button class="btn btn-ghost btn-sm btn-siswa-edit" data-id="${esc(s.id)}">Edit</button>
            <button class="btn btn-danger btn-sm btn-siswa-del" data-id="${esc(s.id)}">Hapus</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    $$('.btn-siswa-edit').forEach((b) => {
      b.onclick = () => {
        const s = state.siswaCache.find((x) => x.id === b.dataset.id);
        if (s) openSiswaModal(s);
      };
    });
    $$('.btn-siswa-card').forEach((b) => {
      b.onclick = () => {
        const s = state.siswaCache.find((x) => x.id === b.dataset.id);
        if (s) printBarcodeCards([s]);
      };
    });
    $$('.btn-siswa-del').forEach((b) => {
      b.onclick = () => {
        const s = state.siswaCache.find((x) => x.id === b.dataset.id);
        if (!s) return;
        confirmDialog('Hapus Data Siswa', `Hapus ${s.nama} (NIS ${s.nis}) dari daftar siswa? Riwayat absensi tidak ikut terhapus.`, 'Hapus', async () => {
          await api('deleteSiswa', { id: s.id });
          toast('Data siswa dihapus.', 'success');
          await loadSiswaList();
        }, true);
      };
    });
  }

  function openSiswaModal(s) {
    s = s || { nis: '', nisn: '', nama: '', kelas: (state.kelas[0] && state.kelas[0].nama_kelas) || '', jk: 'L', no_wa_ortu: '', barcode: '', aktif: 'YA' };
    openModal(s.id ? 'Edit Data Siswa' : 'Tambah Siswa Baru', `
      <form id="siswaForm" class="form-stack">
        <input type="hidden" id="sfId" value="${esc(s.id || '')}" />
        <div class="form-row-2">
          <label class="field"><span>NIS (wajib)</span><input id="sfNis" required class="input" value="${esc(s.nis)}" /></label>
          <label class="field"><span>NISN</span><input id="sfNisn" class="input" value="${esc(s.nisn)}" /></label>
        </div>
        <label class="field"><span>Nama Lengkap</span><input id="sfNama" required class="input" value="${esc(s.nama)}" /></label>
        <div class="form-row-2">
          <label class="field"><span>Kelas</span><select id="sfKelas" class="input">${kelasOptionsHtml(s.kelas, false)}</select></label>
          <label class="field"><span>Jenis Kelamin</span><select id="sfJk" class="input">
            <option value="L"${s.jk === 'L' ? ' selected' : ''}>Laki-laki (L)</option>
            <option value="P"${s.jk === 'P' ? ' selected' : ''}>Perempuan (P)</option>
          </select></label>
        </div>
        <label class="field"><span>Kode Barcode (kosongkan = otomatis NIS)</span><input id="sfBarcode" class="input" placeholder="Biasanya sama dengan NIS" value="${esc(s.barcode || '')}" /></label>
        <label class="field"><span>No. WA Orang Tua (opsional)</span><input id="sfWa" class="input" value="${esc(s.no_wa_ortu)}" placeholder="08xxxxxxxxxx" /></label>
        <label class="field"><span>Status</span><select id="sfAktif" class="input">
          <option value="YA"${String(s.aktif).toUpperCase() !== 'TIDAK' ? ' selected' : ''}>Aktif</option>
          <option value="TIDAK"${String(s.aktif).toUpperCase() === 'TIDAK' ? ' selected' : ''}>Nonaktif</option>
        </select></label>
      </form>
    `, `
      <button class="btn btn-ghost" id="sfCancel">Batal</button>
      <button class="btn btn-primary" id="sfSave">Simpan</button>
    `);

    // Auto-isi barcode = NIS jika belum diisi manual (untuk siswa baru)
    $('sfNis').addEventListener('input', () => {
      if (!$('sfId').value) $('sfBarcode').value = $('sfNis').value.trim();
    });

    $('sfCancel').onclick = closeModal;
    $('sfSave').onclick = async () => {
      const btn = $('sfSave');
      const payload = {
        id: $('sfId').value,
        nis: $('sfNis').value.trim(),
        nisn: $('sfNisn').value.trim(),
        nama: $('sfNama').value.trim(),
        kelas: $('sfKelas').value,
        jk: $('sfJk').value,
        barcode: $('sfBarcode').value.trim() || $('sfNis').value.trim(),
        no_wa_ortu: $('sfWa').value.trim(),
        aktif: $('sfAktif').value
      };
      setBtnLoading(btn, true);
      try {
        await api('saveSiswa', payload);
        closeModal();
        toast('Data siswa tersimpan.', 'success');
        await loadSiswaList();
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
  }

  // Parser CSV sederhana yang mendukung pemisah ';' atau ',' serta tanda kutip ganda
  function parseCsv(text) {
    const src = String(text || '').replace(/^\uFEFF/, '');
    const firstLine = (src.split(/\r?\n/)[0] || '');
    const delim = (firstLine.split(';').length > firstLine.split(',').length) ? ';' : ',';
    const rows = [];
    let cur = [''], inQ = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQ) {
        if (ch === '"') {
          if (src[i + 1] === '"') { cur[cur.length - 1] += '"'; i++; }
          else inQ = false;
        } else {
          cur[cur.length - 1] += ch;
        }
      } else {
        if (ch === '"') inQ = true;
        else if (ch === delim) cur.push('');
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && src[i + 1] === '\n') i++;
          rows.push(cur);
          cur = [''];
        } else {
          cur[cur.length - 1] += ch;
        }
      }
    }
    if (cur.length > 1 || cur[0] !== '') rows.push(cur);
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }

  function downloadSiswaTemplate() {
    const headers = ['nis', 'nisn', 'nama', 'kelas', 'jk', 'no_wa_ortu', 'barcode'];
    const sample = [
      ['1001', '0012345671', 'Ahmad Fauzi', '7A', 'L', '081234567890', '1001'],
      ['1002', '0012345672', 'Siti Aisyah', '7A', 'P', '081298765432', '1002']
    ];
    exportCsv('Template_Import_Siswa.csv', headers, sample);
  }

  function openImportCsvDialog() {
    $('csvFileInput').value = '';
    $('csvFileInput').click();
  }

  async function handleCsvFile(file) {
    if (!file) return;
    const text = await file.text();
    const rawRows = parseCsv(text);
    if (rawRows.length < 2) return toast('File CSV kosong atau tidak memiliki baris data.', 'error');

    const headerRow = rawRows[0].map((h) => String(h).trim().toLowerCase().replace(/\s+/g, '_'));
    const idx = (names) => {
      for (const n of names) { const i = headerRow.indexOf(n); if (i !== -1) return i; }
      return -1;
    };
    const iNis = idx(['nis']);
    const iNama = idx(['nama', 'nama_siswa', 'nama_lengkap']);
    const iKelas = idx(['kelas', 'nama_kelas']);
    const iNisn = idx(['nisn']);
    const iJk = idx(['jk', 'jenis_kelamin']);
    const iWa = idx(['no_wa_ortu', 'no_wa', 'wa_ortu', 'hp_ortu']);
    const iBarcode = idx(['barcode', 'kode_barcode']);

    if (iNis === -1 || iNama === -1 || iKelas === -1) {
      return toast('Header CSV harus memuat minimal: nis, nama, kelas. Gunakan Template CSV.', 'error');
    }

    const mapped = rawRows.slice(1).map((r) => ({
      nis: iNis >= 0 ? (r[iNis] || '').trim() : '',
      nisn: iNisn >= 0 ? (r[iNisn] || '').trim() : '',
      nama: iNama >= 0 ? (r[iNama] || '').trim() : '',
      kelas: iKelas >= 0 ? (r[iKelas] || '').trim() : '',
      jk: iJk >= 0 ? (r[iJk] || 'L').trim().toUpperCase() : 'L',
      no_wa_ortu: iWa >= 0 ? (r[iWa] || '').trim() : '',
      barcode: iBarcode >= 0 ? (r[iBarcode] || '').trim() : ''
    })).filter((r) => r.nis || r.nama);

    openModal('Konfirmasi Import Data Siswa', `
      <p style="margin-top:0">Ditemukan <strong>${mapped.length}</strong> baris siswa dari file <code>${esc(file.name)}</code>.</p>
      <div class="table-wrap compact" style="max-height:220px;overflow-y:auto">
        <table class="table">
          <thead><tr><th>NIS</th><th>Nama</th><th>Kelas</th></tr></thead>
          <tbody>${mapped.slice(0, 25).map((m) => `<tr><td>${esc(m.nis)}</td><td>${esc(m.nama)}</td><td>${esc(m.kelas)}</td></tr>`).join('')}
          ${mapped.length > 25 ? `<tr><td colspan="3" class="muted">... dan ${mapped.length - 25} siswa lainnya</td></tr>` : ''}
          </tbody>
        </table>
      </div>
      <p class="muted small">Jika NIS sudah ada di spreadsheet, data siswa tersebut akan diperbarui (tidak duplikat).</p>
    `, `
      <button class="btn btn-ghost" id="impCancel">Batal</button>
      <button class="btn btn-primary" id="impGo">Import Sekarang</button>
    `);

    $('impCancel').onclick = closeModal;
    $('impGo').onclick = async () => {
      const btn = $('impGo');
      setBtnLoading(btn, true);
      try {
        const res = await api('importSiswa', { rows: mapped }, { timeout: 90000 });
        closeModal();
        toast(`Import selesai: ${res.inserted} baru, ${res.updated} diperbarui, ${res.skipped} dilewati.`, 'success');
        if (res.errors && res.errors.length) console.warn('Import errors:', res.errors);
        await loadSiswaList();
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
  }

  function openPrintCardsDialog() {
    openModal('Cetak Kartu Barcode Siswa', `
      <div class="form-stack">
        <label class="field"><span>Pilih Kelas</span>
          <select id="pkKelas" class="input">${kelasOptionsHtml('', true, 'Semua Kelas')}</select>
        </label>
        <p class="muted small">Kartu ukuran standar ID Card (85,6 × 54 mm) dengan barcode Code 128 berisi kode NIS/barcode siswa. Gunakan kertas kartu atau kertas A4 (potong sesuai garis).</p>
      </div>
    `, `
      <button class="btn btn-ghost" id="pkCancel">Batal</button>
      <button class="btn btn-primary" id="pkPrint">Cetak Kartu</button>
    `, true);
    $('pkCancel').onclick = closeModal;
    $('pkPrint').onclick = async () => {
      const btn = $('pkPrint');
      setBtnLoading(btn, true);
      try {
        const kelas = $('pkKelas').value;
        const res = await api('listSiswa', { kelas: kelas });
        const list = (res.siswa || []).filter((s) => String(s.aktif).toUpperCase() !== 'TIDAK');
        if (!list.length) { toast('Tidak ada siswa aktif untuk dicetak.', 'error'); return; }
        closeModal();
        printBarcodeCards(list);
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
  }

  function printBarcodeCards(siswaList) {
    const s = state.settings || {};
    const area = $('printCardsArea');
    area.innerHTML = '';
    siswaList.forEach((st, idx) => {
      const div = document.createElement('div');
      div.className = 'card-barcode';
      div.style.position = 'relative';
      div.innerHTML = `
        <div class="card-school">${esc(s.nama_sekolah || 'SMP NEGERI')}</div>
        <div class="card-title">KARTU PELAJAR &bull; KARTU ABSENSI</div>
        <div class="card-name">${esc(st.nama)}</div>
        <div class="card-meta">NIS: <strong>${esc(st.nis)}</strong> &nbsp;|&nbsp; Kelas: <strong>${esc(st.kelas)}</strong>${st.nisn ? ' &nbsp;|&nbsp; NISN: ' + esc(st.nisn) : ''}</div>
        <svg id="bcSvg_${idx}" style="display:block;width:100%;height:18mm;margin-top:1mm"></svg>
      `;
      area.appendChild(div);
      const svg = div.querySelector('svg');
      try {
        if (typeof window.JsBarcode === 'function') {
          window.JsBarcode(svg, String(st.barcode || st.nis), {
            format: 'CODE128',
            displayValue: true,
            height: 42,
            margin: 0,
            fontSize: 13,
            textMargin: 2,
            lineColor: '#000000',
            background: '#ffffff',
            width: 2
          });
        } else {
          throw new Error('JsBarcode belum dimuat');
        }
      } catch (e) {
        svg.outerHTML = `<div style="text-align:center;font-family:monospace;font-weight:bold;font-size:13pt;letter-spacing:3px;border:1px dashed #94a3b8;padding:3mm 0">|| | |||| ${esc(st.barcode || st.nis)} ||| |</div>`;
      }
    });

    const wrap = document.createElement('div');
    wrap.className = 'print-cards-wrap';
    while (area.firstChild) wrap.appendChild(area.firstChild);
    area.appendChild(wrap);
    area.style.display = 'block';
    // Sembunyikan konten lain saat mencetak kartu
    document.body.classList.add('printing-cards');
    const styleEl = document.createElement('style');
    styleEl.id = 'printCardsStyle';
    styleEl.textContent = '@media print { .print-only { display:none !important; } #printCardsArea { display:block !important; } @page { size: A4; margin: 10mm; } }';
    document.head.appendChild(styleEl);
    window.print();
    setTimeout(() => {
      document.body.classList.remove('printing-cards');
      const se = $('printCardsStyle');
      if (se) se.remove();
      area.innerHTML = '';
      area.style.display = '';
    }, 1500);
  }
  // ---------- AKUN GURU (ADMIN) ----------
  let guruCache = [];

  async function initGuruPage() {
    try { await refreshKelasMapel(); } catch (e) { toast(e.message, 'error'); }
    await loadGuruList();
  }

  async function loadGuruList() {
    $('guruBody').innerHTML = '<tr><td colspan="6" class="empty-cell">Memuat akun...</td></tr>';
    try {
      const res = await api('listUsers');
      guruCache = res.users || [];
      renderGuruTable();
    } catch (e) {
      $('guruBody').innerHTML = `<tr><td colspan="6" class="empty-cell">${esc(e.message)}</td></tr>`;
      toast(e.message, 'error');
    }
  }

  function renderGuruTable() {
    if (!guruCache.length) {
      $('guruBody').innerHTML = '<tr><td colspan="6" class="empty-cell">Belum ada akun.</td></tr>';
      return;
    }
    $('guruBody').innerHTML = guruCache.map((u) => {
      const aktif = String(u.aktif).toUpperCase() !== 'TIDAK';
      const role = String(u.role).toLowerCase() === 'admin' ? 'Admin' : 'Guru Mapel';
      return `
        <tr>
          <td><strong>${esc(u.nama)}</strong></td>
          <td><code>${esc(u.username)}</code></td>
          <td>${esc(u.mapel && u.mapel !== '-' ? u.mapel : '-')}</td>
          <td>${esc(role)}</td>
          <td>${aktif ? '<span class="badge badge-green">Aktif</span>' : '<span class="badge badge-gray">Nonaktif</span>'}</td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm btn-guru-edit" data-id="${esc(u.id)}">Edit</button>
              <button class="btn btn-danger btn-sm btn-guru-del" data-id="${esc(u.id)}">Hapus</button>
            </div>
          </td>
        </tr>`;
    }).join('');

    $$('.btn-guru-edit').forEach((b) => {
      b.onclick = () => {
        const u = guruCache.find((x) => x.id === b.dataset.id);
        if (u) openGuruModal(u);
      };
    });
    $$('.btn-guru-del').forEach((b) => {
      b.onclick = () => {
        const u = guruCache.find((x) => x.id === b.dataset.id);
        if (!u) return;
        confirmDialog('Hapus Akun', `Hapus akun ${u.nama} (@${u.username})?`, 'Hapus', async () => {
          await api('deleteUser', { id: u.id });
          toast('Akun dihapus.', 'success');
          await loadGuruList();
        }, true);
      };
    });
  }

  function openGuruModal(u) {
    u = u || { id: '', nama: '', username: '', mapel: (state.mapel[0] && state.mapel[0].nama_mapel) || '', role: 'guru', aktif: 'YA' };
    openModal(u.id ? 'Edit Akun Guru / Pengguna' : 'Tambah Akun Guru Mapel', `
      <form id="guruForm" class="form-stack">
        <input type="hidden" id="gfId" value="${esc(u.id)}" />
        <label class="field"><span>Nama Lengkap & Gelar</span><input id="gfNama" class="input" required value="${esc(u.nama)}" placeholder="Contoh: Ibu Sari, S.Pd." /></label>
        <div class="form-row-2">
          <label class="field"><span>Username</span><input id="gfUsername" class="input" required value="${esc(u.username)}" placeholder="sari.matematika" /></label>
          <label class="field"><span>Password ${u.id ? '(kosongkan jika tidak diganti)' : ''}</span><input id="gfPassword" type="password" class="input" ${u.id ? '' : 'required'} placeholder="Minimal 4 karakter" /></label>
        </div>
        <div class="form-row-2">
          <label class="field"><span>Mata Pelajaran</span><select id="gfMapel" class="input">${mapelOptionsHtml(u.mapel, true, 'Semua / Umum')}</select></label>
          <label class="field"><span>Role</span><select id="gfRole" class="input">
            <option value="guru"${String(u.role).toLowerCase() !== 'admin' ? ' selected' : ''}>Guru Mata Pelajaran</option>
            <option value="admin"${String(u.role).toLowerCase() === 'admin' ? ' selected' : ''}>Administrator</option>
          </select></label>
        </div>
        <label class="field"><span>Status Akun</span><select id="gfAktif" class="input">
          <option value="YA"${String(u.aktif).toUpperCase() !== 'TIDAK' ? ' selected' : ''}>Aktif</option>
          <option value="TIDAK"${String(u.aktif).toUpperCase() === 'TIDAK' ? ' selected' : ''}>Nonaktif</option>
        </select></label>
        <p class="muted small">Guru yang login dengan akun ini otomatis tercatat sebagai guru penginput pada setiap baris absensi.</p>
      </form>
    `, `
      <button class="btn btn-ghost" id="gfCancel">Batal</button>
      <button class="btn btn-primary" id="gfSave">Simpan Akun</button>
    `);

    $('gfCancel').onclick = closeModal;
    $('gfSave').onclick = async () => {
      const btn = $('gfSave');
      const payload = {
        id: $('gfId').value,
        nama: $('gfNama').value.trim(),
        username: $('gfUsername').value.trim(),
        password: $('gfPassword').value,
        mapel: $('gfMapel').value || '-',
        role: $('gfRole').value,
        aktif: $('gfAktif').value
      };
      setBtnLoading(btn, true);
      try {
        await api('saveUser', payload);
        closeModal();
        toast('Akun tersimpan.', 'success');
        await loadGuruList();
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
  }

  function openChangeOwnPassModal() {
    openModal('Ganti Password Saya', `
      <form id="ownPassForm" class="form-stack">
        <label class="field"><span>Password Lama</span><input type="password" id="opOld" class="input" required /></label>
        <label class="field"><span>Password Baru (min. 4 karakter)</span><input type="password" id="opNew" class="input" required minlength="4" /></label>
        <label class="field"><span>Ulangi Password Baru</span><input type="password" id="opNew2" class="input" required minlength="4" /></label>
      </form>
    `, `
      <button class="btn btn-ghost" id="opCancel">Batal</button>
      <button class="btn btn-primary" id="opSave">Simpan Password</button>
    `, true);
    $('opCancel').onclick = closeModal;
    $('opSave').onclick = async () => {
      const n1 = $('opNew').value, n2 = $('opNew2').value;
      if (n1.length < 4) return toast('Password baru minimal 4 karakter.', 'error');
      if (n1 !== n2) return toast('Konfirmasi password baru tidak sama.', 'error');
      const btn = $('opSave');
      setBtnLoading(btn, true);
      try {
        await api('changePassword', { old_password: $('opOld').value, new_password: n1 });
        closeModal();
        toast('Password berhasil diganti.', 'success');
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
  }

  // ---------- KELAS & MAPEL (ADMIN) ----------
  async function initMasterPage() {
    await loadKelasList();
    await loadMapelList();
  }

  async function loadKelasList() {
    try {
      const res = await api('listKelas');
      state.kelas = (res.kelas || []);
      $('kelasBody').innerHTML = state.kelas.length ? state.kelas.map((k) => `
        <tr>
          <td><strong>${esc(k.nama_kelas)}</strong></td>
          <td>${esc(k.wali_kelas || '-')}</td>
          <td>${String(k.aktif).toUpperCase() !== 'TIDAK' ? '<span class="badge badge-green">Aktif</span>' : '<span class="badge badge-gray">Nonaktif</span>'}</td>
          <td>
            <button class="btn btn-ghost btn-sm k-edit" data-id="${esc(k.id)}">Edit</button>
            <button class="btn btn-danger btn-sm k-del" data-id="${esc(k.id)}">Hapus</button>
          </td>
        </tr>`).join('') : '<tr><td colspan="4" class="empty-cell">Belum ada kelas.</td></tr>';

      $$('.k-edit').forEach((b) => {
        b.onclick = () => {
          const k = state.kelas.find((x) => x.id === b.dataset.id);
          if (!k) return;
          $('kelasId').value = k.id;
          $('kelasNama').value = k.nama_kelas;
          $('kelasWali').value = k.wali_kelas || '';
          $('btnKelasCancel').classList.remove('hidden');
        };
      });
      $$('.k-del').forEach((b) => {
        b.onclick = () => {
          const k = state.kelas.find((x) => x.id === b.dataset.id);
          confirmDialog('Hapus Kelas', `Hapus kelas ${k ? k.nama_kelas : ''}?`, 'Hapus', async () => {
            await api('deleteKelas', { id: b.dataset.id });
            await loadKelasList();
          }, true);
        };
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  async function loadMapelList() {
    try {
      const res = await api('listMapel');
      state.mapel = (res.mapel || []);
      $('mapelBody').innerHTML = state.mapel.length ? state.mapel.map((m) => `
        <tr>
          <td><strong>${esc(m.nama_mapel)}</strong></td>
          <td>${String(m.aktif).toUpperCase() !== 'TIDAK' ? '<span class="badge badge-green">Aktif</span>' : '<span class="badge badge-gray">Nonaktif</span>'}</td>
          <td>
            <button class="btn btn-ghost btn-sm m-edit" data-id="${esc(m.id)}">Edit</button>
            <button class="btn btn-danger btn-sm m-del" data-id="${esc(m.id)}">Hapus</button>
          </td>
        </tr>`).join('') : '<tr><td colspan="3" class="empty-cell">Belum ada mapel.</td></tr>';

      $$('.m-edit').forEach((b) => {
        b.onclick = () => {
          const m = state.mapel.find((x) => x.id === b.dataset.id);
          if (!m) return;
          $('mapelId').value = m.id;
          $('mapelNama').value = m.nama_mapel;
          $('btnMapelCancel').classList.remove('hidden');
        };
      });
      $$('.m-del').forEach((b) => {
        b.onclick = () => {
          const m = state.mapel.find((x) => x.id === b.dataset.id);
          confirmDialog('Hapus Mapel', `Hapus mapel ${m ? m.nama_mapel : ''}?`, 'Hapus', async () => {
            await api('deleteMapel', { id: b.dataset.id });
            await loadMapelList();
          }, true);
        };
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  // ---------- PENGATURAN (ADMIN) ----------
  function initPengaturanPage() {
    const s = state.settings || {};
    $('setNamaSekolah').value = s.nama_sekolah || '';
    $('setTahunAjaran').value = s.tahun_ajaran || '';
    $('setSemester').value = s.semester || 'Ganjil';
    $('setJamMasuk').value = s.jam_masuk || '07:00';
    $('setBatasTerlambat').value = s.batas_terlambat || '07:15';
    $('settingApiUrl').value = getApiUrl();
  }

  // ---------- NOTIFIKASI WHATSAPP ----------
  const WA_DEFAULT_TEMPLATES = {
    wa_template_terlambat: 'Yth. Orang Tua/Wali dari *{nama}* ({kelas}),\n\nBerdasarkan catatan kehadiran *{sekolah}*, putra/putri Bapak/Ibu tercatat *TERLAMBAT* pada:\nTanggal: {tanggal_indo}\nJam hadir: {jam} WIB (batas {batas_terlambat} WIB)\nKeterangan: {mapel}\n\nMohon perhatian dan bimbingannya agar hadir tepat waktu. Terima kasih.\n\nSalam,\n{sekolah}',
    wa_template_alpa: 'Yth. Orang Tua/Wali dari *{nama}* ({kelas}),\n\nBerdasarkan catatan kehadiran *{sekolah}*, putra/putri Bapak/Ibu tercatat *TIDAK HADIR (ALPA)* tanpa keterangan pada:\nTanggal: {tanggal_indo}\nMapel/Sesi: {mapel}\nJam pencatatan: {jam} WIB\n\nMohon konfirmasi kepada pihak sekolah/wali kelas apabila ada halangan. Terima kasih.\n\nSalam,\n{sekolah}',
    wa_template_lain: 'Yth. Orang Tua/Wali dari *{nama}* ({kelas}),\n\nPutra/putri Bapak/Ibu tercatat *{status}* pada {tanggal_indo} ({mapel}, pukul {jam} WIB) di {sekolah}.\n\nTerima kasih atas perhatiannya.\nSalam,\n{sekolah}'
  };

  function formatTanggalIndoJs(iso) {
    if (!iso) return '';
    const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return String(iso);
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return `${days[d.getDay()]}, ${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
  }

  function renderWaTemplateJs(tpl, ctx) {
    return String(tpl == null ? '' : tpl).replace(/\{([a-z_]+)\}/gi, (match, key) => {
      const k = String(key).toLowerCase();
      return Object.prototype.hasOwnProperty.call(ctx, k) ? String(ctx[k] == null ? '' : ctx[k]) : match;
    });
  }

  function buildWaCtxJs(row, settings) {
    const s = settings || state.settings || {};
    const tg = row.tanggal || todayISO();
    return {
      nama: row.nama_siswa || row.nama || '-',
      nis: row.nis || '-',
      kelas: row.kelas || '-',
      status: row.status || '-',
      mapel: row.mapel || '-',
      tanggal: tg,
      tanggal_indo: formatTanggalIndoJs(tg),
      jam: row.jam || '07:00:00',
      batas_terlambat: s.batas_terlambat || '07:15',
      sekolah: s.nama_sekolah || 'SMP Negeri',
      tahun_ajaran: s.tahun_ajaran || '',
      semester: s.semester || '',
      guru: (state.user && (state.user.nama || state.user.username)) || row.guru_nama || '',
      keterangan: row.keterangan || '-',
      no_wa: row.no_wa_ortu || ''
    };
  }

  function currentWaTemplateFor(status) {
    const st = String(status || '').toLowerCase();
    if (st === 'terlambat') {
      return ($('waTplTerlambat') && $('waTplTerlambat').value.trim())
        || state.settings.wa_template_terlambat || WA_DEFAULT_TEMPLATES.wa_template_terlambat;
    }
    if (st === 'alpa') {
      return ($('waTplAlpa') && $('waTplAlpa').value.trim())
        || state.settings.wa_template_alpa || WA_DEFAULT_TEMPLATES.wa_template_alpa;
    }
    return ($('waTplLain') && $('waTplLain').value.trim())
      || state.settings.wa_template_lain || WA_DEFAULT_TEMPLATES.wa_template_lain;
  }

  function waScanNoteHtml(wa) {
    if (!wa) return '';
    const st = String(wa.wa_status || '').toLowerCase();
    if (wa.sent) {
      return `<div class="small" style="margin-top:4px;color:#166534;font-weight:600">✔ WhatsApp otomatis terkirim ke orang tua (${esc(wa.phone || '')}).</div>`;
    }
    if (st === 'gagal') {
      return `<div class="small" style="margin-top:4px;color:#991b1b;font-weight:600">⚠ WA gagal dikirim: ${esc(wa.wa_info || wa.note || '')}<br/>Kirim ulang lewat tombol "WA / Ulangi" di menu Data Absensi atau halaman Notifikasi WA.</div>`;
    }
    if (st === 'tanpa nomor') {
      return `<div class="small" style="margin-top:4px;color:#92400e;font-weight:600">⚠ WA otomatis tidak dikirim: nomor WhatsApp orang tua kosong / tidak valid. Lengkapi di Data Siswa atau kirim manual lewat Data Absensi.</div>`;
    }
    if (wa.note && wa.skipped && String(wa.note).indexOf('sudah terkirim') !== -1) {
      return `<div class="small muted" style="margin-top:4px">ℹ ${esc(wa.note)}</div>`;
    }
    return '';
  }

  function updateWaProviderFields() {
    const prov = ($('waProvider') && $('waProvider').value) || 'fonnte';
    const showToken = prov === 'fonnte' || prov === 'wablas' || prov === 'webhook';
    $('waTokenGroup').classList.toggle('hidden', !showToken);
    $('waWebhookGroup').classList.toggle('hidden', prov !== 'webhook');
    $('waMetaGroup').classList.toggle('hidden', prov !== 'meta');

    const labelMap = {
      fonnte: 'API Token Fonnte',
      wablas: 'API Token Wablas (format: token.secret)',
      webhook: 'API Key / Token Webhook (opsional)'
    };
    $('waTokenLabel').textContent = labelMap[prov] || 'API Token';
    const tokSet = state.settings && state.settings.wa_token_set === 'YA';
    $('waTokenHint').textContent = tokSet
      ? '✔ Token sudah tersimpan aman di Script Properties. Kosongkan kolom di atas jika tidak ingin mengganti.'
      : 'Belum ada token tersimpan.';
    $('waToken').placeholder = tokSet ? 'Token tersimpan — isi hanya jika ingin mengganti' : 'Tempel API Token di sini...';

    const metaSet = state.settings && state.settings.wa_meta_token_set === 'YA';
    $('waMetaTokenHint').textContent = metaSet
      ? '✔ Access Token Meta sudah tersimpan. Kosongkan jika tidak ingin mengganti.'
      : 'Belum ada Access Token tersimpan.';
    $('waMetaToken').placeholder = metaSet ? 'Token tersimpan — isi hanya jika ingin mengganti' : 'Tempel Permanent Access Token...';
  }

  function updateWaPreview() {
    const st = ($('waTestStatus') && $('waTestStatus').value) || 'Terlambat';
    const sample = {
      nama_siswa: 'Ahmad Fauzi',
      nis: '1001',
      kelas: '7A',
      status: st,
      mapel: st === 'Terlambat' ? 'Umum / Piket' : 'Matematika',
      tanggal: todayISO(),
      jam: st === 'Terlambat' ? '07:25:00' : '07:05:00',
      no_wa_ortu: ($('waTestPhone') && $('waTestPhone').value.trim()) || '081234567890'
    };
    const ctx = buildWaCtxJs(sample, state.settings);
    const txt = renderWaTemplateJs(currentWaTemplateFor(st), ctx);
    $('waPreviewBox').textContent = txt;
    return txt;
  }

  async function initWaPage() {
    try {
      const res = await api('getSettings');
      if (res.settings) state.settings = res.settings;
    } catch (e) {
      // gunakan settings dari sesi bila getSettings gagal
    }
    const s = state.settings || {};
    if ($('waSettingsForm')) {
      $('waAktif').checked = String(s.wa_aktif || '').toUpperCase() === 'YA';
      $('waProvider').value = s.wa_provider || 'fonnte';
      $('waToken').value = '';
      $('waMetaToken').value = '';
      $('waWebhookUrl').value = s.wa_webhook_url || '';
      $('waMetaPhoneId').value = s.wa_meta_phone_id || '';
      $('waMetaTemplateName').value = s.wa_meta_template_name || '';
      $('waMetaTemplateLang').value = s.wa_meta_template_lang || 'id';
      $('waMetaTemplateParams').value = s.wa_meta_template_params || '';
      const trig = String(s.wa_status_trigger || 'Terlambat,Alpa').toLowerCase().split(',').map((x) => x.trim());
      $('waTrigTerlambat').checked = trig.indexOf('terlambat') !== -1;
      $('waTrigAlpa').checked = trig.indexOf('alpa') !== -1;
      $('waTrigSakit').checked = trig.indexOf('sakit') !== -1;
      $('waTrigIzin').checked = trig.indexOf('izin') !== -1;
      $('waTplTerlambat').value = s.wa_template_terlambat || WA_DEFAULT_TEMPLATES.wa_template_terlambat;
      $('waTplAlpa').value = s.wa_template_alpa || WA_DEFAULT_TEMPLATES.wa_template_alpa;
      $('waTplLain').value = s.wa_template_lain || WA_DEFAULT_TEMPLATES.wa_template_lain;
    }
    updateWaProviderFields();
    updateWaPreview();

    if (!$('waLogDari').value) $('waLogDari').value = addDaysISO(todayISO(), -6);
    if (!$('waLogSampai').value) $('waLogSampai').value = todayISO();
    await loadWaLog();
  }

  function openWaSendModal(row, fromLog) {
    const st = row.status || 'Terlambat';
    const phoneDefault = row.no_wa || row.no_wa_ortu || '';
    const previewMsg = row.pesan && fromLog
      ? row.pesan
      : renderWaTemplateJs(currentWaTemplateFor(st), buildWaCtxJs(row, state.settings));

    openModal(
      'Kirim / Kirim Ulang WhatsApp ke Orang Tua',
      `<div class="form-stack">
        <div class="info-box small">
          <strong>${esc(row.nama_siswa || '-')}</strong> (NIS ${esc(row.nis || '-')}, Kelas ${esc(row.kelas || '-')})<br/>
          Status: ${statusBadge(st)} &nbsp;|&nbsp; ${esc(row.tanggal || '-')} ${esc(row.jam || '')} &nbsp;|&nbsp; ${esc(row.mapel || '-')}
          ${row.wa_status ? `<div style="margin-top:5px">Status WA saat ini: ${waBadgeHtml(row.wa_status, row.wa_info)}</div>` : ''}
        </div>
        <label class="field">
          <span>No. WhatsApp Orang Tua / Wali</span>
          <input type="text" id="waSendPhone" class="input" value="${esc(phoneDefault)}" placeholder="Contoh: 081234567890 atau 6281234567890" />
        </label>
        <label class="field">
          <span>Isi Pesan WhatsApp</span>
          <textarea id="waSendMessage" class="input textarea" rows="9">${esc(previewMsg)}</textarea>
        </label>
        <label class="check-line">
          <input type="checkbox" id="waSendSavePhone" checked />
          <span class="small">Simpan nomor HP ini ke data siswa (<code>no_wa_ortu</code>) agar lain kali otomatis terisi</span>
        </label>
        <div id="waSendResult" class="alert hidden"></div>
      </div>`,
      `<button class="btn btn-ghost" id="mCancelWa">Batal</button>
       <button class="btn btn-primary" id="mSendWa">Kirim WhatsApp</button>`,
      false
    );

    $('mCancelWa').onclick = closeModal;
    $('mSendWa').onclick = async () => {
      const btn = $('mSendWa');
      const box = $('waSendResult');
      const phone = $('waSendPhone').value.trim();
      const msg = $('waSendMessage').value;
      box.className = 'alert alert-warn';
      box.classList.remove('hidden');
      box.textContent = 'Mengirim pesan WhatsApp ke gateway...';
      setBtnLoading(btn, true, 'Mengirim...');
      try {
        const res = await api('sendWaAbsensi', {
          id: fromLog ? '' : (row.id || ''),
          nis: row.nis || '',
          nama_siswa: row.nama_siswa || '',
          kelas: row.kelas || '',
          status: st,
          mapel: row.mapel || '',
          tanggal: row.tanggal || todayISO(),
          jam: row.jam || '',
          no_wa: phone,
          message: msg,
          save_phone: $('waSendSavePhone').checked
        });
        box.className = 'alert alert-success';
        box.textContent = res.message || 'WA berhasil dikirim.';
        toast(res.message || 'WA terkirim.', 'success');
        setTimeout(() => {
          closeModal();
          if (state.currentPage === 'absensi') loadAbsensiList().catch(() => {});
          if (state.currentPage === 'wa') loadWaLog().catch(() => {});
        }, 1100);
      } catch (e) {
        box.className = 'alert alert-error';
        box.textContent = e.message || String(e);
        toast(e.message || String(e), 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
  }

  async function loadWaLog() {
    $('waLogBody').innerHTML = '<tr><td colspan="8" class="empty-cell">Memuat log pengiriman...</td></tr>';
    try {
      const res = await api('listWaLog', {
        dari: $('waLogDari').value,
        sampai: $('waLogSampai').value,
        hasil: $('waLogHasil').value,
        q: $('waLogCari').value.trim(),
        limit: 1000
      });
      const logs = res.logs || [];
      state.waLogCache = logs;
      $('waLogMeta').textContent = `Menampilkan ${logs.length} dari ${res.total || 0} log pengiriman WA.`;
      if (!logs.length) {
        $('waLogBody').innerHTML = '<tr><td colspan="8" class="empty-cell">Belum ada log pengiriman WhatsApp pada filter ini.</td></tr>';
        return;
      }
      $('waLogBody').innerHTML = logs.map((r) => {
        const hasilBadge = String(r.hasil).toUpperCase() === 'TERKIRIM'
          ? '<span class="badge badge-green">TERKIRIM</span>'
          : '<span class="badge badge-rose">GAGAL</span>';
        const jenisLabel = r.jenis === 'otomatis' ? 'Otomatis' : (r.jenis === 'uji' ? 'Uji Coba' : 'Manual');
        return `<tr>
          <td>${esc(r.timestamp)}<div class="small muted">oleh ${esc(r.dikirim_oleh || '-')}</div></td>
          <td><strong>${esc(r.nama_siswa || '-')}</strong><div class="small muted">${esc(r.nis || '')} ${r.kelas ? '• ' + esc(r.kelas) : ''}</div></td>
          <td>${statusBadge(r.status)}</td>
          <td>${esc(r.no_wa || '-')}</td>
          <td>${esc(jenisLabel)}</td>
          <td>${hasilBadge}</td>
          <td class="small">${esc(r.info || '')}<div class="muted" style="max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(r.pesan || '')}">${esc(r.pesan || '')}</div></td>
          <td><button class="btn btn-ghost btn-sm btn-wa-log-resend" data-id="${esc(r.id)}">Kirim Ulang</button></td>
        </tr>`;
      }).join('');

      $$('.btn-wa-log-resend', $('waLogBody')).forEach((btn) => {
        btn.onclick = () => {
          const log = (state.waLogCache || []).find((x) => x.id === btn.dataset.id);
          if (!log) return;
          openWaSendModal({
            nis: log.nis && log.nis !== '-' ? log.nis : '',
            nama_siswa: log.jenis === 'uji' ? log.nama_siswa : log.nama_siswa,
            kelas: log.kelas === '-' ? '' : log.kelas,
            status: log.status && log.status !== '-' ? log.status : 'Terlambat',
            tanggal: log.tanggal,
            no_wa: log.no_wa,
            pesan: log.pesan,
            wa_status: log.hasil === 'TERKIRIM' ? 'Terkirim' : 'Gagal',
            wa_info: log.info
          }, true);
        };
      });
    } catch (e) {
      $('waLogBody').innerHTML = `<tr><td colspan="8" class="empty-cell">${esc(e.message || e)}</td></tr>`;
      toast(e.message || String(e), 'error');
    }
  }

  function exportWaLogCsv() {
    const logs = state.waLogCache || [];
    if (!logs.length) return toast('Tidak ada log untuk diekspor.', 'error');
    const rows = logs.map((r) => [
      r.timestamp, r.nama_siswa, r.nis, r.kelas, r.status, r.no_wa, r.jenis, r.provider, r.hasil, r.info, r.dikirim_oleh, r.pesan
    ]);
    exportCsv(`Log_WA_${todayISO()}.csv`,
      ['Waktu Kirim', 'Nama Siswa', 'NIS', 'Kelas', 'Status', 'No WA', 'Jenis', 'Provider', 'Hasil', 'Info', 'Dikirim Oleh', 'Pesan'], rows);
  }

  // ---------- CONFIG MODAL ----------
  function openConfigModal() {
    $('configApiInput').value = getApiUrl();
    $('configStatus').className = 'alert hidden';
    $('configStatus').textContent = '';
    $('configModal').classList.remove('hidden');
  }
  function closeConfigModal() {
    $('configModal').classList.add('hidden');
  }

  async function testApiConnection(url) {
    url = String(url || '').trim();
    if (!url) throw new Error('URL masih kosong.');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'ping' }),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      const txt = await res.text();
      const j = JSON.parse(txt);
      if (!j.ok) throw new Error(j.error || 'Server menolak ping.');
      return 'Koneksi berhasil! Server merespon pada ' + (j.time || 'sekarang') + '.';
    } catch (e) {
      clearTimeout(timer);
      if (e.name === 'AbortError') throw new Error('Timeout menghubungi URL tersebut.');
      throw e;
    }
  }
  // ---------- LIVE CLOCK ----------
  function startClock() {
    const tick = () => {
      const now = new Date();
      $('liveClock').textContent = now.toLocaleTimeString('id-ID', { hour12: false });
      $('liveDate').textContent = now.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
    };
    tick();
    setInterval(tick, 1000);
  }

  // ---------- EVENT BINDINGS ----------
  function bindEvents() {
    // Login
    $('togglePass').onclick = () => {
      const inp = $('loginPassword');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    };

    $('loginForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('btnLogin');
      const errBox = $('loginError');
      errBox.classList.add('hidden');
      const username = $('loginUsername').value.trim();
      const password = $('loginPassword').value;
      setBtnLoading(btn, true, 'Memeriksa akun...');
      try {
        const res = await api('login', { username: username, password: password });
        state.settings = res.settings || {};
        saveSession(res.token, res.user);
        $('loginPassword').value = '';
        showApp();
        toast('Selamat datang, ' + (res.user.nama || username) + '!', 'success');
      } catch (err) {
        errBox.textContent = err.message || String(err);
        errBox.classList.remove('hidden');
      } finally {
        setBtnLoading(btn, false);
      }
    };

    $('btnLogout').onclick = () => doLogout(false);
    $('btnChangeOwnPass').onclick = openChangeOwnPassModal;

    // Sidebar navigation
    $$('.nav-item').forEach((b) => {
      b.addEventListener('click', () => showPage(b.dataset.page));
    });
    $$('[data-goto]').forEach((b) => b.addEventListener('click', () => showPage(b.dataset.goto)));

    $('btnMobileMenu').onclick = () => {
      const sb = $('sidebar');
      sb.classList.toggle('open');
      $('sidebarBackdrop').classList.toggle('hidden', !sb.classList.contains('open'));
    };
    $('sidebarBackdrop').onclick = closeMobileSidebar;

    // Modal generic
    $('modalClose').onclick = closeModal;
    $('modalOverlay').addEventListener('click', (e) => { if (e.target === $('modalOverlay')) closeModal(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeModal(); closeConfigModal(); }
    });

    // Config modal & banner
    $('btnOpenConfig').onclick = openConfigModal;
    $('btnOpenConfig2').onclick = openConfigModal;
    $('configClose').onclick = closeConfigModal;
    $('configModal').addEventListener('click', (e) => { if (e.target === $('configModal')) closeConfigModal(); });

    $('configSaveBtn').onclick = () => {
      saveApiUrl($('configApiInput').value.trim());
      closeConfigModal();
      toast('URL API disimpan.', 'success');
    };
    $('configTestBtn').onclick = async () => {
      const box = $('configStatus');
      box.className = 'alert alert-warn';
      box.textContent = 'Menghubungi server...';
      box.classList.remove('hidden');
      try {
        const msg = await testApiConnection($('configApiInput').value);
        box.className = 'alert alert-success';
        box.textContent = msg;
      } catch (e) {
        box.className = 'alert alert-error';
        box.textContent = 'Gagal: ' + (e.message || String(e));
      }
    };

    // Scan events
    $('modeCameraBtn').onclick = () => setScanMode('camera');
    $('modeManualBtn').onclick = () => setScanMode('manual');
    $('btnStartCamera').onclick = () => startCamera();
    $('btnStopCamera').onclick = () => stopCamera();
    $('cameraSelect').onchange = async () => {
      if (state.camera.active) {
        stopCamera();
        setTimeout(() => startCamera(), 300);
      }
    };
    $('btnSubmitManual').onclick = () => {
      submitScanCode($('manualBarcode').value, 'manual');
      $('manualBarcode').value = '';
      $('manualBarcode').focus();
    };
    $('manualBarcode').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitScanCode($('manualBarcode').value, 'scanner');
        $('manualBarcode').value = '';
      }
    });
    $('btnClearScanLog').onclick = () => {
      state.scanLog = [];
      renderScanLog();
    };

    // Data Absensi
    $('btnLoadAbsensi').onclick = loadAbsensiList;
    $('filterCari').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadAbsensiList(); });
    $('btnExportAbsensi').onclick = () => {
      if (!state.absensiCache.length) return toast('Tidak ada data untuk diekspor.', 'error');
      const rows = state.absensiCache.map((r) => [
        r.tanggal, r.jam, r.nis, r.nama_siswa, r.kelas, r.status, r.mapel, r.guru_nama, r.keterangan || '', r.metode || '',
        r.no_wa_ortu || '', r.wa_status || '', r.wa_sent_at || ''
      ]);
      exportCsv(`Absensi_${$('filterDari').value}_${$('filterSampai').value}.csv`,
        ['Tanggal', 'Jam', 'NIS', 'Nama Siswa', 'Kelas', 'Status', 'Mapel', 'Guru', 'Keterangan', 'Metode', 'No WA Ortu', 'Status WA', 'Waktu Kirim WA'], rows);
    };
    $('btnPrintAbsensi').onclick = printAbsensi;

    // Laporan
    $('btnLoadRekap').onclick = loadRekap;
    $('btnExportRekap').onclick = exportRekapCsv;
    $('btnPrintRekap').onclick = printRekap;

    // Siswa
    $('btnAddSiswa').onclick = () => openSiswaModal(null);
    $('btnLoadSiswa').onclick = loadSiswaList;
    $('siswaSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadSiswaList(); });
    $('siswaFilterKelas').onchange = loadSiswaList;
    $('btnExportSiswa').onclick = () => {
      if (!state.siswaCache.length) return toast('Tidak ada data siswa untuk diekspor.', 'error');
      const rows = state.siswaCache.map((s) => [s.nis, s.nisn, s.nama, s.kelas, s.jk, s.no_wa_ortu, s.barcode, s.aktif]);
      exportCsv('Data_Siswa.csv', ['nis', 'nisn', 'nama', 'kelas', 'jk', 'no_wa_ortu', 'barcode', 'aktif'], rows);
    };
    $('btnDownloadSiswaTemplate').onclick = downloadSiswaTemplate;
    $('btnImportCsv').onclick = openImportCsvDialog;
    $('csvFileInput').onchange = (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) handleCsvFile(f);
    };
    $('btnPrintKartuMassal').onclick = openPrintCardsDialog;

    // Guru
    $('btnAddGuru').onclick = () => openGuruModal(null);

    // Kelas & Mapel forms
    $('kelasForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('saveKelas', { id: $('kelasId').value, nama_kelas: $('kelasNama').value.trim(), wali_kelas: $('kelasWali').value.trim(), aktif: 'YA' });
        $('kelasId').value = ''; $('kelasNama').value = ''; $('kelasWali').value = '';
        $('btnKelasCancel').classList.add('hidden');
        toast('Kelas tersimpan.', 'success');
        await loadKelasList();
      } catch (err) { toast(err.message, 'error'); }
    };
    $('btnKelasCancel').onclick = () => {
      $('kelasId').value = ''; $('kelasNama').value = ''; $('kelasWali').value = '';
      $('btnKelasCancel').classList.add('hidden');
    };

    $('mapelForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('saveMapel', { id: $('mapelId').value, nama_mapel: $('mapelNama').value.trim(), aktif: 'YA' });
        $('mapelId').value = ''; $('mapelNama').value = '';
        $('btnMapelCancel').classList.add('hidden');
        toast('Mapel tersimpan.', 'success');
        await loadMapelList();
      } catch (err) { toast(err.message, 'error'); }
    };
    $('btnMapelCancel').onclick = () => {
      $('mapelId').value = ''; $('mapelNama').value = '';
      $('btnMapelCancel').classList.add('hidden');
    };

    // Pengaturan
    $('settingsForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('saveSettings', {
          settings: {
            nama_sekolah: $('setNamaSekolah').value.trim(),
            tahun_ajaran: $('setTahunAjaran').value.trim(),
            semester: $('setSemester').value,
            jam_masuk: $('setJamMasuk').value,
            batas_terlambat: $('setBatasTerlambat').value
          }
        });
        state.settings = res.settings || state.settings;
        applySettingsToUi();
        toast('Pengaturan sekolah disimpan.', 'success');
      } catch (err) { toast(err.message, 'error'); }
    };
    $('btnSaveApiUrl').onclick = () => {
      saveApiUrl($('settingApiUrl').value.trim());
      toast('URL API disimpan.', 'success');
    };
    $('btnTestApi').onclick = async () => {
      const box = $('apiTestResult');
      box.className = 'alert alert-warn';
      box.textContent = 'Menguji koneksi...';
      box.classList.remove('hidden');
      try {
        const msg = await testApiConnection($('settingApiUrl').value);
        box.className = 'alert alert-success';
        box.textContent = msg;
      } catch (e) {
        box.className = 'alert alert-error';
        box.textContent = 'Gagal: ' + (e.message || String(e));
      }
    };

    // Notifikasi WhatsApp
    $('waSettingsForm').onsubmit = async (e) => {
      e.preventDefault();
      if (!isAdmin()) return toast('Hanya admin yang dapat mengubah pengaturan gateway WA.', 'error');
      const trigs = [];
      if ($('waTrigTerlambat').checked) trigs.push('Terlambat');
      if ($('waTrigAlpa').checked) trigs.push('Alpa');
      if ($('waTrigSakit').checked) trigs.push('Sakit');
      if ($('waTrigIzin').checked) trigs.push('Izin');
      const settings = {
        wa_aktif: $('waAktif').checked ? 'YA' : 'TIDAK',
        wa_provider: $('waProvider').value,
        wa_status_trigger: trigs.length ? trigs.join(',') : '-',
        wa_webhook_url: $('waWebhookUrl').value.trim(),
        wa_meta_phone_id: $('waMetaPhoneId').value.trim(),
        wa_meta_template_name: $('waMetaTemplateName').value.trim(),
        wa_meta_template_lang: $('waMetaTemplateLang').value.trim() || 'id',
        wa_meta_template_params: $('waMetaTemplateParams').value.trim(),
        wa_template_terlambat: $('waTplTerlambat').value,
        wa_template_alpa: $('waTplAlpa').value,
        wa_template_lain: $('waTplLain').value
      };
      const tok = $('waToken').value.trim();
      if (tok) settings.wa_token = tok;
      const mTok = $('waMetaToken').value.trim();
      if (mTok) settings.wa_meta_token = mTok;

      const btn = $('btnSaveWaSettings');
      setBtnLoading(btn, true, 'Menyimpan...');
      try {
        const res = await api('saveSettings', { settings: settings });
        state.settings = res.settings || state.settings;
        $('waToken').value = '';
        $('waMetaToken').value = '';
        updateWaProviderFields();
        toast('Pengaturan Notifikasi WA berhasil disimpan.', 'success');
      } catch (err) {
        toast(err.message || String(err), 'error');
      } finally {
        setBtnLoading(btn, false);
      }
    };
    $('waProvider').onchange = () => { updateWaProviderFields(); };
    $('waTestStatus').onchange = () => updateWaPreview();
    ['waTplTerlambat', 'waTplAlpa', 'waTplLain'].forEach((id) => {
      $(id).addEventListener('input', () => updateWaPreview());
    });
    $('btnWaDefaultTpl').onclick = () => {
      $('waTplTerlambat').value = WA_DEFAULT_TEMPLATES.wa_template_terlambat;
      $('waTplAlpa').value = WA_DEFAULT_TEMPLATES.wa_template_alpa;
      $('waTplLain').value = WA_DEFAULT_TEMPLATES.wa_template_lain;
      updateWaPreview();
      toast('Template default dimuat. Klik Simpan Pengaturan WA untuk menyimpan permanen.', 'success');
    };
    $('btnRefreshWaPreview').onclick = () => { updateWaPreview(); toast('Pratinjau pesan diperbarui.'); };
    $('btnSendWaTest').onclick = async () => {
      const box = $('waTestResult');
      const phone = $('waTestPhone').value.trim();
      if (!phone) {
        box.className = 'alert alert-error';
        box.textContent = 'Isi nomor WhatsApp tujuan uji terlebih dahulu (contoh: 081234567890).';
        box.classList.remove('hidden');
        return;
      }
      const msg = updateWaPreview();
      box.className = 'alert alert-warn';
      box.textContent = 'Mengirim pesan uji ke ' + phone + '...';
      box.classList.remove('hidden');
      const btn = $('btnSendWaTest');
      setBtnLoading(btn, true, 'Mengirim...');
      try {
        const res = await api('sendWaTest', { phone: phone, status: $('waTestStatus').value, message: msg });
        box.className = 'alert alert-success';
        box.textContent = res.message || 'Pesan uji berhasil dikirim.';
        toast(res.message || 'Pesan uji terkirim.', 'success');
        await loadWaLog();
      } catch (err) {
        box.className = 'alert alert-error';
        box.textContent = err.message || String(err);
        toast(err.message || String(err), 'error');
        loadWaLog().catch(() => {});
      } finally {
        setBtnLoading(btn, false);
      }
    };
    $('btnLoadWaLog').onclick = loadWaLog;
    $('waLogCari').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadWaLog(); } });
    $('btnExportWaLog').onclick = exportWaLogCsv;

    // Resize chart saat window berubah
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.currentPage === 'dashboard' && !$('appView').classList.contains('hidden')) loadDashboard().catch(() => {});
      }, 250);
    });

    // Service worker untuk PWA (opsional, hanya jika dijalankan via http/https)
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  // ---------- BOOT ----------
  async function init() {
    updateConfigBanner();
    bindEvents();
    startClock();

    const s = restoreSession();
    if (s) {
      try {
        const res = await api('me');
        state.settings = res.settings || {};
        saveSession(state.token, res.user);
        showApp();
      } catch (e) {
        // token tidak valid / belum set URL -> tetap tampilkan layar login
        clearSession();
      }
    }

    // Isi dashboard dummy awal agar layar login tetap responsif
  }

  init();
})();