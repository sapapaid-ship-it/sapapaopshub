import type { SupabaseClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import { getOrComputeCached, invalidateServerCache } from './server-ttl-cache';

// ============================================================================
// PERSISTENT ORDER LABEL / SLIP PRINT STATUS STORE + ANTI-DOUBLE-PRINT LOCK
// Tersimpan ringan di `app_settings` (Zero SQL Migration!)
//   - `ORDER_PRINT_STATUS_V1`        : riwayat permanen pesanan yang sudah dicetak
//   - `ORDER_PRINT_INFLIGHT_LOCKS_V1`: kunci serentak antar-tab / antar-admin (TTL 75 dtk)
// ============================================================================

const PRINT_STATUS_KEY = 'ORDER_PRINT_STATUS_V1';
const PRINT_LOCKS_KEY = 'ORDER_PRINT_INFLIGHT_LOCKS_V1';
const ARRANGED_UNPRINTED_KEY = 'ORDER_ARRANGED_UNPRINTED_V1';
const AUTO_SYNC_SC_PRINT_KEY = 'AUTO_SYNC_SELLER_CENTER_PRINT';
const PRINT_HISTORY_KEY = 'ORDER_PRINT_HISTORY_V1';
const MAX_HISTORY_ENTRIES = 200;
const MAX_RETENTION_DAYS = 60;
const MAX_STORED_ENTRIES = 12000;

export type PrintDocType = 'label' | 'slip' | 'manual';

interface CompactPrintEntry {
  /** ISO timestamp terakhir dicetak */
  a: string;
  /** Nama staff pencetak */
  b: string;
  /** Jumlah kali dicetak */
  c: number;
  /** Jenis cetak: label (Resi Resmi A6) | slip (Slip Internal) | manual */
  t: PrintDocType;
  /** Alasan cetak ulang (jika pernah reprint terkontrol) */
  r?: string;
  /** Package ID TikTok/Marketplace untuk deteksi double print paket gabungan */
  p?: string;
}

interface PrintLockEntry {
  token: string;
  actor: string;
  expiresAt: number;
}

export interface OrderPrintInfo {
  is_printed: boolean;
  printed_at: string | null;
  printed_by: string | null;
  print_count: number;
  doc_type: PrintDocType | null;
  reprint_reason?: string | null;
  package_id?: string | null;
}

export type OrderPrintMap = Map<string, OrderPrintInfo>;

// In-process atomic lock map (melindungi klik ganda di instance serverless yang sama secara instan)
const globalForLocks = globalThis as unknown as {
  __sapapaPrintLocks?: Map<string, PrintLockEntry>;
};
function getLocalLockMap(): Map<string, PrintLockEntry> {
  if (!globalForLocks.__sapapaPrintLocks) {
    globalForLocks.__sapapaPrintLocks = new Map<string, PrintLockEntry>();
  }
  return globalForLocks.__sapapaPrintLocks;
}

function parseRawStore(raw: string | null | undefined): Record<string, CompactPrintEntry> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, CompactPrintEntry>;
  } catch {
    return {};
  }
}

function parseRawLocks(raw: string | null | undefined): Record<string, PrintLockEntry> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, PrintLockEntry>;
  } catch {
    return {};
  }
}

function pruneOldEntries(
  map: Record<string, CompactPrintEntry>,
  nowMs = Date.now()
): Record<string, CompactPrintEntry> {
  const cutoffMs = nowMs - MAX_RETENTION_DAYS * 86400 * 1000;
  const entries = Object.entries(map).filter(([, v]) => {
    if (!v || !v.a) return false;
    const t = Date.parse(v.a);
    return !Number.isFinite(t) || t >= cutoffMs;
  });

  if (entries.length > MAX_STORED_ENTRIES) {
    entries.sort((a, b) => String(b[1].a || '').localeCompare(String(a[1].a || '')));
    entries.length = MAX_STORED_ENTRIES;
  }

  return Object.fromEntries(entries);
}

/**
 * Muat peta status cetak seluruh pesanan dalam 1 query ringan (~10ms).
 */
