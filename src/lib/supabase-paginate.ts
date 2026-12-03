/**
 * Helper paginasi untuk Supabase PostgREST agar query yang melebihi default
 * batas 1.000 baris tetap terbaca lengkap (tanpa terpotong diam-diam).
 * Jika jumlah baris <= pageSize, hanya mengeksekusi 1 request.
 */
export async function fetchAllRows<T = Record<string, unknown>>(
  buildQuery: (
    from: number,
    to: number
  ) => PromiseLike<{
    data: unknown[] | null;
    error: { message: string } | null;
  }>,
  options?: { pageSize?: number; maxRows?: number }
): Promise<{ data: T[]; error: { message: string } | null }> {
  const pageSize = options?.pageSize ?? 1000;
  const maxRows = options?.maxRows ?? 25000;
  const all: T[] = [];

  for (let from = 0; from < maxRows; from += pageSize) {
    const to = from + pageSize - 1;
    const res = await buildQuery(from, to);
    if (res.error) {
      return { data: all, error: res.error };
    }
    const rows = (res.data ?? []) as T[];
    if (rows.length === 0) break;
    all.push(...rows);
    if (rows.length < pageSize) break;
  }

  return { data: all, error: null };
}
