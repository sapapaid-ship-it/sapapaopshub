/**
 * SAPAPA Ops Hub -> Google Sheets Auto-Sync Script
 * Cara pasang:
 * 1. Buka Google Sheet: https://docs.google.com/spreadsheets/d/13NubTIRRRnQT1GC4HxYTPB6O77ELD0xRFu-a5GLuLkY/edit
 * 2. Klik menu Extensions -> Apps Script
 * 3. Hapus isi lama, tempel seluruh kode ini, lalu klik Save (ikon disket)
 * 4. Reload Google Sheet -> muncul menu baru "SAPAPA Sync" di bagian atas!
 */

const SAPAPA_API_URL = 'https://sapapaopshub.vercel.app/api/bot/sheets-export';
const SAPAPA_API_KEY = 'sapapa-bot-2b7d105efc6a4893';

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('SAPAPA Sync')
    .addItem('Tarik Data Terbaru Sekarang', 'syncSapapaNow')
    .addItem('Aktifkan Sync Otomatis Harian (23:00)', 'setupDailyTrigger')
    .addToUi();
}

function syncSapapaNow() {
  const res = UrlFetchApp.fetch(SAPAPA_API_URL, {
    method: 'get',
    headers: { 'x-api-key': SAPAPA_API_KEY },
    muteHttpExceptions: true,
  });

  if (res.getResponseCode() !== 200) {
    throw new Error('Gagal menarik data SAPAPA: ' + res.getContentText());
  }

  const json = JSON.parse(res.getContentText());
  if (!json.ok || !json.sheets) {
    throw new Error('Respons tidak valid: ' + res.getContentText());
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetNames = Object.keys(json.sheets);

  sheetNames.forEach(function (name) {
    const rows = json.sheets[name];
    if (!Array.isArray(rows) || rows.length === 0) return;

    let sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
    }
    sheet.clearContents();
    sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  });

  try {
    SpreadsheetApp.getUi().alert(
      'Sinkronisasi SAPAPA Ops Hub selesai! (' + json.synced_at + ')'
    );
  } catch (e) {
    // Abaikan jika dijalankan dari trigger background
  }
}

function setupDailyTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === 'syncSapapaNow') {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger('syncSapapaNow')
    .timeBased()
    .everyDays(1)
    .atHour(23)
    .create();

  SpreadsheetApp.getUi().alert(
    'Sync otomatis harian jam 23:00 WIB berhasil diaktifkan!'
  );
}
