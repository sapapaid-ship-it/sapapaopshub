'use client';

import { useMemo, useState } from 'react';
import {
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Download,
  Link2,
  AlertCircle,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';

interface VariantOption {
  id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  stock_qty: number;
  harga_jual_shopee?: number;
  harga_jual_tiktok?: number;
  harga_fix?: number;
}

interface FuzzySuggestion {
  variant_id: string;
  sku: string;
  product_name: string;
  score: number;
}

interface AuditedListingRow {
  rowId: string;
  channel: 'shopee' | 'tiktok' | 'lazada';
  product_name: string;
  variation: string;
  marketplace_sku: string;
  marketplace_item_id: string;
  marketplace_model_id: string;
  marketplace_stock: number;
  marketplace_price: number;
  matched_variant: VariantOption | null;
  status: 'matched_ok' | 'price_diff' | 'stock_diff' | 'unmapped';
  suggestions: FuzzySuggestion[];
  selected_variant_id: string;
}

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9/\s]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 1);
}

function computeFuzzyScore(queryText: string, v: VariantOption): number {
  const qTokens = new Set(tokenize(queryText));
  if (qTokens.size === 0) return 0;
  const targetTokens = tokenize(`${v.sku} ${v.product_name} ${v.color} ${v.size}`);
  let hits = 0;
  for (const t of targetTokens) {
    if (qTokens.has(t)) hits += 1;
  }
  const qLow = queryText.toLowerCase();
  let bonus = 0;
  if (v.color && v.color !== '-' && qLow.includes(v.color.toLowerCase())) bonus += 20;
  if (v.size && v.size !== '-' && qLow.includes(v.size.toLowerCase())) bonus += 15;
  if (v.product_name && qLow.includes(v.product_name.toLowerCase())) bonus += 35;

  const base = targetTokens.length > 0 ? (hits / Math.max(2, targetTokens.length)) * 65 : 0;
  return Math.min(99, Math.round(base + bonus));
}

function pickField(obj: Record<string, unknown>, keys: string[]): string {
  for (const [k, v] of Object.entries(obj)) {
    const kl = k.toLowerCase().trim();
    if (keys.some((pat) => kl.includes(pat))) {
      const val = String(v ?? '').trim();
      if (val) return val;
    }
  }
  return '';
}