export async function getOrderPrintStatusMap(
  supabase: SupabaseClient
): Promise<OrderPrintMap> {
  const out: OrderPrintMap = new Map();
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PRINT_STATUS_KEY)
      .maybeSingle();

    const parsed = parseRawStore(data?.value ? String(data.value) : null);
    for (const [orderNo, entry] of Object.entries(parsed)) {
      if (!orderNo || !entry?.a) continue;
      out.set(orderNo.trim(), {
        is_printed: true,
        printed_at: String(entry.a),
        printed_by: String(entry.b || 'Tim Gudang'),
        print_count: Math.max(1, Number(entry.c || 1)),
        doc_type:
          entry.t === 'label' || entry.t === 'slip' || entry.t === 'manual'
            ? entry.t
            : 'label',
        reprint_reason: entry.r ? String(entry.r) : null,
        package_id: entry.p ? String(entry.p) : null,
      });
    }
  } catch {
    // Fallback aman: anggap belum ada yang dicetak jika gagal baca
  }
  return out;
}

/**
 * Versi cached in-memory (default TTL 30 dtk) khusus jalur baca cepat seperti
 * scanner outbound & workflow dashboard — menghindari unduh ulang ~530 KB JSON
 * dari `app_settings` pada setiap tembakan barcode.
 * Otomatis di-invalidate setiap kali `markOrdersPrinted` / `markOrdersUnprinted` dipanggil.
 */
export async function getOrderPrintStatusMapCached(
  supabase: SupabaseClient,
  ttlMs = 30_000
): Promise<OrderPrintMap> {
  return getOrComputeCached('order_print_status:v1', ttlMs, () =>
    getOrderPrintStatusMap(supabase)
  );
}

/**
 * Cek konflik cetak pada paket gabungan (baik berdasarkan order_no maupun package_id).
 */
export function findPrintedPackageConflict(
  printMap: OrderPrintMap,
  packageId: string,
  orderNos: string[]
): { order_no: string; info: OrderPrintInfo } | null {
  for (const ono of orderNos) {
    const found = printMap.get(ono);
    if (found?.is_printed) {
      return { order_no: ono, info: found };
    }
  }
  const cleanPkg = String(packageId || '').trim();
  if (cleanPkg && cleanPkg !== '-') {
    for (const [ono, info] of printMap.entries()) {
      if (info.is_printed && info.package_id && info.package_id === cleanPkg) {
        return { order_no: ono, info };
      }
    }
  }
  return null;
}

/**
 * Muat daftar `order_no` yang sedang aktif dikunci proses cetak saat ini (in-flight lock).
 */
export async function getActivePrintLocks(
  supabase: SupabaseClient
): Promise<Map<string, { actor: string; expiresAt: number }>> {
  const now = Date.now();
  const active = new Map<string, { actor: string; expiresAt: number }>();

  const localMap = getLocalLockMap();
  for (const [k, v] of localMap.entries()) {
    if (v.expiresAt > now) {
      active.set(k, { actor: v.actor, expiresAt: v.expiresAt });
    } else {
      localMap.delete(k);
    }
  }

  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PRINT_LOCKS_KEY)
      .maybeSingle();
    const dbLocks = parseRawLocks(data?.value ? String(data.value) : null);
    for (const [k, v] of Object.entries(dbLocks)) {
      if (v && Number(v.expiresAt) > now && !active.has(k)) {
        active.set(k, { actor: String(v.actor || 'Staff'), expiresAt: Number(v.expiresAt) });
      }
    }
  } catch {
    // Fallback ke local memory locks
  }
  return active;
}

/**
 * Kunci `order_no` secara serentak (local memory + Supabase `app_settings`) sebelum mencetak
 * agar 2 admin atau klik ganda di tab berbeda TIDAK MUNGKIN mencetak resi yang sama bersamaan.
 */
