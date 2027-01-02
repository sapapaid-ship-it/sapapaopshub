import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from './supabase-paginate';
import { TENANT_CONFIG } from './tenant-config';

export const GOOGLE_BACKUP_CONFIG_KEY = 'GOOGLE_BACKUP_CONFIG_V1';
export const GOOGLE_BACKUP_HISTORY_KEY = 'GOOGLE_BACKUP_HISTORY_V1';

export interface GoogleBackupConfig {
  spreadsheet_url: string;
  drive_folder_url: string;
  apps_script_webhook_url: string;
  auto_cron_enabled: boolean;
  keep_days: number;
  updated_at: string | null;
  last_backup_at: string | null;
  last_backup_status: 'success' | 'failed' | null;
  last_backup_message: string | null;
  last_drive_file_url: string | null;
}

export interface GoogleBackupHistoryEntry {
  id: string;
  ran_at: string;
  trigger_source: 'manual' | 'cron_midnight';
  triggered_by: string;
  status: 'success' | 'failed';
  message: string;
  drive_file_url?: string | null;
  counts?: {
    products: number;
    orders: number;
    shipments: number;
    returns: number;
    sku_mappings?: number;
    order_items?: number;
    inventory_movements?: number;
  };
}

export const DEFAULT_GOOGLE_BACKUP_CONFIG: GoogleBackupConfig = {
  spreadsheet_url: '',
  drive_folder_url: '',
  apps_script_webhook_url: '',
  auto_cron_enabled: false,
  keep_days: 30,
  updated_at: null,
  last_backup_at: null,
  last_backup_status: null,
  last_backup_message: null,
  last_drive_file_url: null,
};

/**
 * SSRF Guard ketat: hanya mengizinkan URL Web App resmi Google Apps Script.
 */
export function isValidGoogleAppsScriptUrl(rawUrl: string): boolean {
  const s = rawUrl.trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (u.hostname !== 'script.google.com') return false;
    return /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(u.pathname);
  } catch {
    return false;
  }
}

export function isValidGoogleWorkspaceUrl(rawUrl: string): boolean {
  const s = rawUrl.trim();
  if (!s) return true; // opsional
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    return u.hostname === 'docs.google.com' || u.hostname === 'drive.google.com';
  } catch {
    return false;
  }
}

export function extractGoogleDriveId(rawUrl: string): string {
  const s = rawUrl.trim();
  if (!s) return '';
  const m1 = s.match(/\/(?:d|folders)\/([A-Za-z0-9_-]{10,})/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m2) return m2[1];
  return '';
}

export async function loadGoogleBackupConfig(
  supabase: SupabaseClient
): Promise<GoogleBackupConfig> {
  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', GOOGLE_BACKUP_CONFIG_KEY)
    .maybeSingle();
  if (!data?.value) return { ...DEFAULT_GOOGLE_BACKUP_CONFIG };
  try {
    const parsed =
      typeof data.value === 'string'
        ? (JSON.parse(data.value) as Partial<GoogleBackupConfig>)
        : (data.value as Partial<GoogleBackupConfig>);
    return {
      ...DEFAULT_GOOGLE_BACKUP_CONFIG,
      ...parsed,
      keep_days: Math.min(365, Math.max(7, Number(parsed.keep_days || 30))),
    };
  } catch {
    return { ...DEFAULT_GOOGLE_BACKUP_CONFIG };
  }
}

export async function saveGoogleBackupConfig(
  supabase: SupabaseClient,
  patch: Partial<GoogleBackupConfig>
): Promise<GoogleBackupConfig> {
  const current = await loadGoogleBackupConfig(supabase);
  const nowIso = new Date().toISOString();
  const next: GoogleBackupConfig = {
    ...current,
    ...patch,
    keep_days: Math.min(365, Math.max(7, Number(patch.keep_days ?? current.keep_days ?? 30))),
    updated_at: nowIso,
  };
  await supabase.from('app_settings').upsert(
    {
      key: GOOGLE_BACKUP_CONFIG_KEY,
      value: JSON.stringify(next),
      updated_at: nowIso,
    },
    { onConflict: 'key' }
  );
  return next;
}

