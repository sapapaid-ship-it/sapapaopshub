'use client';

interface TablePaginationProps {
  totalItems: number;
  page: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  itemLabel?: string;
}

export default function TablePagination({
  totalItems,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  itemLabel = 'data',
}: TablePaginationProps) {
  if (totalItems <= 0) return null;

  const effectiveSize = pageSize <= 0 ? totalItems : pageSize;
  const totalPages = Math.max(1, Math.ceil(totalItems / effectiveSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * effectiveSize + 1;
  const endIdx = Math.min(totalItems, safePage * effectiveSize);

  return (
    <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
      <div className="flex items-center gap-2">
        <span>
          Menampilkan <strong>{startIdx}–{endIdx}</strong> dari{' '}
          <strong>{totalItems.toLocaleString('id-ID')}</strong> {itemLabel}
        </span>
        <select
          value={pageSize}
          onChange={(e) => {
            onPageSizeChange(Number(e.target.value));
            onPageChange(1);
          }}
          className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700"
        >
          <option value={50}>50 / hal</option>
          <option value={100}>100 / hal</option>
          <option value={200}>200 / hal</option>
          <option value={0}>Semua</option>
        </select>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(1)}
            className="px-2 py-1 rounded-lg border border-slate-200 bg-white font-semibold hover:bg-slate-100 disabled:opacity-40"
          >
            «
          </button>
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white font-semibold hover:bg-slate-100 disabled:opacity-40"
          >
            Sebelumnya
          </button>
          <span className="px-2 font-semibold text-slate-700">
            Hal {safePage} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
            className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white font-semibold hover:bg-slate-100 disabled:opacity-40"
          >
            Berikutnya
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(totalPages)}
            className="px-2 py-1 rounded-lg border border-slate-200 bg-white font-semibold hover:bg-slate-100 disabled:opacity-40"
          >
            »
          </button>
        </div>
      )}
    </div>
  );
}