export async function acquirePrintLocks(
  supabase: SupabaseClient,
  params: {
    orderNos: string[];
    actor: string;
    ttlMs?: number;
  }
): Promise<{
  token: string;
  acquired: string[];
  blocked: Array<{ order_no: string; locked_by: string; expires_in_sec: number }>;
}> {
  const cleanNos = Array.from(
    new Set(params.orderNos.map((x) => String(x || '').trim()).filter(Boolean))
  );
  const token = crypto.randomBytes(8).toString('hex');
  const now = Date.now();
  const ttlMs = Math.max(15_000, Math.min(180_000, params.ttlMs ?? 75_000));
  const expiresAt = now + ttlMs;
  const actor = String(params.actor || 'Tim Gudang').slice(0, 60);

  if (cleanNos.length === 0) {
    return { token, acquired: [], blocked: [] };
  }

  const localMap = getLocalLockMap();
  for (const [k, v] of localMap.entries()) {
    if (v.expiresAt <= now) localMap.delete(k);
  }

  let dbLocks: Record<string, PrintLockEntry> = {};
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PRINT_LOCKS_KEY)
      .maybeSingle();
    const rawLocks = parseRawLocks(data?.value ? String(data.value) : null);
    for (const [k, v] of Object.entries(rawLocks)) {
      if (v && Number(v.expiresAt) > now) {
        dbLocks[k] = v;
      }
    }
  } catch {
    dbLocks = {};
  }

  const acquired: string[] = [];
  const blocked: Array<{ order_no: string; locked_by: string; expires_in_sec: number }> = [];

  for (const ono of cleanNos) {
    const localExisting = localMap.get(ono);
    const dbExisting = dbLocks[ono];
    const activeLock =
      localExisting && localExisting.expiresAt > now
        ? localExisting
        : dbExisting && dbExisting.expiresAt > now
          ? dbExisting
          : null;

    if (activeLock) {
      blocked.push({
        order_no: ono,
        locked_by: activeLock.actor,
        expires_in_sec: Math.max(1, Math.ceil((activeLock.expiresAt - now) / 1000)),
      });
      continue;
    }

    const entry: PrintLockEntry = { token, actor, expiresAt };
    localMap.set(ono, entry);
    dbLocks[ono] = entry;
    acquired.push(ono);
  }

  if (acquired.length > 0) {
    try {
      await supabase.from('app_settings').upsert(
        {
          key: PRINT_LOCKS_KEY,
          value: JSON.stringify(dbLocks),
          updated_at: new Date(now).toISOString(),
        },
        { onConflict: 'key' }
      );
    } catch {
      // Local lock tetap aktif
    }
  }

  return { token, acquired, blocked };
}

/**
 * Lepas kunci in-flight setelah proses cetak selesai (atau gagal).
 */
export async function releasePrintLocks(
  supabase: SupabaseClient,
  token: string,
  orderNos: string[]
): Promise<void> {
  if (!token || orderNos.length === 0) return;
  const now = Date.now();
  const localMap = getLocalLockMap();
  for (const ono of orderNos) {
    const cur = localMap.get(ono);
    if (cur && cur.token === token) localMap.delete(ono);
  }

  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PRINT_LOCKS_KEY)
      .maybeSingle();
    const rawLocks = parseRawLocks(data?.value ? String(data.value) : null);
    let changed = false;
    const pruned: Record<string, PrintLockEntry> = {};
    for (const [k, v] of Object.entries(rawLocks)) {
      if (!v || Number(v.expiresAt) <= now) {
        changed = true;
        continue;
      }
      if (v.token === token && orderNos.includes(k)) {
        changed = true;
        continue;
      }
      pruned[k] = v;
    }
    if (changed) {
      await supabase.from('app_settings').upsert(
        {
          key: PRINT_LOCKS_KEY,
          value: JSON.stringify(pruned),
          updated_at: new Date(now).toISOString(),
        },
        { onConflict: 'key' }
      );
    }
  } catch {
    // Abaikan error pelepasan DB lock; TTL otomatis membersihkan
  }
}

/**
 * Tandai 1 atau banyak `order_no` sebagai SUDAH DIPRINT (otomatis increment `print_count`).
 */
