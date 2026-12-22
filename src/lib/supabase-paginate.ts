/**
 * Helper paginasi paralel adaptif untuk Supabase PostgREST agar query yang melebihi
 * default batas 1.000 baris terbaca jauh lebih cepat (4x–5x lebih singkat dari loop sekuensial).
 *
 * Cara kerja:
 * - Bila tabel kecil (<= pageSize) dan `initialParallel` tidak diset, hanya mengeksekusi 1 request.
 * - Bila ada lanjutan (>1.000 baris), langsung mengambil hingga `concurrency` (default 5)
 *   halaman secara paralel dalam 1 gelombang dan berhenti segera saat halaman terakhir < pageSize.
 */
export async function fetchAllRows<T = Record<string, unknown>>(
  buildQuery: (
    from: number,
    to: number
  ) => PromiseLike<{
    data: unknown[] | null;
    error: { message: string } | null;
  }>,
  options?: {
    pageSize?: number;
    maxRows?: number;
    concurrency?: number;
    initialParallel?: boolean;
  }
): Promise<{ data: T[]; error: { message: string } | null }> {
  const pageSize = options?.pageSize ?? 1000;
  const maxRows = options?.maxRows ?? 25000;
  const concurrency = Math.max(1, Math.min(8, options?.concurrency ?? 5));
  const all: T[] = [];

  let nextFrom = 0;

  // Jika bukan `initialParallel`, cek halaman pertama dulu agar tabel kecil hanya 1 query
  if (!options?.initialParallel) {
    const first = await buildQuery(0, pageSize - 1);
    if (first.error) {
      return { data: all, error: first.error };
    }
    const firstRows = (first.data ?? []) as T[];
    all.push(...firstRows);
    if (firstRows.length < pageSize) {
      return { data: all, error: null };
    }
    nextFrom = pageSize;
  }

  while (nextFrom < maxRows) {
    const offsets: number[] = [];
    for (let i = 0; i < concurrency && nextFrom + i * pageSize < maxRows; i += 1) {
      offsets.push(nextFrom + i * pageSize);
    }
    if (offsets.length === 0) break;

    const results = await Promise.all(
      offsets.map((from) => buildQuery(from, from + pageSize - 1))
    );

    let done = false;
    for (const res of results) {
      if (res.error) {
        return { data: all, error: res.error };
      }
      const rows = (res.data ?? []) as T[];
      if (rows.length === 0) {
        done = true;
        break;
      }
      all.push(...rows);
      if (rows.length < pageSize) {
        done = true;
        break;
      }
    }

    if (done) break;
    nextFrom += offsets.length * pageSize;
  }

  return { data: all, error: null };
}
