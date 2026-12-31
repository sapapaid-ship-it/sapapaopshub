import { invalidatePersistentL1 } from './persistent-cache';

/**
 * Lightweight server-side in-memory LRU TTL cache with singleflight (in-flight deduplication).
 * Mempercepat perpindahan tab, filter, dan navigasi antar halaman hingga 10x–100x
 * tanpa membebani Supabase dengan query 10.000+ baris berulang-ulang.
 */
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const store = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
const MAX_CACHE_ENTRIES = 200;

function pruneExpired() {
  const now = Date.now();
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) store.delete(k);
  }
  while (store.size > MAX_CACHE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

export async function getOrComputeCached<T>(
  key: string,
  ttlMs: number,
  compute: () => Promise<T>
): Promise<T> {
  const now = Date.now();
  const hit = store.get(key) as CacheEntry<T> | undefined;
  if (hit && hit.expiresAt > now) {
    // True LRU touch: pindahkan entri aktif ke posisi terbaru agar dataset berat tidak tergusur filter halaman
    store.delete(key);
    store.set(key, hit);
    return hit.value;
  }

  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running) {
    return running;
  }

  const promise = compute()
    .then((val) => {
      pruneExpired();
      store.delete(key);
      store.set(key, { value: val, expiresAt: Date.now() + ttlMs });
      return val;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}

export function invalidateServerCache(prefix?: string) {
  invalidatePersistentL1(prefix);
  if (!prefix) {
    store.clear();
    return;
  }
  for (const k of Array.from(store.keys())) {
    if (k.startsWith(prefix)) {
      store.delete(k);
    }
  }
}