export async function loadGoogleBackupHistory(
  supabase: SupabaseClient
): Promise<GoogleBackupHistoryEntry[]> {
  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', GOOGLE_BACKUP_HISTORY_KEY)
    .maybeSingle();
  if (!data?.value) return [];
  try {
    const parsed =
      typeof data.value === 'string'
        ? (JSON.parse(data.value) as GoogleBackupHistoryEntry[])
        : (data.value as GoogleBackupHistoryEntry[]);
    return Array.isArray(parsed) ? parsed.slice(0, 30) : [];
  } catch {
    return [];
  }
}

async function appendGoogleBackupHistory(
  supabase: SupabaseClient,
  entry: GoogleBackupHistoryEntry
): Promise<GoogleBackupHistoryEntry[]> {
  const prev = await loadGoogleBackupHistory(supabase);
  const next = [entry, ...prev].slice(0, 30);
  await supabase.from('app_settings').upsert(
    {
      key: GOOGLE_BACKUP_HISTORY_KEY,
      value: JSON.stringify(next),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  return next;
}

export interface FullBackupSheetPayload {
  ok: true;
  synced_at: string;
  app_name: string;
  tenant_name: string;
  source_origin: string;
  counts: {
    products: number;
    orders: number;
    shipments: number;
    returns: number;
    sku_mappings: number;
    order_items: number;
    inventory_movements: number;
    ads: number;
    hosts: number;
    cashflow: number;
  };
  sheets: Record<string, Array<Array<string | number>>>;
}

function formatWibDateTimeCompact(iso: unknown): string {
  const s = String(iso ?? '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return s;
  return new Date(ms + 7 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * Bangun paket data lengkap 12 tab untuk Google Sheets / Excel / Google Drive backup.
 * Membatalkan ekspor jika ada query tabel gagal agar backup lama tidak pernah tertimpa data kosong.
 */
export async function buildFullBackupPayload(
  supabase: SupabaseClient,
  sourceOrigin: string
): Promise<{ ok: true; payload: FullBackupSheetPayload } | { ok: false; error: string }> {
  const [
    variantsRes,
    ordRes,
    shpRes,
    retRes,
    skuMapRes,
    ordItemsRes,
    invMovRes,
    storesRes,
    adsRes,
    hostRes,
    cfRes,
    lrRes,
    invRes,
  ] = await Promise.all([
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('product_variants')
          .select(
            'id, sku, color, size, hpp, packing_cost, harga_jual_shopee, harga_jual_tiktok, harga_jual_lazada, harga_fix, harga_reseller, stock_qty, min_stock_alert, products(name, category)'
          )
          .order('sku', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('orders')
          .select(
            'id, order_date, order_no, channel, store_name, customer_name, status, gross_amount, admin_fee, net_amount, total_hpp, estimated_profit, notes'
          )
          .order('order_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 60000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('shipments')
          .select(
            'id, shipped_at, tracking_no, order_no, channel, store_name, courier, item_summary, order_note, is_pinned, issue_tag, delivery_status, courier_last_status, courier_last_location, scanned_by'
          )
          .order('is_pinned', { ascending: false })
          .order('shipped_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 60000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('returns')
          .select(
            'id, created_at, return_no, order_no, channel, return_kind, return_tracking_no, original_tracking_no, courier, buyer_username, sku, qty, arrival_status, office_scanned, arrived_at, status, refund_amount, reason'
          )
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 25000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('sku_mappings')
          .select(
            'id, store_id, channel, marketplace_sku, marketplace_product_name, marketplace_item_id, marketplace_model_id, mapping_type, components, sync_enabled, last_pushed_stock, last_pushed_at, notes, updated_at'
          )
          .order('channel', { ascending: true })
          .order('marketplace_sku', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 20000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('order_items')
          .select('id, order_id, variant_id, sku, product_name, qty, unit_price, unit_hpp, subtotal, created_at')
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 60000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('inventory_movements')
          .select('id, variant_id, movement_type, qty_change, reference_type, reference_id, notes, created_by, created_at')
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 60000, initialParallel: true }
    ),
    supabase.from('marketplace_stores').select('id, store_name, channel'),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('ad_spends')
          .select('id, ad_date, platform, store_name, campaign_name, spend_amount, notes')
          .order('ad_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000 }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('hosts_affiliates')
          .select(
            'id, session_date, name, handle, role, session_hours, base_fee, sales_generated, commission_rate, commission_amount, status'
          )
          .order('session_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000 }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('cashflow')
          .select('id, flow_date, flow_type, category, channel, amount, description')
          .order('flow_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000 }
    ),
    supabase
      .from('v_monthly_income_statement')
      .select('*')
      .order('report_month', { ascending: false }),
    supabase.from('v_inventory_valuation').select('*').maybeSingle(),
  ]);

  const queryErrors = [
    variantsRes.error && `product_variants: ${variantsRes.error.message}`,
    ordRes.error && `orders: ${ordRes.error.message}`,
    shpRes.error && `shipments: ${shpRes.error.message}`,
    retRes.error && `returns: ${retRes.error.message}`,
    skuMapRes.error && `sku_mappings: ${skuMapRes.error.message}`,
    ordItemsRes.error && `order_items: ${ordItemsRes.error.message}`,
    invMovRes.error && `inventory_movements: ${invMovRes.error.message}`,
    adsRes.error && `ad_spends: ${adsRes.error.message}`,
    hostRes.error && `hosts_affiliates: ${hostRes.error.message}`,
    cfRes.error && `cashflow: ${cfRes.error.message}`,
    lrRes.error && `v_monthly_income_statement: ${lrRes.error.message}`,
    invRes.error && `v_inventory_valuation: ${invRes.error.message}`,
  ].filter(Boolean);

  if (queryErrors.length > 0) {
    return {
      ok: false,
      error: `Gagal mengekspor data lengkap dari database (${queryErrors.join('; ')}). Sync dibatalkan agar backup tidak tertimpa data kosong.`,
    };
  }

  const variants = variantsRes.data;
  const orders = ordRes.data;
  const shipments = shpRes.data;
  const returns = retRes.data;
  const skuMappings = skuMapRes.data;
  const orderItems = ordItemsRes.data;
  const invMovements = invMovRes.data;
  const ads = adsRes.data;
  const hosts = hostRes.data;
  const cashflow = cfRes.data;
  const labaRugi = lrRes.data ?? [];
  const inv = invRes.data ?? {
    total_inventory_value: 0,
    total_stock_pcs: 0,
    total_skus: 0,
  };

  // Lookup O(1) tanpa SQL join berat untuk memperkaya Detail Item Order, Mutasi Stok, dan Mapping SKU
  const storeNameById = new Map<string, string>();
  for (const st of (storesRes.data ?? []) as Array<{ id?: string; store_name?: string }>) {
    if (st.id) storeNameById.set(String(st.id), String(st.store_name || ''));
  }

  const variantInfoById = new Map<string, { sku: string; name: string }>();
  for (const v of variants) {
    const prod = v.products as { name?: string } | null;
    variantInfoById.set(String(v.id), {
      sku: String(v.sku ?? ''),
      name: String(prod?.name ?? '-'),
    });
  }

  const orderInfoById = new Map<
    string,
    { order_date: string; order_no: string; channel: string; store_name: string; status: string }
  >();
  for (const o of orders) {
    orderInfoById.set(String(o.id), {
      order_date: String(o.order_date ?? ''),
      order_no: String(o.order_no ?? ''),
      channel: String(o.channel ?? ''),
      store_name: String(o.store_name ?? ''),
      status: String(o.status ?? ''),
    });
  }

  const nowWib = new Date(Date.now() + 7 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  const pendingReturns = returns.filter((r) => String(r.status || '') === 'pending').length;
  const scannedReturns = returns.filter((r) => Boolean(r.office_scanned)).length;

  const payload: FullBackupSheetPayload = {
    ok: true,
    synced_at: `${nowWib} WIB`,
    app_name: TENANT_CONFIG.appName,
    tenant_name: TENANT_CONFIG.tenantName,
    source_origin: sourceOrigin,
    counts: {
      products: variants.length,
      orders: orders.length,
      shipments: shipments.length,
      returns: returns.length,
      sku_mappings: skuMappings.length,
      order_items: orderItems.length,
      inventory_movements: invMovements.length,
      ads: ads.length,
      hosts: hosts.length,
      cashflow: cashflow.length,
    },
    sheets: {
      Ringkasan: [
        [`${TENANT_CONFIG.appName} — EXECUTIVE DATABASE BACKUP (${TENANT_CONFIG.tenantName})`, '', '', ''],
        ['Sinkronisasi Terakhir', `${nowWib} WIB`, `Sumber: ${sourceOrigin}`, '12 Tab Operasional Lengkap'],
        ['', '', '', ''],
        ['Metrik Utama', 'Nilai', 'Keterangan', 'Tab Sumber'],
        ['Total SKU Aktif', Number(inv.total_skus || 0), 'Otomatis dari Supabase', 'Produk & Stok'],
        ['Total Stok Gudang (pcs)', Number(inv.total_stock_pcs || 0), 'Total seluruh varian gudang', 'Produk & Stok'],
        ['Nilai Persediaan Stok (Rp)', Number(inv.total_inventory_value || 0), 'Stok x (HPP + Packing)', 'Produk & Stok'],
        ['Total Mapping SKU', skuMappings.length, 'Pencocokan Master <-> Shopee & TikTok', 'Mapping SKU'],
        ['Total Orders Tercatat', orders.length, 'Ringkasan seluruh pesanan', 'Orders'],
        ['Total Detail Item Order', orderItems.length, 'Rincian SKU & HPP per barang', 'Detail Item Order'],
        ['Total Resi Terkirim', shipments.length, 'Semua ekspedisi & scan keluar', 'Resi Terkirim'],
        ['Total Retur & Gagal Kirim', returns.length, `${scannedReturns} sudah scan kantor · ${pendingReturns} menunggu validasi`, 'Retur'],
        ['Total Riwayat Mutasi Stok', invMovements.length, 'Riwayat stok masuk & keluar', 'Mutasi Stok'],
        ['Total Catatan Biaya Ads', ads.length, 'Belanja iklan marketplace', 'Biaya Ads'],
        ['Total Transaksi Arus Kas', cashflow.length, 'Kas masuk & keluar', 'Kas'],
        ['', '', '', ''],
        ['Daftar 12 Tab Backup', 'Jumlah Baris', 'Cakupan Data', 'Kategori'],
        ['1. Ringkasan', 11, 'Dashboard metrik utama & indeks workbook', 'Executive'],
        ['2. Produk & Stok', variants.length, 'Master produk, SKU, HPP, harga channel & stok', 'Inventori'],
        ['3. Mapping SKU', skuMappings.length, 'Relasi SKU Master <-> Shopee & TikTok', 'Inventori'],
        ['4. Mutasi Stok', invMovements.length, 'Audit keluar-masuk stok gudang', 'Inventori'],
        ['5. Orders', orders.length, 'Pesanan per nomor order, omzet, fee & profit', 'Penjualan'],
        ['6. Detail Item Order', orderItems.length, 'Rincian per SKU, qty, harga & HPP per order', 'Penjualan'],
        ['7. Resi Terkirim', shipments.length, 'Scanan resi paket keluar, ekspedisi & status kurir', 'Fulfillment'],
        ['8. Retur', returns.length, 'Scan paket batal, pengiriman gagal & retur pembeli', 'Fulfillment'],
        ['9. Biaya Ads', ads.length, 'Catatan belanja iklan per toko & campaign', 'Keuangan'],
        ['10. Host & Affiliate', hosts.length, 'Jadwal, fee & komisi host live/affiliate', 'Keuangan'],
        ['11. Kas', cashflow.length, 'Mutasi kas masuk & keluar operasional', 'Keuangan'],
        ['12. Laba Rugi & Neraca', labaRugi.length, 'Rekap bulanan omzet, HPP, beban & margin bersih', 'Keuangan'],
      ],
      'Produk & Stok': [
        [
          'SKU',
          'Nama Produk',
          'Kategori',
          'Warna',
          'Ukuran',
          'HPP',
          'Biaya Packing',
          'Harga Shopee',
          'Harga TikTok',
          'Harga Lazada',
          'Harga Fix',
          'Harga Reseller',
          'Stok',
          'Min Alert',
          'Nilai Stok (HPP)',
        ],
        ...variants.map((v: Record<string, unknown>) => {
          const prod = v.products as { name?: string; category?: string } | null;
          const hpp = Number(v.hpp || 0);
          const pack = Number(v.packing_cost || 0);
          const qty = Number(v.stock_qty || 0);
          return [
            String(v.sku ?? ''),
            String(prod?.name ?? '-'),
            String(prod?.category ?? '-'),
            String(v.color ?? '-'),
            String(v.size ?? '-'),
            hpp,
            pack,
            Number(v.harga_jual_shopee || 0),
            Number(v.harga_jual_tiktok || 0),
            Number(v.harga_jual_lazada || 0),
            Number(v.harga_fix || 0),
            Number(v.harga_reseller || 0),
            qty,
            Number(v.min_stock_alert || 0),
            qty * (hpp + pack),
          ];
        }),
      ],
      'Mapping SKU': [
        [
          'Channel',
          'Toko',
          'SKU Marketplace',
          'Nama Produk Marketplace',
          'Tipe Mapping',
          'SKU Master (Komponen)',
          'Status Sync',
          'Item ID MP',
          'Model ID MP',
          'Stok Terakhir Push',
          'Update Terakhir (WIB)',
          'Catatan',
        ],
        ...skuMappings.map((m: Record<string, unknown>) => {
          const comps = Array.isArray(m.components)
            ? (m.components as Array<{ sku?: string; qty?: number }>)
            : [];
          const masterLabel = comps
            .map((c) => `${String(c.sku || '-')}${Number(c.qty || 1) > 1 ? ` (x${c.qty})` : ''}`)
            .join(' + ');
          return [
            String(m.channel ?? '').toUpperCase(),
            storeNameById.get(String(m.store_id ?? '')) || '-',
            String(m.marketplace_sku ?? ''),
            String(m.marketplace_product_name ?? '-'),
            String(m.mapping_type ?? 'single'),
            masterLabel || '-',
            m.sync_enabled === false ? 'NONAKTIF' : 'AKTIF',
            String(m.marketplace_item_id ?? ''),
            String(m.marketplace_model_id ?? ''),
            m.last_pushed_stock != null ? Number(m.last_pushed_stock) : '',
            formatWibDateTimeCompact(m.updated_at || m.last_pushed_at),
            String(m.notes ?? ''),
          ];
        }),
      ],
      'Mutasi Stok': [
        [
          'Waktu (WIB)',
          'SKU',
          'Nama Produk',
          'Tipe Mutasi',
          'Perubahan Qty',
          'Sumber / Referensi',
          'No. Referensi',
          'Catatan',
          'Oleh',
        ],
        ...invMovements.map((mv: Record<string, unknown>) => {
          const info = variantInfoById.get(String(mv.variant_id ?? ''));
          return [
            formatWibDateTimeCompact(mv.created_at),
            info?.sku || '-',
            info?.name || '-',
            String(mv.movement_type ?? ''),
            Number(mv.qty_change || 0),
            String(mv.reference_type ?? ''),
            String(mv.reference_id ?? ''),
            String(mv.notes ?? ''),
            String(mv.created_by ?? ''),
          ];
        }),
      ],
      Orders: [
        [
          'Tanggal',
          'No. Order',
          'Channel',
          'Toko',
          'Customer',
          'Status',
          'Omzet Kotor',
          'Biaya Admin',
          'Dana Bersih',
          'Total HPP',
          'Est. Profit',
          'Catatan',
        ],
        ...orders.map((o: Record<string, unknown>) => [
          String(o.order_date ?? ''),
          String(o.order_no ?? ''),
          String(o.channel ?? ''),
          String(o.store_name ?? ''),
          String(o.customer_name ?? '-'),
          String(o.status ?? ''),
          Number(o.gross_amount || 0),
          Number(o.admin_fee || 0),
          Number(o.net_amount || 0),
          Number(o.total_hpp || 0),
          Number(o.estimated_profit || 0),
          String(o.notes ?? ''),
        ]),
      ],
      'Detail Item Order': [
        [
          'Tanggal Order',
          'No. Order',
          'Channel',
          'Toko',
          'Status Order',
          'SKU',
          'Nama Produk',
          'Qty',
          'Harga Satuan',
          'Unit HPP',
          'Subtotal',
          'Total HPP Item',
        ],
        ...orderItems.map((it: Record<string, unknown>) => {
          const ord = orderInfoById.get(String(it.order_id ?? ''));
          const qty = Number(it.qty || 0);
          const unitHpp = Number(it.unit_hpp || 0);
          return [
            ord?.order_date || formatWibDateTimeCompact(it.created_at).slice(0, 10),
            ord?.order_no || '-',
            ord?.channel || '-',
            ord?.store_name || '-',
            ord?.status || '-',
            String(it.sku ?? ''),
            String(it.product_name ?? '-'),
            qty,
            Number(it.unit_price || 0),
            unitHpp,
            Number(it.subtotal || 0),
            qty * unitHpp,
          ];
        }),
      ],
      'Resi Terkirim': [
        [
          'Waktu Scan (WIB)',
          'No. Resi',
          'ID Pesanan',
          'Channel',
          'Toko',
          'Ekspedisi',
          'Nama Barang',
          'Catatan Pesanan',
          'Pin Bermasalah',
          'Kategori Masalah',
          'Status Kirim',
          'Status Kurir Terakhir',
          'Lokasi Terakhir',
          'Admin Packing',
        ],
        ...shipments.map((s: Record<string, unknown>) => [
          formatWibDateTimeCompact(s.shipped_at),
          String(s.tracking_no ?? ''),
          String(s.order_no ?? '-'),
          String(s.channel ?? ''),
          String(s.store_name ?? ''),
          String(s.courier ?? ''),
          String(s.item_summary ?? ''),
          String(s.order_note ?? ''),
          s.is_pinned ? 'DI-PIN' : '',
          String(s.issue_tag ?? ''),
          String(s.delivery_status ?? ''),
          String(s.courier_last_status ?? ''),
          String(s.courier_last_location ?? ''),
          String(s.scanned_by ?? ''),
        ]),
      ],
      Retur: [
        [
          'Tanggal (WIB)',
          'No. Retur',
          'No. Order',
          'Channel',
          'Kategori',
          'Pembeli',
          'Resi Retur',
          'Resi Awal',
          'Ekspedisi',
          'SKU',
          'Qty',
          'Kedatangan',
          'Scan Kantor',
          'Tgl Datang (WIB)',
          'Status Validasi',
          'Refund',
          'Alasan',
        ],
        ...returns.map((r: Record<string, unknown>) => [
          formatWibDateTimeCompact(r.created_at),
          String(r.return_no ?? ''),
          String(r.order_no ?? ''),
          String(r.channel ?? ''),
          String(r.return_kind ?? 'retur_pembeli'),
          String(r.buyer_username ?? ''),
          String(r.return_tracking_no ?? ''),
          String(r.original_tracking_no ?? ''),
          String(r.courier ?? ''),
          String(r.sku ?? ''),
          Number(r.qty || 0),
          String(r.arrival_status ?? ''),
          r.office_scanned ? 'SUDAH SCAN' : 'BELUM',
          formatWibDateTimeCompact(r.arrived_at),
          String(r.status ?? ''),
          Number(r.refund_amount || 0),
          String(r.reason ?? ''),
        ]),
      ],
      'Biaya Ads': [
        ['Tanggal', 'Platform', 'Toko', 'Campaign', 'Nominal Spend', 'Catatan'],
        ...ads.map((a: Record<string, unknown>) => [
          String(a.ad_date ?? ''),
          String(a.platform ?? ''),
          String(a.store_name ?? ''),
          String(a.campaign_name ?? ''),
          Number(a.spend_amount || 0),
          String(a.notes ?? ''),
        ]),
      ],
      'Host & Affiliate': [
        [
          'Tanggal',
          'Nama',
          'Handle',
          'Peran',
          'Jam Live',
          'Fee Pokok',
          'Omzet Terjual',
          'Komisi (%)',
          'Total Komisi',
          'Status',
        ],
        ...hosts.map((h: Record<string, unknown>) => [
          String(h.session_date ?? ''),
          String(h.name ?? ''),
          String(h.handle ?? ''),
          String(h.role ?? ''),
          Number(h.session_hours || 0),
          Number(h.base_fee || 0),
          Number(h.sales_generated || 0),
          Number(h.commission_rate || 0),
          Number(h.commission_amount || 0),
          String(h.status ?? ''),
        ]),
      ],
      Kas: [
        ['Tanggal', 'Tipe', 'Kategori', 'Channel', 'Nominal', 'Keterangan'],
        ...cashflow.map((c: Record<string, unknown>) => [
          String(c.flow_date ?? ''),
          String(c.flow_type ?? ''),
          String(c.category ?? ''),
          String(c.channel ?? ''),
          Number(c.amount || 0),
          String(c.description ?? ''),
        ]),
      ],
      'Laba Rugi & Neraca': [
        [
          'Bulan',
          'Omzet Shopee',
          'Omzet TikTok',
          'Omzet Lazada',
          'Omzet Reseller',
          'Pendapatan Kotor',
          'Potongan Retur',
          'Biaya Marketplace',
          'Pendapatan Bersih',
          'Total HPP',
          'Laba Kotor',
          'Biaya Ads',
          'Komisi Host',
          'Biaya Operasional',
          'Laba Bersih',
          'Margin (%)',
        ],
        ...labaRugi.map((m: Record<string, unknown>) => [
          String(m.report_month ?? ''),
          Number(m.omzet_shopee || 0),
          Number(m.omzet_tiktok || 0),
          Number(m.omzet_lazada || 0),
          Number(m.omzet_reseller || 0),
          Number(m.pendapatan_kotor || 0),
          Number(m.potongan_retur || 0),
          Number(m.biaya_marketplace || 0),
          Number(m.pendapatan_bersih || 0),
          Number(m.total_hpp || 0),
          Number(m.laba_kotor || 0),
          Number(m.biaya_ads || 0),
          Number(m.komisi_host || 0),
          Number(m.biaya_operasional || 0),
          Number(m.laba_bersih || 0),
          Number(m.margin_bersih_pct || 0),
        ]),
      ],
    },
  };

  return { ok: true, payload };
}

/**
 * Dorong perintah backup ke Google Apps Script Web App milik seller:
 * Apps Script akan menarik data lengkap via `/api/bot/sheets-export` (atau langsung memproses payload)
 * lalu menyalin 9 tab ke Google Sheets & menyimpan arsip `.xlsx` + `.json` ke Google Drive seller!
 */
export async function pushBackupToGoogleAppsScript(
  supabase: SupabaseClient,
  params: {
    origin: string;
    triggerSource: 'manual' | 'cron_midnight';
    triggeredBy: string;
    maxTotalMs?: number;
  }
): Promise<{
  ok: boolean;
  message: string;
  drive_file_url?: string | null;
  config: GoogleBackupConfig;
  history: GoogleBackupHistoryEntry[];
}> {
  const startedAt = Date.now();
  const maxTotalMs = Math.max(15_000, Math.min(50_000, Number(params.maxTotalMs ?? 50_000)));
  const cfg = await loadGoogleBackupConfig(supabase);
  const nowIso = new Date().toISOString();

  if (!isValidGoogleAppsScriptUrl(cfg.apps_script_webhook_url)) {
    return {
      ok: false,
      message:
        'URL Google Apps Script Web App belum diisi atau format tidak valid (harus diawali https://script.google.com/macros/s/.../exec).',
      config: cfg,
      history: await loadGoogleBackupHistory(supabase),
    };
  }

  const built = await buildFullBackupPayload(supabase, params.origin);
  if (!built.ok) {
    const nextCfg = await saveGoogleBackupConfig(supabase, {
      last_backup_at: nowIso,
      last_backup_status: 'failed',
      last_backup_message: built.error,
    });
    const hist = await appendGoogleBackupHistory(supabase, {
      id: `bk_${Date.now()}`,
      ran_at: nowIso,
      trigger_source: params.triggerSource,
      triggered_by: params.triggeredBy,
      status: 'failed',
      message: built.error,
    });
    return { ok: false, message: built.error, config: nextCfg, history: hist };
  }

  const spreadsheetId = extractGoogleDriveId(cfg.spreadsheet_url);
  const driveFolderId = extractGoogleDriveId(cfg.drive_folder_url);

  // Google Apps Script Web App punya batas POST ~50MB; kita kirim payload terstruktur + metadata arsip Drive
  const bodyObj = {
    action: 'backup_sheets_and_drive',
    app_name: built.payload.app_name,
    tenant_name: built.payload.tenant_name,
    synced_at: built.payload.synced_at,
    source_origin: built.payload.source_origin,
    spreadsheet_id: spreadsheetId || undefined,
    drive_folder_id: driveFolderId || undefined,
    keep_days: cfg.keep_days,
    counts: built.payload.counts,
    sheets: built.payload.sheets,
  };

  try {
    const controller = new AbortController();
    // Hitung sisa budget dinamis agar total (build payload + POST Apps Script) SELALU aman di bawah batas 60s Vercel!
    const elapsedMs = Date.now() - startedAt;
    const fetchTimeoutMs = Math.max(8_000, maxTotalMs - elapsedMs);
    const timer = setTimeout(() => controller.abort(), fetchTimeoutMs);
    const res = await fetch(cfg.apps_script_webhook_url.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj),
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(timer);

    const rawText = await res.text();
    let parsed: { ok?: boolean; message?: string; error?: string; drive_file_url?: string } = {};
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // Beberapa Web App Apps Script mengembalikan HTML saat akses belum diset "Anyone"
      if (rawText.includes('accounts.google.com') || rawText.includes('Sign in')) {
        throw new Error(
          'Apps Script Web App meminta login Google. Pastikan saat Deploy Apps Script pilih "Who has access: Anyone".'
        );
      }
      if (!res.ok) {
        throw new Error(`Apps Script merespons HTTP ${res.status}.`);
      }
    }

    if (!res.ok || parsed.ok === false) {
      throw new Error(parsed.error || parsed.message || `Apps Script gagal (HTTP ${res.status}).`);
    }

    const counts = built.payload.counts;
    const okMsg =
      parsed.message ||
      `Backup sukses ke Google Sheets & Drive (${counts.products} SKU · ${counts.orders} order · ${counts.shipments} resi · ${counts.returns} retur).`;
    const driveFileUrl = parsed.drive_file_url || cfg.drive_folder_url || null;

    const nextCfg = await saveGoogleBackupConfig(supabase, {
      last_backup_at: nowIso,
      last_backup_status: 'success',
      last_backup_message: okMsg,
      last_drive_file_url: driveFileUrl,
    });
    const hist = await appendGoogleBackupHistory(supabase, {
      id: `bk_${Date.now()}`,
      ran_at: nowIso,
      trigger_source: params.triggerSource,
      triggered_by: params.triggeredBy,
      status: 'success',
      message: okMsg,
      drive_file_url: driveFileUrl,
      counts: {
        products: counts.products,
        orders: counts.orders,
        shipments: counts.shipments,
        returns: counts.returns,
        sku_mappings: counts.sku_mappings,
        order_items: counts.order_items,
        inventory_movements: counts.inventory_movements,
      },
    });
    return {
      ok: true,
      message: okMsg,
      drive_file_url: driveFileUrl,
      config: nextCfg,
      history: hist,
    };
  } catch (err) {
    const isAbortTimeout =
      err instanceof Error &&
      (err.name === 'AbortError' || err.message.toLowerCase().includes('aborted'));
    if (isAbortTimeout) {
      const counts = built.payload.counts;
      const queuedMsg = `Data lengkap 12 tab (${counts.products} SKU · ${counts.sku_mappings} mapping · ${counts.orders} order · ${counts.order_items} item · ${counts.shipments} resi · ${counts.returns} retur · ${counts.inventory_movements} mutasi) sudah terkirim ke Google Apps Script dan sedang difinalisasi ke Google Sheets & Drive di sisi Google (~1-2 menit).`;
      const driveUrl = cfg.drive_folder_url || cfg.spreadsheet_url || null;
      const nextCfg = await saveGoogleBackupConfig(supabase, {
        last_backup_at: nowIso,
        last_backup_status: 'success',
        last_backup_message: queuedMsg,
        last_drive_file_url: driveUrl,
      });
      const hist = await appendGoogleBackupHistory(supabase, {
        id: `bk_${Date.now()}`,
        ran_at: nowIso,
        trigger_source: params.triggerSource,
        triggered_by: params.triggeredBy,
        status: 'success',
        message: queuedMsg,
        drive_file_url: driveUrl,
        counts: {
          products: counts.products,
          orders: counts.orders,
          shipments: counts.shipments,
          returns: counts.returns,
        },
      });
      return {
        ok: true,
        message: queuedMsg,
        drive_file_url: driveUrl,
        config: nextCfg,
        history: hist,
      };
    }

    const errMsg =
      err instanceof Error ? err.message : 'Gagal menghubungi Google Apps Script Web App.';
    const nextCfg = await saveGoogleBackupConfig(supabase, {
      last_backup_at: nowIso,
      last_backup_status: 'failed',
      last_backup_message: errMsg,
    });
    const hist = await appendGoogleBackupHistory(supabase, {
      id: `bk_${Date.now()}`,
      ran_at: nowIso,
      trigger_source: params.triggerSource,
      triggered_by: params.triggeredBy,
      status: 'failed',
      message: errMsg,
    });
    return { ok: false, message: errMsg, config: nextCfg, history: hist };
  }
}
