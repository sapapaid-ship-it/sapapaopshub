import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from './supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from './server-ttl-cache';
import { getTodayDateWIB } from './format';

export const DAILY_SHIPPED_INDEX_KEY = 'DAILY_SHIPPED_REPORT_INDEX_V1';
export const DAILY_SHIPPED_KEY_PREFIX = 'DAILY_SHIPPED_REPORT_V1_';

export interface DailyShippedItemDetail {
  product_name: string;
  variant_name: string;
  sku: string;
  qty: number;
}

export interface DailyShippedItemSummaryRow {
  product_name: string;
  variant_name: string;
  sku: string;
  total_qty: number;
  package_count: number;
  tracking_nos: string[];
}

export interface DailyShippedPackageRow {
  tracking_no: string;
  order_no: string;
  channel: string;
  store_name: string;
  courier: string;
  shipped_at: string;
  scanned_by: string;
  total_qty: number;
  items: DailyShippedItemDetail[];
}

export interface DailyShippedReportSummary {
  total_packages: number;
  total_pcs: number;
  total_unique_items: number;
  tiktok_packages: number;
  shopee_packages: number;
  other_packages: number;
  by_courier: Record<string, number>;
}

export interface DailyShippedReportSnapshot {
  version: 1;
  report_date: string; // YYYY-MM-DD (WIB)
  generated_at: string; // ISO
  generated_by: string;
  trigger_source: 'cron_midnight' | 'manual';
  summary: DailyShippedReportSummary;
  item_rows: DailyShippedItemSummaryRow[];
  package_rows: DailyShippedPackageRow[];
}

export interface DailyShippedHistoryEntry {
  report_date: string;
  generated_at: string;
  generated_by: string;
  trigger_source: 'cron_midnight' | 'manual';
  total_packages: number;
  total_pcs: number;
  total_unique_items: number;
  tiktok_packages: number;
  shopee_packages: number;
  other_packages: number;
}

export function shiftWibDateYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function isValidYmd(s: string | null | undefined): s is string {
  return Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()));
}

function isPlaceholderTracking(tn: string): boolean {
  const up = tn.trim().toUpperCase();
  return !up || up.startsWith('SHP-') || up.startsWith('TT-') || up.startsWith('ORD-');
}

function parseItemSummaryFallback(summaryText: string | null | undefined): DailyShippedItemDetail[] {
  const raw = String(summaryText || '').trim();
  if (!raw) return [];
  const parts = raw
    .split(/[,;]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: DailyShippedItemDetail[] = [];
  for (const p of parts) {
    const m = p.match(/^(\d+)\s*x\s+(.+)$/i);
    const qty = m ? Math.max(1, Number(m[1])) : 1;
    const body = (m ? m[2] : p).trim();
    const varMatch = body.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    if (varMatch) {
      out.push({
        product_name: varMatch[1].trim(),
        variant_name: varMatch[2].trim(),
        sku: varMatch[1].trim(),
        qty,
      });
    } else {
      out.push({
        product_name: body,
        variant_name: '-',
        sku: body,
        qty,
      });
    }
  }
  return out;
}

export async function loadDailyShippedReportIndex(
  supabase: SupabaseClient
): Promise<DailyShippedHistoryEntry[]> {
  return getOrComputeCached('daily-shipped:index', 30_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', DAILY_SHIPPED_INDEX_KEY)
      .maybeSingle();
    if (!data?.value) return [];
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as DailyShippedHistoryEntry[])
          : (data.value as DailyShippedHistoryEntry[]);
      if (!Array.isArray(parsed)) return [];
      return parsed.sort((a, b) => b.report_date.localeCompare(a.report_date));
    } catch {
      return [];
    }
  });
}

export async function loadDailyShippedReportByDate(
  supabase: SupabaseClient,
  reportDate: string
): Promise<DailyShippedReportSnapshot | null> {
  if (!isValidYmd(reportDate)) return null;
  return getOrComputeCached(`daily-shipped:date:${reportDate}`, 30_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', `${DAILY_SHIPPED_KEY_PREFIX}${reportDate}`)
      .maybeSingle();
    if (!data?.value) return null;
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as DailyShippedReportSnapshot)
          : (data.value as DailyShippedReportSnapshot);
      return parsed && parsed.report_date ? parsed : null;
    } catch {
      return null;
    }
  });
}

