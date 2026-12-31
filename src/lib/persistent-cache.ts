import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

interface L1Entry<T> {
  data: T;
  savedAt: number;
}

interface StoredSnapshot<T> {
  savedAt: number;
  data: T;
}

const g = globalThis as unknown as {
  __sapapaPersistentL1?: Map<string, L1Entry<unknown>>;
  __sapapaPersistentInflight?: Map<string, Promise<unknown>>;
  __sapapaPersistentRevalidating?: Set<string>;
};

const l1Store = (g.__sapapaPersistentL1 ??= new Map<string, L1Entry<unknown>>());
const inflightStore = (g.__sapapaPersistentInflight ??= new Map<string, Promise<unknown>>());
const revalidatingSet = (g.__sapapaPersistentRevalidating ??= new Set<string>());

const MAX_L1_ENTRIES = 120;
const MAX_PERSIST_BYTES = 450_000; // Jaga app_settings tetap super ramping & cepat (<450 KB/row)
const KEY_PREFIX = 'PCACHE_V1:';

function setL1<T>(key: string, data: T, savedAt = Date.now()) {
  if (l1Store.size >= MAX_L1_ENTRIES) {
    const oldest = l1Store.keys().next().value;
    if (oldest !== undefined) l1Store.delete(oldest);
  }
  l1Store.set(key, { data, savedAt });
}

async function writeL2Snapshot<T>(
  supabase: SupabaseClient,
  dbKey: string,
  data: T,
  savedAt: number
): Promise<void> {
  try {
    const serialized = JSON.stringify({ savedAt, data } satisfies StoredSnapshot<T>);
    if (serialized.length > MAX_PERSIST_BYTES) return;
    await supabase.from('app_settings').upsert(
      {
        key: dbKey,
        value: serialized,
        updated_at: new Date(savedAt).toISOString(),
      },
      { onConflict: 'key' }
    );
  } catch {
    // Non-fatal: cache write failure tidak pernah memutus respons utama
  }
}

async function readL2Snapshot<T>(
  supabase: SupabaseClient,
  dbKey: string
): Promise<StoredSnapshot<T> | null> {
  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', dbKey)
      .maybeSingle();
    if (error || !data?.value) return null;
    const parsed =
      typeof data.value === 'string'
        ? (JSON.parse(data.value) as StoredSnapshot<T>)
        : (data.value as StoredSnapshot<T>);
    if (!parsed || typeof parsed.savedAt !== 'number' || parsed.data === undefined) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function scheduleBackgroundRevalidate<T>(
  supabase: SupabaseClient,
  key: string,
  dbKey: string,
  compute: () => Promise<T>
) {
  if (revalidatingSet.has(key)) return;
  revalidatingSet.add(key);

  const task = async () => {
    try {
      const fresh = await compute();
      const now = Date.now();
      setL1(key, fresh, now);
      await writeL2Snapshot(supabase, dbKey, fresh, now);
    } catch {
      // Abaikan kegagalan background refresh; snapshot sebelumnya tetap aman
    } finally {
      revalidatingSet.delete(key);
    }
  };

  try {
    after(task);
  } catch {
    // Fallback bila dipanggil di luar request context Next.js
    void task();
  }
}

/**
 * Cache 2-Lapisan Persisten dengan Stale-While-Revalidate (SWR) lintas semua Vercel Lambda:
 * - L1 (RAM Lambda): 0 ms bila hangat (< freshMs).
 * - L2 (1 baris `app_settings` di Supabase): ~35-60 ms lintas cold-start / antar-route / antar-user!
 *   - Bila umur <= freshMs -> langsung kembalikan.
 *   - Bila freshMs < umur <= staleMs -> kembalikan INSTAN (~40 ms) dan segarkan di belakang layar via Next.js `after()`!
 *   - Bila > staleMs atau belum ada -> hitung segar lalu simpan ke L1 + L2.
 */
export async function getOrComputePersistentCache<T>(
  supabase: SupabaseClient,
  key: string,
  compute: () => Promise<T>,
  options?: {
    freshMs?: number;
    staleMs?: number;
    bypass?: boolean;
  }
): Promise<T> {
  const freshMs = options?.freshMs ?? 180_000; // 3 menit fresh
  const staleMs = options?.staleMs ?? 1_800_000; // 30 menit SWR instan
  const dbKey = `${KEY_PREFIX}${key}`;
  const now = Date.now();

  if (!options?.bypass) {
    // 1. Cek L1 (RAM)
    const l1 = l1Store.get(key) as L1Entry<T> | undefined;
    if (l1) {
      const age = now - l1.savedAt;
      if (age <= freshMs) {
        return l1.data;
      }
      if (age <= staleMs) {
        scheduleBackgroundRevalidate(supabase, key, dbKey, compute);
        return l1.data;
      }
    }

    // 2. Cek L2 (Shared persistent snapshot di Supabase app_settings — ~40ms)
    const l2 = await readL2Snapshot<T>(supabase, dbKey);
    if (l2) {
      const age = now - l2.savedAt;
      if (age <= freshMs) {
        setL1(key, l2.data, l2.savedAt);
        return l2.data;
      }
      if (age <= staleMs) {
        setL1(key, l2.data, l2.savedAt);
        scheduleBackgroundRevalidate(supabase, key, dbKey, compute);
        return l2.data;
      }
    }
  }

  // 3. Singleflight deduplication saat benar-benar cold miss
  const existing = inflightStore.get(key) as Promise<T> | undefined;
  if (existing) return existing;

  const p = (async () => {
    const fresh = await compute();
    const ts = Date.now();
    setL1(key, fresh, ts);
    // Simpan L2 secara non-blocking agar respon tidak menunggu write upsert
    try {
      after(() => writeL2Snapshot(supabase, dbKey, fresh, ts));
    } catch {
      void writeL2Snapshot(supabase, dbKey, fresh, ts);
    }
    return fresh;
  })().finally(() => {
    inflightStore.delete(key);
  });

  inflightStore.set(key, p);
  return p;
}

export function invalidatePersistentL1(prefix?: string) {
  if (!prefix) {
    l1Store.clear();
    return;
  }
  for (const k of Array.from(l1Store.keys())) {
    if (k.startsWith(prefix)) l1Store.delete(k);
  }
}

export async function invalidatePersistentPrefix(
  supabase: SupabaseClient,
  prefix: string
): Promise<void> {
  invalidatePersistentL1(prefix);
  try {
    await supabase
      .from('app_settings')
      .delete()
      .like('key', `${KEY_PREFIX}${prefix}%`);
  } catch {
    // non-fatal
  }
}
