'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CloudUpload,
  FileSpreadsheet,
  FolderArchive,
  Download,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  Code2,
  Save,
  HardDrive,
} from 'lucide-react';
import type {
  GoogleBackupConfig,
  GoogleBackupHistoryEntry,
} from '@/lib/google-backup';

function formatWibDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms + 7 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day}/${m}/${y} ${hh}:${mm} WIB`;
}

function buildAppsScriptCode(params: {
  origin: string;
  appName: string;
  tenantName: string;
  spreadsheetUrl: string;
  driveFolderUrl: string;
  keepDays: number;
}): string {
  const sheetIdMatch = params.spreadsheetUrl.match(/\/d\/([A-Za-z0-9_-]{10,})/);
  const folderIdMatch = params.driveFolderUrl.match(/\/folders\/([A-Za-z0-9_-]{10,})/);
  const sheetId = sheetIdMatch ? sheetIdMatch[1] : 'TEMPEL_ID_GOOGLE_SHEET_DISINI';
  const folderId = folderIdMatch ? folderIdMatch[1] : 'TEMPEL_ID_FOLDER_GOOGLE_DRIVE_DISINI';

  return `/**
 * ${params.appName} — AUTO BACKUP GOOGLE SHEETS & GOOGLE DRIVE (${params.tenantName})
 * 1. Tempel kode ini di https://script.google.com (atau dari Google Sheet -> Extensions -> Apps Script).
 * 2. Klik Deploy -> New deployment -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 3. Salin Web App URL (https://script.google.com/macros/s/.../exec) lalu tempel ke menu
 *    ${params.appName} -> Omnichannel & Sync -> Backup Sheets & Drive.
 */
const DEFAULT_SPREADSHEET_ID = '${sheetId}';
const DEFAULT_DRIVE_FOLDER_ID = '${folderId}';
const DEFAULT_KEEP_DAYS = ${params.keepDays || 30};
const APP_BASE_URL = '${params.origin}';
// Opsional: isi jika ingin jalankan sync langsung dari Trigger Apps Script (ambil dari env BOT_API_SECRET)
const BOT_API_SECRET = '';

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents || '{}');
    const result = writeSheetsAndArchiveDrive(data);
    return ContentService.createTextOutput(JSON.stringify(result))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Opsional: bisa dijadwalkan via Trigger Apps Script langsung tanpa menunggu cron server.
 */