export async function markOrdersPrinted(
  supabase: SupabaseClient,
  params: {
    orderNos: string[];
    printedBy: string;
    docType?: PrintDocType;
    reprintReason?: string;
    packageIdByOrderNo?: Record<string, string>;
  }
): Promise<{ updated: number; printed_at: string }> {
  const cleanNos = Array.from(
    new Set(params.orderNos.map((x) => String(x || '').trim()).filter(Boolean))
  );
  const nowIso = new Date().toISOString();
  if (cleanNos.length === 0) return { updated: 0, printed_at: nowIso };

  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', PRINT_STATUS_KEY)
    .maybeSingle();

  const current = pruneOldEntries(parseRawStore(data?.value ? String(data.value) : null));
  const actor = String(params.printedBy || 'Tim Gudang').slice(0, 60);
  const docType: PrintDocType = params.docType || 'label';
  const cleanReason = params.reprintReason ? String(params.reprintReason).trim().slice(0, 140) : '';

  for (const ono of cleanNos) {
    const prev = current[ono];
    const pkgId = params.packageIdByOrderNo?.[ono] || prev?.p;
    current[ono] = {
      a: nowIso,
      b: actor,
      c: (prev?.c || 0) + 1,
      t: docType,
      ...(cleanReason ? { r: cleanReason } : prev?.r ? { r: prev.r } : {}),
      ...(pkgId ? { p: pkgId } : {}),
    };
  }

  await supabase.from('app_settings').upsert(
    {
      key: PRINT_STATUS_KEY,
      value: JSON.stringify(current),
      updated_at: nowIso,
    },
    { onConflict: 'key' }
  );
  invalidateServerCache('order_print_status:');

  // Hapus dari daftar arranged_unprinted karena pesanan kini sudah benar-benar tercetak
  await clearOrdersArrangedUnprinted(supabase, cleanNos);

  return { updated: cleanNos.length, printed_at: nowIso };
}

/**
 * Reset 1 atau banyak `order_no` kembali ke BELUM DIPRINT (misal perlu cetak ulang batch).
 * Otomatis mencatatnya ke `ORDER_ARRANGED_UNPRINTED_V1` agar tidak ter-auto-sync kembali sebelum dicetak.
 */
