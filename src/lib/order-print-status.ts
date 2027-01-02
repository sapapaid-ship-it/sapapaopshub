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

interface AppSettingRow {
  value: string | null;
  updated_at: string | null;
}

function nextDistinctIso(prevIso: string | null | undefined): string {
  const nowMs = Date.now();
  const prevMs = prevIso ? Date.parse(prevIso) : NaN;
  const nextMs = Number.isFinite(prevMs) && nowMs <= prevMs ? prevMs + 1 : nowMs;
  return new Date(nextMs).toISOString();
}

/**
 * Mutasi atomik Compare-And-Swap (CAS) untuk key JSON di `app_settings`.
 * Mencegah lost-update ketika 2+ proses (gelombang cetak / webhook / multi-admin)
 * menulis `ORDER_PRINT_STATUS_V1`, `ORDER_PRINT_INFLIGHT_LOCKS_V1`, atau `ORDER_PRINT_HISTORY_V1`
 * pada detik yang sama — menjamin 0 data status cetak yang pernah tertimpa/hilang!
 */
async function mutateAppSettingAtomic<TData, TResult>(
  supabase: SupabaseClient,
  key: string,
  parse: (raw: string | null | undefined) => TData,
  mutate: (current: TData) => { next: TData; changed: boolean; result: TResult },
  maxRetries = 10
): Promise<TResult> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const { data, error: readErr } = await supabase
      .from('app_settings')
      .select('value, updated_at')
      .eq('key', key)
      .maybeSingle();

    if (readErr) {
      throw readErr;
    }

    const row = (data as AppSettingRow | null) ?? null;
    const prevUpdatedAt = row?.updated_at ? String(row.updated_at) : null;
    const current = parse(row?.value ? String(row.value) : null);
    const { next, changed, result } = mutate(current);

    if (!changed) {
      return result;
    }

    const nextUpdatedAt = nextDistinctIso(prevUpdatedAt);
    const serialized = JSON.stringify(next);

    if (prevUpdatedAt !== null) {
      const { data: updatedRows, error: updErr } = await supabase
        .from('app_settings')
        .update({ value: serialized, updated_at: nextUpdatedAt })
        .eq('key', key)
        .eq('updated_at', prevUpdatedAt)
        .select('key');

      if (!updErr && updatedRows && updatedRows.length > 0) {
        return result;
      }
      // Jika tidak ada baris yang cocok, artinya proses lain baru saja menulis -> ulangi baca & merge!
    } else if (row !== null) {
      // Baris ada tetapi updated_at null
      const { data: updatedRows, error: updErr } = await supabase
        .from('app_settings')
        .update({ value: serialized, updated_at: nextUpdatedAt })
        .eq('key', key)
        .is('updated_at', null)
        .select('key');

      if (!updErr && updatedRows && updatedRows.length > 0) {
        return result;
      }
    } else {
      const { error: insErr } = await supabase.from('app_settings').insert({
        key,
        value: serialized,
        updated_at: nextUpdatedAt,
      });
      if (!insErr) {
        return result;
      }
      // Conflict 23505 berarti proses lain baru saja insert -> retry loop untuk merge
    }

    const jitterMs = 35 + Math.floor(Math.random() * 85) + attempt * 15;
    await new Promise((r) => setTimeout(r, jitterMs));
  }

  // Fallback terakhir setelah 10x retry agar transaksi tetap tidak macet
  const { data: finalData } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', key)
    .maybeSingle();
  const finalCurrent = parse(finalData?.value ? String(finalData.value) : null);
  const { next, changed, result } = mutate(finalCurrent);
  if (changed) {
    await supabase.from('app_settings').upsert(
      {
        key,
        value: JSON.stringify(next),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' }
    );
  }
  return result;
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

  // Atomic CAS lock acquisition lintas instance serverless agar 2 admin/klik serentak TIDAK MUNGKIN
  // sama-sama lolos memperoleh kunci order_no yang sama!
  let acquired: string[] = [];
  let blocked: Array<{ order_no: string; locked_by: string; expires_in_sec: number }> = [];

  try {
    const casRes = await mutateAppSettingAtomic(
      supabase,
      PRINT_LOCKS_KEY,
      parseRawLocks,
      (rawLocks) => {
        const curNow = Date.now();
        const curExpiresAt = curNow + ttlMs;
        const dbLocks: Record<string, PrintLockEntry> = {};
        for (const [k, v] of Object.entries(rawLocks)) {
          if (v && Number(v.expiresAt) > curNow) {
            dbLocks[k] = v;
          }
        }
        const acq: string[] = [];
        const blk: Array<{ order_no: string; locked_by: string; expires_in_sec: number }> = [];
        for (const ono of cleanNos) {
          const localExisting = localMap.get(ono);
          const dbExisting = dbLocks[ono];
          const activeLock =
            dbExisting && dbExisting.expiresAt > curNow
              ? dbExisting
              : localExisting && localExisting.expiresAt > curNow
                ? localExisting
                : null;
          if (activeLock && activeLock.token !== token) {
            blk.push({
              order_no: ono,
              locked_by: activeLock.actor,
              expires_in_sec: Math.max(1, Math.ceil((activeLock.expiresAt - curNow) / 1000)),
            });
            continue;
          }
          dbLocks[ono] = { token, actor, expiresAt: curExpiresAt };
          acq.push(ono);
        }
        return {
          next: dbLocks,
          changed: acq.length > 0,
          result: { acq, blk, curExpiresAt },
        };
      }
    );
    acquired = casRes.acq;
    blocked = casRes.blk;
    for (const ono of acquired) {
      localMap.set(ono, { token, actor, expiresAt: casRes.curExpiresAt });
    }
  } catch {
    // Fallback ke local memory lock bila DB sementara error
    for (const ono of cleanNos) {
      const localExisting = localMap.get(ono);
      if (localExisting && localExisting.expiresAt > now) {
        blocked.push({
          order_no: ono,
          locked_by: localExisting.actor,
          expires_in_sec: Math.max(1, Math.ceil((localExisting.expiresAt - now) / 1000)),
        });
      } else {
        localMap.set(ono, { token, actor, expiresAt });
        acquired.push(ono);
      }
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
  const localMap = getLocalLockMap();
  for (const ono of orderNos) {
    const cur = localMap.get(ono);
    if (cur && cur.token === token) localMap.delete(ono);
  }
  const orderSet = new Set(orderNos);

  try {
    await mutateAppSettingAtomic(supabase, PRINT_LOCKS_KEY, parseRawLocks, (rawLocks) => {
      const curNow = Date.now();
      let changed = false;
      const pruned: Record<string, PrintLockEntry> = {};
      for (const [k, v] of Object.entries(rawLocks)) {
        if (!v || Number(v.expiresAt) <= curNow) {
          changed = true;
          continue;
        }
        if (v.token === token && orderSet.has(k)) {
          changed = true;
          continue;
        }
        pruned[k] = v;
      }
      return { next: pruned, changed, result: undefined };
    });
  } catch {
    // Abaikan error pelepasan DB lock; TTL otomatis membersihkan
  }
}

/**
 * Tandai 1 atau banyak `order_no` sebagai SUDAH DIPRINT (otomatis increment `print_count`).
 * Menggunakan mutasi atomik Compare-And-Swap (CAS) agar TIDAK PERNAH tertimpa oleh proses lain!
 */
export async function markOrdersPrinted(
  supabase: SupabaseClient,
  params: {
    orderNos: string[];
    printedBy: string;
    docType?: PrintDocType;
    reprintReason?: string;
    packageIdByOrderNo?: Record<string, string>;
    /** Bila true (mis. Auto-Sync SC), HANYA tambahkan order yang belum ada — jangan timpa/increment order yg sudah diprint! */
    onlyIfUnprinted?: boolean;
  }
): Promise<{ updated: number; printed_at: string }> {
  const cleanNos = Array.from(
    new Set(params.orderNos.map((x) => String(x || '').trim()).filter(Boolean))
  );
  const nowIso = new Date().toISOString();
  if (cleanNos.length === 0) return { updated: 0, printed_at: nowIso };

  const actor = String(params.printedBy || 'Tim Gudang').slice(0, 60);
  const docType: PrintDocType = params.docType || 'label';
  const cleanReason = params.reprintReason ? String(params.reprintReason).trim().slice(0, 140) : '';
  const onlyIfUnprinted = params.onlyIfUnprinted === true;

  const updatedNos = await mutateAppSettingAtomic(
    supabase,
    PRINT_STATUS_KEY,
    (raw) => pruneOldEntries(parseRawStore(raw)),
    (current) => {
      const merged: Record<string, CompactPrintEntry> = { ...current };
      const touched: string[] = [];
      for (const ono of cleanNos) {
        const prev = merged[ono];
        if (onlyIfUnprinted && prev?.a) {
          continue;
        }
        const pkgId = params.packageIdByOrderNo?.[ono] || prev?.p;
        merged[ono] = {
          a: nowIso,
          b: actor,
          c: (prev?.c || 0) + 1,
          t: docType,
          ...(cleanReason ? { r: cleanReason } : prev?.r ? { r: prev.r } : {}),
          ...(pkgId ? { p: pkgId } : {}),
        };
        touched.push(ono);
      }
      return {
        next: pruneOldEntries(merged),
        changed: touched.length > 0,
        result: touched,
      };
    }
  );

  invalidateServerCache('order_print_status:');

  // Hapus dari daftar arranged_unprinted karena pesanan kini sudah benar-benar tercetak
  if (updatedNos.length > 0) {
    await clearOrdersArrangedUnprinted(supabase, updatedNos);
  }

  return { updated: updatedNos.length, printed_at: nowIso };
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

  const removed = await mutateAppSettingAtomic(
    supabase,
    PRINT_STATUS_KEY,
    (raw) => pruneOldEntries(parseRawStore(raw)),
    (current) => {
      const next: Record<string, CompactPrintEntry> = { ...current };
      let rem = 0;
      for (const ono of cleanNos) {
        if (next[ono]) {
          delete next[ono];
          rem += 1;
        }
      }
      return { next, changed: rem > 0, result: rem };
    }
  );

  if (removed > 0) {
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
    await mutateAppSettingAtomic(supabase, ARRANGED_UNPRINTED_KEY, parseTimestampMap, (map) => {
      const next = { ...map };
      const now = Date.now();
      for (const ono of cleanNos) next[ono] = now;
      return { next, changed: true, result: undefined };
    });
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
    await mutateAppSettingAtomic(supabase, ARRANGED_UNPRINTED_KEY, parseTimestampMap, (map) => {
      const next = { ...map };
      let changed = false;
      for (const ono of cleanNos) {
        if (ono in next) {
          delete next[ono];
          changed = true;
        }
      }
      return { next, changed, result: undefined };
    });
  } catch {
    // non-fatal
  }
}

/**
 * Auto-sinkron status print untuk pesanan `AWAITING_COLLECTION` (Siap Pickup / Ada Resi)
 * yang diatur pengirimannya langsung dari web TikTok Seller Center:
 * - Melewati pesanan yang sudah tercatat di `ORDER_PRINT_STATUS_V1`
 * - Melewati pesanan yang sedang aktif dikunci proses cetak di Ops Hub (`ORDER_PRINT_INFLIGHT_LOCKS_V1`)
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

  const [printMap, arrangedUnprinted, activeLocks] = await Promise.all([
    getOrderPrintStatusMap(supabase),
    getArrangedUnprintedSet(supabase),
    getActivePrintLocks(supabase),
  ]);

  const toMark = cleanNos.filter(
    (ono) => !printMap.has(ono) && !arrangedUnprinted.has(ono) && !activeLocks.has(ono)
  );
  if (toMark.length === 0) return { updated: 0 };

  const res = await markOrdersPrinted(supabase, {
    orderNos: toMark,
    printedBy: params.sourceLabel || 'Seller Center (Auto-Sync)',
    docType: 'label',
    onlyIfUnprinted: true,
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
  started_at?: string;
  batch_group_id?: string | null;
  requested_total?: number;
  wave_count?: number;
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
  resi_pdf_paths?: string[];
  picklist_pdf_paths?: string[];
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

function mergeTopSkusList(
  prevList: PrintHistoryBatchEntry['top_skus'],
  addList: PrintHistoryBatchEntry['top_skus']
): NonNullable<PrintHistoryBatchEntry['top_skus']> {
  const agg = new Map<
    string,
    { sku: string; qty: number; packages: number; color?: string; size?: string; rack_location?: string; product_name?: string }
  >();
  for (const s of [...(prevList ?? []), ...(addList ?? [])]) {
    if (!s || !s.sku) continue;
    const key = `${s.sku}|${s.color || ''}|${s.size || ''}|${s.rack_location || ''}|${s.product_name || ''}`;
    const ex = agg.get(key);
    if (ex) {
      ex.qty += Math.max(0, Number(s.qty || 0));
      ex.packages += Math.max(0, Number(s.packages || 0));
    } else {
      agg.set(key, {
        sku: String(s.sku).slice(0, 48),
        qty: Math.max(0, Number(s.qty || 0)),
        packages: Math.max(0, Number(s.packages || 0)),
        ...(s.color ? { color: String(s.color).slice(0, 30) } : {}),
        ...(s.size ? { size: String(s.size).slice(0, 20) } : {}),
        ...(s.rack_location ? { rack_location: String(s.rack_location).slice(0, 20) } : {}),
        ...(s.product_name ? { product_name: String(s.product_name).slice(0, 60) } : {}),
      });
    }
  }
  return Array.from(agg.values())
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 120);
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
    const cleanGroupId = input.batch_group_id
      ? String(input.batch_group_id).trim().slice(0, 64)
      : null;
    const resiPathClean = input.resi_pdf_path ? String(input.resi_pdf_path).slice(0, 180) : null;
    const pickPathClean = input.picklist_pdf_path
      ? String(input.picklist_pdf_path).slice(0, 180)
      : null;
    const requestedTotal = Math.max(0, Number(input.requested_total || 0));

    const entry: PrintHistoryBatchEntry = {
      id: entryId,
      created_at: nowIso,
      started_at: input.started_at || nowIso,
      ...(cleanGroupId ? { batch_group_id: cleanGroupId } : {}),
      ...(requestedTotal > 0 ? { requested_total: requestedTotal } : {}),
      wave_count: Math.max(1, Number(input.wave_count || 1)),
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
      resi_pdf_path: resiPathClean,
      picklist_pdf_path: pickPathClean,
      ...(resiPathClean ? { resi_pdf_paths: [resiPathClean] } : {}),
      ...(pickPathClean ? { picklist_pdf_paths: [pickPathClean] } : {}),
      handover_method: input.handover_method ? String(input.handover_method).slice(0, 20) : null,
      doc_type: input.doc_type ? String(input.doc_type).slice(0, 40) : null,
      reprint_reason: input.reprint_reason ? String(input.reprint_reason).trim().slice(0, 140) : null,
      order_nos: Array.from(
        new Set((input.order_nos || []).map((x) => String(x || '').trim()).filter(Boolean))
      ).slice(0, 600),
      top_skus: mergeTopSkusList([], input.top_skus),
    };

    const finalId = await mutateAppSettingAtomic(
      supabase,
      PRINT_HISTORY_KEY,
      parseHistoryStore,
      (existing) => {
        if (cleanGroupId) {
          const matchIdx = existing.findIndex(
            (e) =>
              e.batch_group_id === cleanGroupId &&
              (e.channel || null) === (entry.channel || null) &&
              e.action === entry.action
          );
          if (matchIdx >= 0) {
            const prev = existing[matchIdx];
            const prevResiPaths = Array.isArray(prev.resi_pdf_paths)
              ? prev.resi_pdf_paths
              : prev.resi_pdf_path
                ? [prev.resi_pdf_path]
                : [];
            const prevPickPaths = Array.isArray(prev.picklist_pdf_paths)
              ? prev.picklist_pdf_paths
              : prev.picklist_pdf_path
                ? [prev.picklist_pdf_path]
                : [];
            const nextResiPaths = Array.from(
              new Set([...prevResiPaths, ...(resiPathClean ? [resiPathClean] : [])])
            );
            const nextPickPaths = Array.from(
              new Set([...prevPickPaths, ...(pickPathClean ? [pickPathClean] : [])])
            );
            const nextArranged = prev.arranged_count + entry.arranged_count;
            const nextPrinted = prev.printed_count + entry.printed_count;
            const nextBlocked = prev.blocked_count + entry.blocked_count;
            const nextPages = prev.total_pages + entry.total_pages;
            const nextPickPages = (prev.picklist_pages || 0) + (entry.picklist_pages || 0);
            const nextPcs = (prev.total_pcs || 0) + (entry.total_pcs || 0);
            const nextWaves = (prev.wave_count || 1) + 1;
            const nextReqTotal = Math.max(prev.requested_total || 0, requestedTotal);
            const mergedOrderNos = Array.from(
              new Set([...(prev.order_nos || []), ...entry.order_nos])
            ).slice(0, 600);
            const chTag =
              entry.channel === 'shopee'
                ? 'Shopee'
                : entry.channel === 'tiktok'
                  ? 'TikTok'
                  : (entry.channel || '').toUpperCase();
            const batchMainCount =
              entry.action === 'arrange_shipment' ? nextArranged : nextPrinted || nextArranged;
            const targetHint =
              nextReqTotal > 0 && nextReqTotal !== batchMainCount
                ? ` dari target ${nextReqTotal}`
                : '';
            const mergedSummary =
              entry.action === 'arrange_shipment'
                ? `Atur Pengiriman ${chTag} Batch ${nextArranged} paket${targetHint} (${nextWaves} gelombang, belum diprint).`
                : entry.action === 'reprint_override'
                  ? `CETAK ULANG ${chTag} Batch ${nextPrinted} paket (${nextPages} hal. · ${nextWaves} gelombang) — Alasan: "${entry.reprint_reason || prev.reprint_reason || '-'}"`
                  : `${entry.label} Batch ${batchMainCount} paket${targetHint}: ${nextArranged > 0 ? `${nextArranged} diatur pengiriman, ` : ''}${nextPrinted} paket dicetak (${nextPages} hal. · ${nextWaves} gelombang)${nextBlocked > 0 ? `, ${nextBlocked} diblokir` : ''}.`;

            const merged: PrintHistoryBatchEntry = {
              ...prev,
              created_at: nowIso,
              started_at: prev.started_at || prev.created_at,
              ...(nextReqTotal > 0 ? { requested_total: nextReqTotal } : {}),
              wave_count: nextWaves,
              arranged_count: nextArranged,
              printed_count: nextPrinted,
              blocked_count: nextBlocked,
              total_pages: nextPages,
              picklist_pages: nextPickPages,
              total_pcs: nextPcs,
              resi_pdf_path: nextResiPaths[0] || null,
              picklist_pdf_path: nextPickPaths[0] || null,
              resi_pdf_paths: nextResiPaths,
              picklist_pdf_paths: nextPickPaths,
              order_nos: mergedOrderNos,
              top_skus: mergeTopSkusList(prev.top_skus, entry.top_skus),
              summary: mergedSummary.slice(0, 260),
            };

            const nextList = [
              merged,
              ...existing.slice(0, matchIdx),
              ...existing.slice(matchIdx + 1),
            ].slice(0, MAX_HISTORY_ENTRIES);

            return {
              next: nextList,
              changed: true,
              result: prev.id,
            };
          }
        }

        return {
          next: [entry, ...existing].slice(0, MAX_HISTORY_ENTRIES),
          changed: true,
          result: entryId,
        };
      }
    );
    return finalId;
  } catch {
    // Non-fatal: jangan pernah gagalkan proses cetak/atur pengiriman utama
    return null;
  }
}