function syncManualDariServer() {
  if (!BOT_API_SECRET) throw new Error('Isi BOT_API_SECRET terlebih dahulu untuk mode pull.');
  const res = UrlFetchApp.fetch(APP_BASE_URL + '/api/bot/sheets-export', {
    method: 'get',
    headers: { 'x-api-key': BOT_API_SECRET },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    throw new Error('Gagal tarik data (' + res.getResponseCode() + '): ' + res.getContentText());
  }
  const payload = JSON.parse(res.getContentText());
  return writeSheetsAndArchiveDrive(payload);
}

function writeSheetsAndArchiveDrive(payload) {
  const ssId = payload.spreadsheet_id || DEFAULT_SPREADSHEET_ID;
  const folderId = payload.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID;
  const keepDays = Number(payload.keep_days || DEFAULT_KEEP_DAYS || 30);
  const ss = ssId && !ssId.startsWith('TEMPEL_')
    ? SpreadsheetApp.openById(ssId)
    : SpreadsheetApp.getActiveSpreadsheet();

  const sheetsObj = payload.sheets || {};
  const tabNames = Object.keys(sheetsObj);
  if (tabNames.length === 0) {
    return { ok: false, error: 'Payload sheets kosong.' };
  }

  const TAB_COLORS = {
    'Ringkasan': '#0F172A',
    'Produk & Stok': '#059669',
    'Mapping SKU': '#0D9488',
    'Mutasi Stok': '#10B981',
    'Orders': '#4F46E5',
    'Detail Item Order': '#6366F1',
    'Resi Terkirim': '#0284C7',
    'Retur': '#E11D48',
    'Biaya Ads': '#D97706',
    'Host & Affiliate': '#B45309',
    'Kas': '#15803D',
    'Laba Rugi & Neraca': '#1E3A8A',
  };

  tabNames.forEach(function (name) {
    const rows = sheetsObj[name] || [];
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    sheet.clearContents();
    if (TAB_COLORS[name]) sheet.setTabColor(TAB_COLORS[name]);
    if (rows.length > 0 && rows[0].length > 0) {
      const colCount = rows[0].length;
      const normalized = rows.map(function (r) {
        const out = r.slice(0, colCount);
        while (out.length < colCount) out.push('');
        return out;
      });
      sheet.getRange(1, 1, normalized.length, colCount).setValues(normalized);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, colCount)
        .setBackground('#0F172A')
        .setFontColor('#FFFFFF')
        .setFontWeight('bold')
        .setVerticalAlignment('middle');
      sheet.setRowHeight(1, 34);
    }
  });
  SpreadsheetApp.flush();

  // Arsipkan salinan Excel (.xlsx) & JSON snapshot ke Google Drive folder seller
  let driveFileUrl = '';
  if (folderId && !folderId.startsWith('TEMPEL_')) {
    const rootFolder = DriveApp.getFolderById(folderId);
    const nowWib = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd_HHmm');
    const monthFolderName = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM');
    const it = rootFolder.getFoldersByName(monthFolderName);
    const monthFolder = it.hasNext() ? it.next() : rootFolder.createFolder(monthFolderName);

    // 1. Export Google Sheet menjadi file Excel .xlsx di Drive
    const exportUrl = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx';
    const token = ScriptApp.getOAuthToken();
    const xlsxResp = UrlFetchApp.fetch(exportUrl, {
      headers: { Authorization: 'Bearer ' + token },
    });
    const safeTenant = String(payload.tenant_name || 'Backup').replace(/[^A-Za-z0-9_-]/g, '_');
    const xlsxBlob = xlsxResp.getBlob().setName(safeTenant + '_Backup_' + nowWib + '.xlsx');
    const xlsxFile = monthFolder.createFile(xlsxBlob);
    driveFileUrl = xlsxFile.getUrl();

    // 2. Simpan juga file JSON ringan untuk arsip pemulihan cepat
    const jsonName = safeTenant + '_Snapshot_' + nowWib + '.json';
    monthFolder.createFile(jsonName, JSON.stringify(payload), MimeType.PLAIN_TEXT);

    // 3. Bersihkan arsip lama yang melewati batas retensi keepDays
    if (keepDays > 0) {
      const cutoffMs = Date.now() - keepDays * 86400 * 1000;
      const subFolders = rootFolder.getFolders();
      while (subFolders.hasNext()) {
        const f = subFolders.next();
        const files = f.getFiles();
        while (files.hasNext()) {
          const file = files.next();
          if (file.getDateCreated().getTime() < cutoffMs) {
            file.setTrashed(true);
          }
        }
      }
    }
  }

  return {
    ok: true,
    message: 'Google Sheet (' + tabNames.length + ' tab) & Arsip Google Drive berhasil diperbarui.',
    drive_file_url: driveFileUrl || ss.getUrl(),
  };
}`;
}

export default function GoogleBackupPanel() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [downloadingXlsx, setDownloadingXlsx] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [showScript, setShowScript] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const [meta, setMeta] = useState({
    origin: '',
    appName: 'SAPAOPSHUB',
    tenantName: 'Toko Anda',
    filePrefix: 'SAPAOPSHUB',
  });
  const [config, setConfig] = useState<GoogleBackupConfig | null>(null);
  const [history, setHistory] = useState<GoogleBackupHistoryEntry[]>([]);

  const [form, setForm] = useState({
    spreadsheet_url: '',
    drive_folder_url: '',
    apps_script_webhook_url: '',
    auto_cron_enabled: false,
    keep_days: 30,
  });

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/backup/google', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setConfig(json.config);
        setHistory(json.history || []);
        setMeta({
          origin: json.origin || window.location.origin,
          appName: json.app_name || 'SAPAOPSHUB',
          tenantName: json.tenant_name || 'Toko Anda',
          filePrefix: json.file_prefix || 'SAPAOPSHUB',
        });
        setForm({
          spreadsheet_url: json.config?.spreadsheet_url || '',
          drive_folder_url: json.config?.drive_folder_url || '',
          apps_script_webhook_url: json.config?.apps_script_webhook_url || '',
          auto_cron_enabled: Boolean(json.config?.auto_cron_enabled),
          keep_days: Number(json.config?.keep_days || 30),
        });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal memuat konfigurasi backup Google.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const appsScriptCode = useMemo(
    () =>
      buildAppsScriptCode({
        origin: meta.origin || (typeof window !== 'undefined' ? window.location.origin : ''),
        appName: meta.appName,
        tenantName: meta.tenantName,
        spreadsheetUrl: form.spreadsheet_url,
        driveFolderUrl: form.drive_folder_url,
        keepDays: form.keep_days,
      }),
    [meta, form.spreadsheet_url, form.drive_folder_url, form.keep_days]
  );

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/backup/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_config', ...form }),
      });
      const json = await res.json();
      if (json.ok) {
        setConfig(json.config);
        setFeedback({ type: 'success', text: json.message });
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan konfigurasi.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal terhubung ke server.' });
    } finally {
      setSaving(false);
    }
  }

  async function handlePushNow() {
    setPushing(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/backup/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'push_now' }),
      });
      const json = await res.json();
      if (json.config) setConfig(json.config);
      if (json.history) setHistory(json.history);
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
      } else {
        setFeedback({ type: 'error', text: json.message || json.error || 'Push backup gagal.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Terjadi kesalahan jaringan saat push backup.' });
    } finally {
      setPushing(false);
    }
  }

  async function handleDownloadExcel() {
    setDownloadingXlsx(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/bot/sheets-export', { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok || !json.sheets) {
        throw new Error(json.error || 'Gagal mengambil data backup.');
      }
      const XLSX = await import('xlsx');
      const wb = XLSX.utils.book_new();
      for (const [sheetName, rows] of Object.entries(json.sheets)) {
        const ws = XLSX.utils.aoa_to_sheet(rows as Array<Array<string | number>>);
        XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
      }
      const ymd = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      XLSX.writeFile(wb, `${meta.filePrefix}-Full-Backup-${ymd}.xlsx`);
      setFeedback({
        type: 'success',
        text: `Backup Excel 12 sheet (${meta.filePrefix}-Full-Backup-${ymd}.xlsx) berhasil diunduh.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal membuat file Excel backup.',
      });
    } finally {
      setDownloadingXlsx(false);
    }
  }

  function handleCopyScript() {
    navigator.clipboard?.writeText(appsScriptCode).catch(() => {});
    setCopiedScript(true);
    setTimeout(() => setCopiedScript(false), 1800);
  }

  if (loading) {
    return (
      <div className="py-12 text-center text-xs text-[#6B675E]">
        Memuat pengaturan Backup Google Sheets &amp; Drive…
      </div>
    );
  }

  const webhookReady = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(
    (config?.apps_script_webhook_url || '').trim()
  );

  return (
    <div className="space-y-5">
      {feedback && (
        <div
          role="alert"
          className={`p-3.5 rounded-2xl border text-xs sm:text-sm flex items-start gap-2.5 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Aksi Instan Backup (Download Lokal + Push ke Google Sheets & Drive) */}
      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-[#141413]" />
              <h2 className="text-sm font-bold text-[#141413]">
                Backup Data Otomatis ke Google Sheets &amp; Google Drive
              </h2>
            </div>
            <p className="text-xs text-[#6B675E] max-w-2xl">
              Seluruh 12 tabel operasional lengkap (Ringkasan, Produk &amp; Stok, Mapping SKU,
              Mutasi Stok, Orders, Detail Item Order, Resi Terkirim, Retur &amp; Paket Batal,
              Biaya Ads, Host, Arus Kas, dan Laba Rugi) dicadangkan langsung ke akun Google
              pribadi Anda — 100% milik toko Anda sendiri.
            </p>
          </div>
          {config?.last_backup_at && (
            <div className="text-right text-[11px] text-[#6B675E]">
              <p className="font-semibold text-[#141413]">
                Backup Terakhir: {formatWibDateTime(config.last_backup_at)}
              </p>
              <p
                className={
                  config.last_backup_status === 'success' ? 'text-emerald-700' : 'text-rose-700'
                }
              >
                {config.last_backup_status === 'success' ? 'Berhasil' : 'Gagal'}
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={pushing || !webhookReady}
            onClick={handlePushNow}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50 transition-colors"
            title={
              webhookReady
                ? 'Kirim seluruh 12 sheet ke Google Sheets + simpan arsip Excel & JSON ke Google Drive sekarang'
                : 'Simpan URL Google Apps Script Web App terlebih dahulu di bawah'
            }
          >
            {pushing ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CloudUpload className="w-3.5 h-3.5" />
            )}
            {pushing ? 'Menyinkronkan ke Sheets & Drive…' : 'Backup ke Google Sheets & Drive Sekarang'}
          </button>

          <button
            type="button"
            disabled={downloadingXlsx}
            onClick={handleDownloadExcel}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 hover:bg-emerald-100 text-xs font-semibold disabled:opacity-50 transition-colors"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            {downloadingXlsx ? 'Menyiapkan Excel…' : 'Download Backup Excel (.xlsx)'}
          </button>

          <a
            href="/api/backup/google?download=json"
            className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-white border border-[#E6E3DC] text-[#141413] hover:bg-[#F4F2ED] text-xs font-semibold transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            Download Full JSON Snapshot
          </a>

          {config?.spreadsheet_url && (
            <a
              href={config.spreadsheet_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white border border-[#E6E3DC] text-xs font-semibold text-[#524F48] hover:text-[#141413] transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Buka Google Sheet
            </a>
          )}

          {config?.drive_folder_url && (
            <a
              href={config.drive_folder_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white border border-[#E6E3DC] text-xs font-semibold text-[#524F48] hover:text-[#141413] transition-colors"
            >
              <FolderArchive className="w-3.5 h-3.5" />
              Buka Folder Drive
            </a>
          )}
        </div>
      </div>

      {/* Form Konfigurasi Google Sheet, Folder Drive & Apps Script Webhook */}
      <form
        onSubmit={handleSaveConfig}
        className="bg-white rounded-2xl border border-[#E6E3DC] p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#524F48]">
            Konfigurasi Tujuan Google Sheets &amp; Google Drive
          </h3>
          <span className="text-[11px] text-[#6B675E]">
            Gratis 100% — memakai Google Drive milik akun Gmail Anda
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
              URL Google Sheet Tujuan (Opsional tapi disarankan)
            </label>
            <input
              type="url"
              value={form.spreadsheet_url}
              onChange={(e) => setForm({ ...form, spreadsheet_url: e.target.value })}
              placeholder="https://docs.google.com/spreadsheets/d/1abc.../edit"
              className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
              URL Folder Google Drive Arsip (.xlsx &amp; .json)
            </label>
            <input
              type="url"
              value={form.drive_folder_url}
              onChange={(e) => setForm({ ...form, drive_folder_url: e.target.value })}
              placeholder="https://drive.google.com/drive/folders/1xyz..."
              className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
              URL Google Apps Script Web App * (untuk Push 1-Klik &amp; Auto-Backup 01:00 WIB)
            </label>
            <input
              type="url"
              value={form.apps_script_webhook_url}
              onChange={(e) => setForm({ ...form, apps_script_webhook_url: e.target.value })}
              placeholder="https://script.google.com/macros/s/AKfycb.../exec"
              className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
              Simpan Arsip Drive Selama (Hari)
            </label>
            <input
              type="number"
              min={7}
              max={365}
              value={form.keep_days}
              onChange={(e) => setForm({ ...form, keep_days: Number(e.target.value || 30) })}
              className="w-36 px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs tabular-nums"
            />
            <p className="text-[10px] text-[#6B675E] mt-1">
              File arsip lebih tua otomatis masuk Trash Drive agar kuota tetap lega.
            </p>
          </div>

          <div className="flex items-center gap-3 pt-4">
            <input
              id="auto-cron-google-backup"
              type="checkbox"
              checked={form.auto_cron_enabled}
              onChange={(e) => setForm({ ...form, auto_cron_enabled: e.target.checked })}
              className="w-4 h-4 rounded border-slate-300"
            />
            <label htmlFor="auto-cron-google-backup" className="text-xs text-[#141413] font-medium">
              Aktifkan <strong>Auto-Backup Otomatis setiap pukul 01:00 WIB</strong> (cron khusus
              terpisah dengan jatah penuh 60 detik, tidak bentrok Daily Report)
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#EFECE4]">
          <button
            type="button"
            onClick={() => setShowScript((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 hover:text-indigo-900"
          >
            <Code2 className="w-3.5 h-3.5" />
            {showScript
              ? 'Sembunyikan Panduan & Kode Google Apps Script'
              : 'Lihat Panduan Setup 3 Menit + Kode Google Apps Script (Siap Copy)'}
          </button>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Menyimpan…' : 'Simpan Konfigurasi Backup'}
          </button>
        </div>
      </form>

      {/* Template Google Apps Script Siap Copy */}
      {showScript && (
        <div className="bg-[#181715] text-stone-100 rounded-2xl p-5 space-y-3 border border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-white">
                Kode Google Apps Script (Otomatis Terisi ID Sheet &amp; Folder Drive Kamu)
              </h4>
              <p className="text-[11px] text-stone-400">
                1) Buat 1 Google Sheet kosong + 1 Folder Google Drive &nbsp;·&nbsp; 2) Buka Sheet →
                Extensions → Apps Script → Paste kode ini &nbsp;·&nbsp; 3) Deploy → New deployment →
                Web app (Who has access: <strong>Anyone</strong>) → Tempel URL-nya di atas.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyScript}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-white"
            >
              {copiedScript ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedScript ? 'Tersalin!' : 'Salin Kode'}
            </button>
          </div>
          <pre className="text-[11px] leading-relaxed font-mono bg-black/40 rounded-xl p-3.5 overflow-x-auto max-h-80 text-stone-200">
            {appsScriptCode}
          </pre>
        </div>
      )}

      {/* Riwayat Backup */}
      <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#EFECE4] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#524F48]" />
            <h3 className="text-xs font-bold text-[#141413]">
              Riwayat Backup Google Sheets &amp; Drive ({history.length})
            </h3>
          </div>
        </div>
        {history.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#6B675E]">
            Belum ada riwayat push backup ke Google Sheets &amp; Drive. Pasang URL Apps Script di
            atas lalu klik <strong>Backup ke Google Sheets &amp; Drive Sekarang</strong>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#FAF9F6] text-[#6B675E] border-b border-[#EFECE4]">
                  <th className="text-left py-2.5 px-4 font-semibold">Waktu WIB</th>
                  <th className="text-left py-2.5 px-3 font-semibold">Pemicu</th>
                  <th className="text-left py-2.5 px-3 font-semibold">Status</th>
                  <th className="text-left py-2.5 px-3 font-semibold">Ringkasan</th>
                  <th className="text-right py-2.5 px-4 font-semibold">Arsip Drive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2EFE8]">
                {history.map((h) => (
                  <tr key={h.id} className="hover:bg-[#FAF9F6]/60">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[#141413] whitespace-nowrap">
                      {formatWibDateTime(h.ran_at)}
                    </td>
                    <td className="py-2.5 px-3 text-[#524F48] whitespace-nowrap">
                      {h.trigger_source === 'cron_midnight' ? 'Auto 01:00 WIB' : h.triggered_by}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          h.status === 'success'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {h.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-[#524F48]">{h.message}</td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {h.drive_file_url ? (
                        <a
                          href={h.drive_file_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-indigo-700 hover:underline font-semibold"
                        >
                          Buka File <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        '-'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