export async function markOrdersUnprinted(
  supabase: SupabaseClient,
  orderNos: string[]
): Promise<{ updated: number }> {
  const cleanNos = Array.from(
    new Set(orderNos.map((x) => String(x || '').trim()).filter(Boolean))
  );
  if (cleanNos.length === 0) return { updated: 0 };

  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', PRINT_STATUS_KEY)
    .maybeSingle();

  const current = pruneOldEntries(parseRawStore(data?.value ? String(data.value) : null));
  let removed = 0;
  for (const ono of cleanNos) {
    if (current[ono]) {
      delete current[ono];
      removed += 1;
    }
  }

  if (removed > 0) {
    await supabase.from('app_settings').upsert(
      {
        key: PRINT_STATUS_KEY,
        value: JSON.stringify(current),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' }
    );
    invalidateServerCache('order_print_status:');
  }

  // Lindungi dari auto-sync Seller Center sampai benar-benar dicetak ulang
  await markOrdersArrangedUnprinted(supabase, cleanNos);

  return { updated: removed };
}

function parseTimestampMap(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const now = Date.now();
    const cutoff = now - 14 * 86400 * 1000;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const ts = Number(v || 0);
      if (k && Number.isFinite(ts) && ts >= cutoff) out[k] = ts;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Baca pengaturan Auto-Sinkron Status Print dari Seller Center (default AKTIF = true).
 */
export async function getAutoSyncSellerCenterPrintSetting(
  supabase: SupabaseClient
): Promise<boolean> {
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', AUTO_SYNC_SC_PRINT_KEY)
      .maybeSingle();
    if (!data || data.value === null || data.value === undefined) return true;
    const v = String(data.value).trim().toLowerCase();
    return v !== 'false' && v !== '0' && v !== 'off';
  } catch {
    return true;
  }
}

export async function setAutoSyncSellerCenterPrintSetting(
  supabase: SupabaseClient,
  enabled: boolean
): Promise<void> {
  await supabase.from('app_settings').upsert(
    {
      key: AUTO_SYNC_SC_PRINT_KEY,
      value: enabled ? 'true' : 'false',
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
}

/**
 * Muat daftar `order_no` yang sengaja diatur pengiriman tanpa print ("Atur Saja") atau baru di-Reset Print.
 */
export async function getArrangedUnprintedSet(supabase: SupabaseClient): Promise<Set<string>> {
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', ARRANGED_UNPRINTED_KEY)
      .maybeSingle();
    return new Set(Object.keys(parseTimestampMap(data?.value ? String(data.value) : null)));
  } catch {
    return new Set();
  }
}

export async function markOrdersArrangedUnprinted(
  supabase: SupabaseClient,
  orderNos: string[]
): Promise<void> {
  const cleanNos = Array.from(
    new Set(orderNos.map((x) => String(x || '').trim()).filter(Boolean))
  );
  if (cleanNos.length === 0) return;
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', ARRANGED_UNPRINTED_KEY)
      .maybeSingle();
    const map = parseTimestampMap(data?.value ? String(data.value) : null);
    const now = Date.now();
    for (const ono of cleanNos) map[ono] = now;
    await supabase.from('app_settings').upsert(
      {
        key: ARRANGED_UNPRINTED_KEY,
        value: JSON.stringify(map),
        updated_at: new Date(now).toISOString(),
      },
      { onConflict: 'key' }
    );
  } catch {
    // non-fatal
  }
}

export async function clearOrdersArrangedUnprinted(
  supabase: SupabaseClient,
  orderNos: string[]
): Promise<void> {
  const cleanNos = Array.from(
    new Set(orderNos.map((x) => String(x || '').trim()).filter(Boolean))
  );
  if (cleanNos.length === 0) return;
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', ARRANGED_UNPRINTED_KEY)
      .maybeSingle();
    const map = parseTimestampMap(data?.value ? String(data.value) : null);
    let changed = false;
    for (const ono of cleanNos) {
      if (ono in map) {
        delete map[ono];
        changed = true;
      }
    }
    if (changed) {
      await supabase.from('app_settings').upsert(
        {
          key: ARRANGED_UNPRINTED_KEY,
          value: JSON.stringify(map),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );
    }
  } catch {
    // non-fatal
  }
}

/**
 * Auto-sinkron status print untuk pesanan `AWAITING_COLLECTION` (Siap Pickup / Ada Resi)
 * yang diatur pengirimannya langsung dari web TikTok Seller Center:
 * - Melewati pesanan yang sudah tercatat di `ORDER_PRINT_STATUS_V1`
 * - Melewati pesanan yang sengaja diatur tanpa print via tombol "Atur Saja" / "Reset Print" di Ops Hub
 */
export async function autoMarkReadyPickupFromSellerCenter(
  supabase: SupabaseClient,
  params: {
    readyOrderNos: string[];
    sourceLabel?: string;
  }
): Promise<{ updated: number }> {
  const cleanNos = Array.from(
    new Set(params.readyOrderNos.map((x) => String(x || '').trim()).filter(Boolean))
  );
  if (cleanNos.length === 0) return { updated: 0 };

  const enabled = await getAutoSyncSellerCenterPrintSetting(supabase);
  if (!enabled) return { updated: 0 };

  const [printMap, arrangedUnprinted] = await Promise.all([
    getOrderPrintStatusMap(supabase),
    getArrangedUnprintedSet(supabase),
  ]);

  const toMark = cleanNos.filter(
    (ono) => !printMap.has(ono) && !arrangedUnprinted.has(ono)
  );
  if (toMark.length === 0) return { updated: 0 };

  const res = await markOrdersPrinted(supabase, {
    orderNos: toMark,
    printedBy: params.sourceLabel || 'Seller Center (Auto-Sync)',
    docType: 'label',
  });
  return { updated: res.updated };
}

// ============================================================================
// RIWAYAT ATUR PENGIRIMAN & PRINT RESI (RING BUFFER 200 BATCH TERBARU)
// ============================================================================

export type PrintHistoryActionType =
  | 'arrange_and_print'
  | 'print_labels'
  | 'arrange_shipment'
  | 'reprint_override'
  | 'print_slip'
  | 'mark_printed'
  | 'mark_unprinted'
  | 'sync_baseline';

export interface PrintHistoryBatchEntry {
  id: string;
  created_at: string;
  actor_name: string;
  actor_username: string;
  actor_role: string;
  action: PrintHistoryActionType;
  label: string;
  summary: string;
  channel?: 'tiktok' | 'shopee' | 'lazada' | 'mixed' | null;
  arranged_count: number;
  printed_count: number;
  blocked_count: number;
  total_pages: number;
  picklist_pages?: number;
  total_pcs?: number;
  resi_pdf_path?: string | null;
  picklist_pdf_path?: string | null;
  handover_method?: string | null;
  doc_type?: string | null;
  reprint_reason?: string | null;
  order_nos: string[];
  top_skus?: Array<{ sku: string; qty: number; packages: number; color?: string; size?: string; rack_location?: string; product_name?: string }>;
}

function parseHistoryStore(raw: string | null | undefined): PrintHistoryBatchEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PrintHistoryBatchEntry =>
        Boolean(item && typeof item === 'object' && item.id && item.created_at)
    );
  } catch {
    return [];
  }
}

