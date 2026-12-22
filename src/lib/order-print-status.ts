import type { SupabaseClient } from '@supabase/supabase-js';

// ============================================================================
// PERSISTENT ORDER LABEL / SLIP PRINT STATUS STORE (Zero SQL Migration!)
// Tersimpan ringan di `app_settings` key = 'ORDER_PRINT_STATUS_V1'
// ============================================================================

const PRINT_STATUS_KEY = 'ORDER_PRINT_STATUS_V1';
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
}

export interface OrderPrintInfo {
  is_printed: boolean;
  printed_at: string | null;
  printed_by: string | null;
  print_count: number;
  doc_type: PrintDocType | null;
}

export type OrderPrintMap = Map<string, OrderPrintInfo>;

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
      });
    }
  } catch {
    // Fallback aman: anggap belum ada yang dicetak jika gagal baca
  }
  return out;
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

  for (const ono of cleanNos) {
    const prev = current[ono];
    current[ono] = {
      a: nowIso,
      b: actor,
      c: (prev?.c || 0) + 1,
      t: docType,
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

  return { updated: cleanNos.length, printed_at: nowIso };
}

/**
 * Reset 1 atau banyak `order_no` kembali ke BELUM DIPRINT (misal perlu cetak ulang batch).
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
  }

  return { updated: removed };
}