export default function CatalogFuzzyAuditPanel({
  variants,
  onMappingSaved,
}: {
  variants: VariantOption[];
  onMappingSaved: () => Promise<void> | void;
}) {
  const [channel, setChannel] = useState<'shopee' | 'tiktok' | 'lazada'>('shopee');
  const [rows, setRows] = useState<AuditedListingRow[]>([]);
  const [filterStatus, setFilterStatus] = useState<'all' | 'unmapped' | 'price_diff' | 'stock_diff'>('all');
  const [search, setSearch] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const variantBySku = useMemo(() => {
    const map = new Map<string, VariantOption>();
    for (const v of variants) {
      map.set(v.sku.trim().toUpperCase(), v);
      map.set(v.sku.replace(/\s+/g, '').toUpperCase(), v);
    }
    return map;
  }, [variants]);

  async function handleFileUpload(file: File) {
    setFeedback(null);
    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', raw: true });
      const ws = wb.Sheets[wb.SheetNames[0]];
      if (!ws) return;
      const grid = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });

      const audited: AuditedListingRow[] = [];
      for (let i = 0; i < Math.min(grid.length, 3000); i++) {
        const raw = grid[i];
        const mpSku = pickField(raw, ['sku', 'kode variasi', 'seller sku', 'nomor referensi sku']).toUpperCase();
        const prodName = pickField(raw, ['nama produk', 'product name', 'nama barang']);
        const variation = pickField(raw, ['variasi', 'nama variasi', 'sku name', 'variation']);
        if (!mpSku && !prodName) continue;

        const itemId = pickField(raw, ['kode produk', 'product id', 'item id']);
        const modelId = pickField(raw, ['kode variasi', 'sku id', 'model id']);
        const stockRaw = pickField(raw, ['stok', 'stock', 'quantity']);
        const priceRaw = pickField(raw, ['harga', 'price']);
        const mpStock = Math.max(0, Math.round(Number(stockRaw.replace(/[^\d.-]/g, '')) || 0));
        const mpPrice = Math.max(0, Math.round(Number(priceRaw.replace(/[^\d.-]/g, '')) || 0));

        const matched =
          (mpSku ? variantBySku.get(mpSku) || variantBySku.get(mpSku.replace(/\s+/g, '')) : undefined) ||
          null;

        let status: AuditedListingRow['status'] = 'unmapped';
        let suggestions: FuzzySuggestion[] = [];

        if (matched) {
          const masterPrice =
            channel === 'tiktok'
              ? Number(matched.harga_jual_tiktok || matched.harga_fix || 0)
              : Number(matched.harga_jual_shopee || matched.harga_fix || 0);
          if (mpPrice > 0 && masterPrice > 0 && Math.abs(mpPrice - masterPrice) > 500) {
            status = 'price_diff';
          } else if (mpStock !== matched.stock_qty) {
            status = 'stock_diff';
          } else {
            status = 'matched_ok';
          }
        } else {
          const query = `${mpSku} ${prodName} ${variation}`;
          suggestions = variants
            .map((v) => ({
              variant_id: v.id,
              sku: v.sku,
              product_name: v.product_name,
              score: computeFuzzyScore(query, v),
            }))
            .filter((s) => s.score >= 30)
            .sort((a, b) => b.score - a.score)
            .slice(0, 3);
        }

        audited.push({
          rowId: `aud-${i}`,
          channel,
          product_name: prodName || mpSku,
          variation: variation || '-',
          marketplace_sku: mpSku || `${prodName} - ${variation}`,
          marketplace_item_id: itemId,
          marketplace_model_id: modelId,
          marketplace_stock: mpStock,
          marketplace_price: mpPrice,
          matched_variant: matched,
          status,
          suggestions,
          selected_variant_id: suggestions[0]?.score >= 70 ? suggestions[0].variant_id : '',
        });
      }

      setRows(audited);
      setFeedback({
        type: 'success',
        text: `Audit selesai (${file.name}): ${audited.length} varian marketplace dianalisa terhadap ${variants.length} Master SKU.`,
      });
    } catch {
      setFeedback({ type: 'error', text: 'Gagal membaca file Mass Update marketplace.' });
    }
  }

  async function handleBindMapping(row: AuditedListingRow) {
    const v = variants.find((x) => x.id === row.selected_variant_id);
    if (!v) return;
    setSavingId(row.rowId);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sku-mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: row.channel,
          marketplace_sku: row.marketplace_sku,
          marketplace_item_id: row.marketplace_item_id || null,
          marketplace_model_id: row.marketplace_model_id || null,
          marketplace_product_name: row.product_name,
          mapping_type: 'single',
          components: [
            {
              variant_id: v.id,
              sku: v.sku,
              product_name: v.product_name,
              qty: 1,
            },
          ],
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setRows((prev) =>
          prev.map((r) =>
            r.rowId === row.rowId
              ? { ...r, matched_variant: v, status: 'matched_ok' }
              : r
          )
        );
        setFeedback({
          type: 'success',
          text: `SKU Marketplace "${row.marketplace_sku}" berhasil ditautkan ke Master "${v.sku}"!`,
        });
        await onMappingSaved();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan mapping.' });
      }
    } finally {
      setSavingId(null);
    }
  }

  const summary = useMemo(() => {
    const unmapped = rows.filter((r) => r.status === 'unmapped').length;
    const priceDiff = rows.filter((r) => r.status === 'price_diff').length;
    const stockDiff = rows.filter((r) => r.status === 'stock_diff').length;
    const strongSuggest = rows.filter(
      (r) => r.status === 'unmapped' && (r.suggestions[0]?.score ?? 0) >= 85
    ).length;
    return { total: rows.length, unmapped, priceDiff, stockDiff, strongSuggest };
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (filterStatus !== 'all' && r.status !== filterStatus) return false;
      if (!q) return true;
      return (
        r.marketplace_sku.toLowerCase().includes(q) ||
        r.product_name.toLowerCase().includes(q) ||
        r.variation.toLowerCase().includes(q)
      );
    });
  }, [rows, filterStatus, search]);

  async function handleExportExcel() {
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.json_to_sheet(
      filtered.map((r) => ({
        Marketplace: r.channel.toUpperCase(),
        'SKU Marketplace': r.marketplace_sku,
        'Nama Produk': r.product_name,
        Variasi: r.variation,
        'Stok Marketplace': r.marketplace_stock,
        'Stok Sistem': r.matched_variant?.stock_qty ?? '-',
        'Harga Display': r.marketplace_price,
        Status: r.status,
        'Saran SKU 1': r.suggestions[0] ? `${r.suggestions[0].sku} (${r.suggestions[0].score}%)` : '-',
        'Saran SKU 2': r.suggestions[1] ? `${r.suggestions[1].sku} (${r.suggestions[1].score}%)` : '-',
        'Saran SKU 3': r.suggestions[2] ? `${r.suggestions[2].sku} (${r.suggestions[2].score}%)` : '-',
      }))
    );
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Audit Katalog & Lengkapi SKU');
    XLSX.writeFile(wb, `Audit_Lengkapi_SKU_${channel}.xlsx`);
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#141413] flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-700" />
            Audit &ldquo;Stok &amp; Harga Marketplace&rdquo; + Wizard Fuzzy &ldquo;Lengkapi SKU&rdquo;
          </h3>
          <p className="text-xs text-[#6B675E] mt-0.5">
            Unggah file <strong>Mass Update</strong> Shopee / TikTok / Lazada untuk mendeteksi selisih harga display, selisih stok etalase vs gudang, dan melengkapi SKU belum terhubung dengan Saran Top-3 (skor 0–100%).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={channel}
            onChange={(e) => setChannel(e.target.value as typeof channel)}
            className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs bg-white font-semibold"
          >
            <option value="shopee">Shopee Mass Update</option>
            <option value="tiktok">TikTok Sales Template</option>
            <option value="lazada">Lazada Stok &amp; Harga</option>
          </select>
          <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold cursor-pointer hover:bg-neutral-800">
            <UploadCloud className="w-3.5 h-3.5" />
            Upload Excel Mass Update
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFileUpload(f);
                e.target.value = '';
              }}
            />
          </label>
          {rows.length > 0 && (
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
            >
              <Download className="w-3.5 h-3.5" />
              Export Audit
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-3 text-xs flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {rows.length > 0 && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { label: 'Total Varian Diperiksa', val: summary.total, cls: 'text-[#141413]' },
              { label: 'Belum Terhubung Master', val: summary.unmapped, cls: 'text-rose-700' },
              { label: 'Saran Kuat (Skor ≥85%)', val: summary.strongSuggest, cls: 'text-emerald-700' },
              { label: 'Harga Display Beda', val: summary.priceDiff, cls: 'text-amber-700' },
              { label: 'Stok Etalase ≠ Gudang', val: summary.stockDiff, cls: 'text-indigo-700' },
            ].map((k) => (
              <div key={k.label} className="bg-white rounded-2xl border border-[#E6E3DC] p-3.5">
                <p className="text-[10px] font-semibold uppercase text-[#6B675E]">{k.label}</p>
                <p className={`text-xl font-bold font-mono mt-1 ${k.cls}`}>
                  {k.val.toLocaleString('id-ID')}
                </p>
              </div>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', `Semua (${rows.length})`],
                  ['unmapped', `Belum Terhubung (${summary.unmapped})`],
                  ['price_diff', `Harga Beda (${summary.priceDiff})`],
                  ['stock_diff', `Stok Beda (${summary.stockDiff})`],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFilterStatus(k)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    filterStatus === k
                      ? 'bg-[#141413] text-white'
                      : 'bg-[#FAF9F7] text-[#524F48] hover:bg-[#F4F2ED]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari produk / SKU marketplace..."
              className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs w-60"
            />
          </div>

          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 bg-[#FAF9F7] z-10">
                  <tr className="border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-2.5 px-3 text-left">Listing Marketplace</th>
                    <th className="py-2.5 px-2 text-right">Stok MP / Gudang</th>
                    <th className="py-2.5 px-2 text-right">Harga Display</th>
                    <th className="py-2.5 px-3 text-left">Status / Saran Top-3 Master SKU</th>
                    <th className="py-2.5 px-3 text-right">Tautkan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC]">
                  {filtered.slice(0, 150).map((r) => (
                    <tr key={r.rowId} className="hover:bg-[#FAF9F7]">
                      <td className="py-2 px-3">
                        <p className="font-mono font-bold text-[#141413]">{r.marketplace_sku}</p>
                        <p className="text-[11px] text-[#524F48] line-clamp-1">{r.product_name}</p>
                        <p className="text-[10px] text-[#6B675E]">Variasi: {r.variation}</p>
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className="font-bold">{r.marketplace_stock}</span> /{' '}
                        <span className="text-[#6B675E]">{r.matched_variant?.stock_qty ?? '-'}</span>
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">
                        {r.marketplace_price > 0 ? formatRupiah(r.marketplace_price) : '-'}
                      </td>
                      <td className="py-2 px-3">
                        {r.matched_variant ? (
                          <div className="space-y-0.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                r.status === 'matched_ok'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : r.status === 'price_diff'
                                    ? 'bg-amber-50 text-amber-800'
                                    : 'bg-indigo-50 text-indigo-700'
                              }`}
                            >
                              {r.status === 'matched_ok' ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <AlertTriangle className="w-3 h-3" />
                              )}
                              {r.matched_variant.sku}
                            </span>
                            {r.status === 'price_diff' && (
                              <p className="text-[10px] text-amber-800">
                                Beda harga display vs Master
                              </p>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <select
                              value={r.selected_variant_id}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x) =>
                                    x.rowId === r.rowId
                                      ? { ...x, selected_variant_id: e.target.value }
                                      : x
                                  )
                                )
                              }
                              className="w-full max-w-xs px-2 py-1 rounded-lg border border-[#E6E3DC] bg-white text-[11px] font-mono"
                            >
                              <option value="">-- Pilih Master SKU --</option>
                              {r.suggestions.map((s) => (
                                <option key={s.variant_id} value={s.variant_id}>
                                  [{s.score}%] {s.sku} — {s.product_name}
                                </option>
                              ))}
                            </select>
                            {r.suggestions[0] && (
                              <span
                                className={`inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                  r.suggestions[0].score >= 85
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : r.suggestions[0].score >= 70
                                      ? 'bg-amber-50 text-amber-800'
                                      : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                Skor tertinggi: {r.suggestions[0].score}%
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right">
                        {!r.matched_variant && (
                          <button
                            type="button"
                            disabled={!r.selected_variant_id || savingId === r.rowId}
                            onClick={() => handleBindMapping(r)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#141413] text-white text-[11px] font-semibold hover:bg-neutral-800 disabled:opacity-40"
                          >
                            <Link2 className="w-3 h-3" />
                            {savingId === r.rowId ? '...' : 'Simpan'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