/**
 * Bangun & simpan permanen Daily Report berdasarkan paket yang DIKIRIM pada tanggal WIB tersebut
 * (`delivery_status IN ('shipped', 'delivered')` dengan `shipped_at` pada hari itu, excluding batal/retur).
 */
export async function generateAndSaveDailyShippedReport(
  supabase: SupabaseClient,
  params?: {
    reportDate?: string;
    generatedBy?: string;
    triggerSource?: 'cron_midnight' | 'manual';
  }
): Promise<DailyShippedReportSnapshot> {
  const reportDate = isValidYmd(params?.reportDate)
    ? params!.reportDate!.trim()
    : getTodayDateWIB();
  const generatedBy = params?.generatedBy || 'Tim Operasional';
  const triggerSource = params?.triggerSource || 'manual';
  const nowIso = new Date().toISOString();

  const startIsoWib = `${reportDate}T00:00:00+07:00`;
  const endIsoWib = `${reportDate}T23:59:59.999+07:00`;

  // 1. Tarik seluruh paket yang dikirim di tanggal WIB tersebut
  const { data: shipRows } = await fetchAllRows<{
    id: string;
    tracking_no: string;
    order_no: string | null;
    channel: string | null;
    store_name?: string | null;
    courier: string | null;
    delivery_status: string;
    shipped_at: string;
    scanned_by?: string | null;
    item_summary?: string | null;
  }>(
    (from, to) =>
      supabase
        .from('shipments')
        .select(
          'id, tracking_no, order_no, channel, store_name, courier, delivery_status, shipped_at, scanned_by, item_summary'
        )
        .in('delivery_status', ['shipped', 'delivered'])
        .gte('shipped_at', startIsoWib)
        .lte('shipped_at', endIsoWib)
        .order('shipped_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    { pageSize: 1000, maxRows: 20000, concurrency: 2 }
  );

  // Deduplikasi per nomor resi asli
  const seenTrackings = new Set<string>();
  const validShips = (shipRows ?? []).filter((s) => {
    const tn = String(s.tracking_no || '').trim();
    if (isPlaceholderTracking(tn)) return false;
    const key = tn.toUpperCase();
    if (seenTrackings.has(key)) return false;
    seenTrackings.add(key);
    return true;
  });

  const orderNos = Array.from(
    new Set(validShips.map((s) => String(s.order_no || '').trim()).filter(Boolean))
  );

  // 2. Tarik orders + order_items + product_variants untuk mendapatkan Nama Barang & Variasi akurat
  const deadOrderSet = new Set<string>();
  const orderItemsByOrderNo = new Map<
    string,
    Array<{ variant_id: string | null; sku: string; product_name: string; qty: number }>
  >();
  const storeNameByOrderNo = new Map<string, string>();
  const variantIds = new Set<string>();

  for (let i = 0; i < orderNos.length; i += 200) {
    const chunk = orderNos.slice(i, i + 200);
    const { data: ordRows } = await supabase
      .from('orders')
      .select('order_no, status, store_name, order_items(variant_id, sku, product_name, qty)')
      .in('order_no', chunk);

    for (const o of (ordRows ?? []) as Array<{
      order_no: string;
      status?: string | null;
      store_name?: string | null;
      order_items?: Array<{
        variant_id: string | null;
        sku: string | null;
        product_name: string | null;
        qty: number | null;
      }> | null;
    }>) {
      const ono = String(o.order_no || '').trim();
      const st = String(o.status || '').toLowerCase();
      if (st === 'cancelled' || st === 'returned') {
        deadOrderSet.add(ono);
        continue;
      }
      if (o.store_name) storeNameByOrderNo.set(ono, String(o.store_name));
      const list = (o.order_items ?? []).map((it) => {
        if (it.variant_id) variantIds.add(String(it.variant_id));
        return {
          variant_id: it.variant_id ? String(it.variant_id) : null,
          sku: String(it.sku || '').trim(),
          product_name: String(it.product_name || '').trim(),
          qty: Math.max(1, Number(it.qty || 1)),
        };
      });
      if (list.length > 0) orderItemsByOrderNo.set(ono, list);
    }
  }

  const variantMetaById = new Map<
    string,
    { product_name: string; color: string; size: string; sku: string }
  >();
  const varIdArr = Array.from(variantIds);
  for (let i = 0; i < varIdArr.length; i += 200) {
    const chunk = varIdArr.slice(i, i + 200);
    const { data: vRows } = await supabase
      .from('product_variants')
      .select('id, sku, color, size, products(name)')
      .in('id', chunk);
    for (const v of (vRows ?? []) as Array<{
      id: string;
      sku?: string | null;
      color?: string | null;
      size?: string | null;
      products?: { name?: string | null } | Array<{ name?: string | null }> | null;
    }>) {
      const prodObj = Array.isArray(v.products) ? v.products[0] : v.products;
      variantMetaById.set(String(v.id), {
        product_name: String(prodObj?.name || '').trim(),
        color: String(v.color || '').trim(),
        size: String(v.size || '').trim(),
        sku: String(v.sku || '').trim(),
      });
    }
  }

  // 3. Susun package_rows & agregasi item_rows (Nama Barang + Variasi + Qty + Nomor Resi)
  const packageRows: DailyShippedPackageRow[] = [];
  const itemAggMap = new Map<string, DailyShippedItemSummaryRow>();
  const byCourier: Record<string, number> = {};
  let totalPcs = 0;
  let tiktokPkgs = 0;
  let shopeePkgs = 0;
  let otherPkgs = 0;

  for (const s of validShips) {
    const ono = String(s.order_no || '').trim();
    if (ono && deadOrderSet.has(ono)) continue;

    const tn = String(s.tracking_no).trim();
    const ch = String(s.channel || 'lainnya').toLowerCase();
    const courier = String(s.courier || 'Lainnya').trim() || 'Lainnya';
    const storeName =
      String(s.store_name || '').trim() || (ono ? storeNameByOrderNo.get(ono) || '' : '') || '-';

    if (ch === 'tiktok') tiktokPkgs += 1;
    else if (ch === 'shopee') shopeePkgs += 1;
    else otherPkgs += 1;
    byCourier[courier] = (byCourier[courier] || 0) + 1;

    const dbItems = ono ? orderItemsByOrderNo.get(ono) : undefined;
    let resolvedItems: DailyShippedItemDetail[] = [];

    if (dbItems && dbItems.length > 0) {
      resolvedItems = dbItems.map((it) => {
        const vm = it.variant_id ? variantMetaById.get(it.variant_id) : undefined;
        const prodName = vm?.product_name || it.product_name || it.sku || 'Produk';
        const varLabel =
          [vm?.color, vm?.size].filter((x) => x && x !== '-').join(', ') || '-';
        return {
          product_name: prodName,
          variant_name: varLabel,
          sku: vm?.sku || it.sku || '-',
          qty: it.qty,
        };
      });
    } else {
      const parsed = parseItemSummaryFallback(s.item_summary);
      resolvedItems =
        parsed.length > 0
          ? parsed
          : [{ product_name: 'Item belum terpetakan', variant_name: '-', sku: '-', qty: 1 }];
    }

    const pkgQty = resolvedItems.reduce((acc, it) => acc + it.qty, 0);
    totalPcs += pkgQty;

    packageRows.push({
      tracking_no: tn,
      order_no: ono || '-',
      channel: ch,
      store_name: storeName,
      courier,
      shipped_at: s.shipped_at,
      scanned_by: String(s.scanned_by || '-'),
      total_qty: pkgQty,
      items: resolvedItems,
    });

    const seenInPkg = new Set<string>();
    for (const it of resolvedItems) {
      const aggKey = `${it.product_name.toLowerCase()}|${it.variant_name.toLowerCase()}|${it.sku.toLowerCase()}`;
      const prev = itemAggMap.get(aggKey);
      if (prev) {
        prev.total_qty += it.qty;
        if (!seenInPkg.has(aggKey)) {
          prev.package_count += 1;
          prev.tracking_nos.push(tn);
          seenInPkg.add(aggKey);
        }
      } else {
        itemAggMap.set(aggKey, {
          product_name: it.product_name,
          variant_name: it.variant_name,
          sku: it.sku,
          total_qty: it.qty,
          package_count: 1,
          tracking_nos: [tn],
        });
        seenInPkg.add(aggKey);
      }
    }
  }

  const itemRows = Array.from(itemAggMap.values()).sort(
    (a, b) =>
      b.total_qty - a.total_qty ||
      a.product_name.localeCompare(b.product_name, 'id', { numeric: true })
  );

  const snapshot: DailyShippedReportSnapshot = {
    version: 1,
    report_date: reportDate,
    generated_at: nowIso,
    generated_by: generatedBy,
    trigger_source: triggerSource,
    summary: {
      total_packages: packageRows.length,
      total_pcs: totalPcs,
      total_unique_items: itemRows.length,
      tiktok_packages: tiktokPkgs,
      shopee_packages: shopeePkgs,
      other_packages: otherPkgs,
      by_courier: byCourier,
    },
    item_rows: itemRows,
    package_rows: packageRows,
  };

  // 4. Simpan snapshot permanen + perbarui indeks riwayat
  const existingIndex = await loadDailyShippedReportIndex(supabase);
  const newEntry: DailyShippedHistoryEntry = {
    report_date: reportDate,
    generated_at: nowIso,
    generated_by: generatedBy,
    trigger_source: triggerSource,
    total_packages: snapshot.summary.total_packages,
    total_pcs: snapshot.summary.total_pcs,
    total_unique_items: snapshot.summary.total_unique_items,
    tiktok_packages: snapshot.summary.tiktok_packages,
    shopee_packages: snapshot.summary.shopee_packages,
    other_packages: snapshot.summary.other_packages,
  };
  const nextIndex = [
    newEntry,
    ...existingIndex.filter((e) => e.report_date !== reportDate),
  ].sort((a, b) => b.report_date.localeCompare(a.report_date));

  await Promise.all([
    supabase.from('app_settings').upsert(
      {
        key: `${DAILY_SHIPPED_KEY_PREFIX}${reportDate}`,
        value: JSON.stringify(snapshot),
        updated_at: nowIso,
      },
      { onConflict: 'key' }
    ),
    supabase.from('app_settings').upsert(
      {
        key: DAILY_SHIPPED_INDEX_KEY,
        value: JSON.stringify(nextIndex),
        updated_at: nowIso,
      },
      { onConflict: 'key' }
    ),
  ]);

  invalidateServerCache('daily-shipped:');
  return snapshot;
}

/**
 * Self-healing auto-catchup: cek hari-hari kemarin (H-1 s/d H-lookbackDays) yang belum tercatat
 * di indeks Daily Report namun memiliki paket `shipped`/`delivered` di database, lalu generate & simpan otomatis.
 * Dibatasi cache 10 menit per jendela tanggal agar tidak membebani request berulang.
 */
export async function ensureRecentMissingDailyShippedReports(
  supabase: SupabaseClient,
  lookbackDays = 7
): Promise<string[]> {
  const todayWib = getTodayDateWIB();
  const safeLookback = Math.min(14, Math.max(1, Math.floor(lookbackDays || 7)));
  return getOrComputeCached(
    `daily-shipped:catchup:${todayWib}:${safeLookback}`,
    10 * 60 * 1000,
    async () => {
      const existingIndex = await loadDailyShippedReportIndex(supabase);
      const existingSet = new Set(existingIndex.map((e) => e.report_date));
      const candidateDates: string[] = [];
      for (let d = 1; d <= safeLookback; d++) {
        const ymd = shiftWibDateYmd(todayWib, -d);
        if (!existingSet.has(ymd)) {
          candidateDates.push(ymd);
        }
      }
      if (candidateDates.length === 0) return [];

      // Cek paralel apakah tanggal-tanggal yg belum punya report memang memiliki paket terkirim (lewatkan hari libur 0 paket)
      const checks = await Promise.all(
        candidateDates.map(async (ymd) => {
          const { count } = await supabase
            .from('shipments')
            .select('id', { count: 'exact', head: true })
            .in('delivery_status', ['shipped', 'delivered'])
            .gte('shipped_at', `${ymd}T00:00:00+07:00`)
            .lte('shipped_at', `${ymd}T23:59:59.999+07:00`);
          return { ymd, count: count ?? 0 };
        })
      );

      const generatedDates: string[] = [];
      for (const c of checks) {
        if (c.count > 0) {
          await generateAndSaveDailyShippedReport(supabase, {
            reportDate: c.ymd,
            generatedBy: 'Auto Catch-up Harian',
            triggerSource: 'cron_midnight',
          });
          generatedDates.push(c.ymd);
        }
      }
      return generatedDates;
    }
  );
}