export async function getPrintHistoryEntries(
  supabase: SupabaseClient
): Promise<PrintHistoryBatchEntry[]> {
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PRINT_HISTORY_KEY)
      .maybeSingle();
    return parseHistoryStore(data?.value ? String(data.value) : null);
  } catch {
    return [];
  }
}

export async function appendPrintHistoryEntry(
  supabase: SupabaseClient,
  input: Omit<PrintHistoryBatchEntry, 'id' | 'created_at'> & {
    id?: string;
    created_at?: string;
  }
): Promise<string | null> {
  try {
    const nowIso = input.created_at || new Date().toISOString();
    const entryId = input.id || `ph_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const entry: PrintHistoryBatchEntry = {
      id: entryId,
      created_at: nowIso,
      actor_name: String(input.actor_name || 'Tim Gudang').slice(0, 60),
      actor_username: String(input.actor_username || 'system').slice(0, 40),
      actor_role: String(input.actor_role || 'staff').slice(0, 30),
      action: input.action,
      label: String(input.label || 'Print Resi').slice(0, 60),
      summary: String(input.summary || '').slice(0, 260),
      channel: input.channel || null,
      arranged_count: Math.max(0, Number(input.arranged_count || 0)),
      printed_count: Math.max(0, Number(input.printed_count || 0)),
      blocked_count: Math.max(0, Number(input.blocked_count || 0)),
      total_pages: Math.max(0, Number(input.total_pages || 0)),
      picklist_pages: Math.max(0, Number(input.picklist_pages || 0)),
      total_pcs: Math.max(0, Number(input.total_pcs || 0)),
      resi_pdf_path: input.resi_pdf_path ? String(input.resi_pdf_path).slice(0, 180) : null,
      picklist_pdf_path: input.picklist_pdf_path ? String(input.picklist_pdf_path).slice(0, 180) : null,
      handover_method: input.handover_method ? String(input.handover_method).slice(0, 20) : null,
      doc_type: input.doc_type ? String(input.doc_type).slice(0, 40) : null,
      reprint_reason: input.reprint_reason ? String(input.reprint_reason).trim().slice(0, 140) : null,
      order_nos: Array.from(
        new Set((input.order_nos || []).map((x) => String(x || '').trim()).filter(Boolean))
      ).slice(0, 200),
      top_skus: (input.top_skus || []).slice(0, 100).map((s) => ({
        sku: String(s.sku || '').slice(0, 48),
        qty: Math.max(0, Number(s.qty || 0)),
        packages: Math.max(0, Number(s.packages || 0)),
        ...(s.color ? { color: String(s.color).slice(0, 30) } : {}),
        ...(s.size ? { size: String(s.size).slice(0, 20) } : {}),
        ...(s.rack_location ? { rack_location: String(s.rack_location).slice(0, 20) } : {}),
        ...(s.product_name ? { product_name: String(s.product_name).slice(0, 60) } : {}),
      })),
    };

    const existing = await getPrintHistoryEntries(supabase);
    const next = [entry, ...existing].slice(0, MAX_HISTORY_ENTRIES);

    await supabase.from('app_settings').upsert(
      {
        key: PRINT_HISTORY_KEY,
        value: JSON.stringify(next),
        updated_at: nowIso,
      },
      { onConflict: 'key' }
    );
    return entryId;
  } catch {
    // Non-fatal: jangan pernah gagalkan proses cetak/atur pengiriman utama
    return null;
  }
}
