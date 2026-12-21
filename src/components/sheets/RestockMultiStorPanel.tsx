'use client';

import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  UploadCloud,
  Plus,
  Trash2,
  Save,
  Layers,
} from 'lucide-react';
import { parseBarangMasukMultiStorSheet } from '@/lib/sapapa-sheet-parsers';
import { getTodayDateWIB } from '@/lib/format';
import { ProductVariantWithProduct } from '@/lib/types';

interface StorEntryRow {
  rowKey: string;
  variant_id: string;
  sku: string;
  product_name: string;
  stor_1: number;
  stor_2: number;
  stor_3: number;
  stor_4: number;
}

export default function RestockMultiStorPanel({
  variants,
  onSaved,
}: {
  variants: ProductVariantWithProduct[];
  onSaved: () => Promise<void> | void;
}) {
  const [entryDate, setEntryDate] = useState(getTodayDateWIB());
  const [searchSku, setSearchSku] = useState('');
  const [rows, setRows] = useState<StorEntryRow[]>([
    { rowKey: 'r-1', variant_id: '', sku: '', product_name: '', stor_1: 0, stor_2: 0, stor_3: 0, stor_4: 0 },
  ]);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const variantBySkuUpper = useMemo(() => {
    const map = new Map<string, ProductVariantWithProduct>();
    for (const v of variants) {
      map.set(v.sku.trim().toUpperCase(), v);
      map.set(v.sku.replace(/\s+/g, '').toUpperCase(), v);
    }
    return map;
  }, [variants]);

  const filteredVariants = useMemo(() => {
    const q = searchSku.trim().toLowerCase();
    if (!q) return variants.slice(0, 120);
    return variants
      .filter(
        (v) =>
          v.sku.toLowerCase().includes(q) ||
          v.product_name.toLowerCase().includes(q) ||
          v.color.toLowerCase().includes(q)
      )
      .slice(0, 120);
  }, [variants, searchSku]);

  const grandTotal = useMemo(
    () => rows.reduce((s, r) => s + r.stor_1 + r.stor_2 + r.stor_3 + r.stor_4, 0),
    [rows]
  );

  function addRow() {
    setRows((prev) => [
      ...prev,
      {
        rowKey: `r-${Date.now()}-${prev.length}`,
        variant_id: '',
        sku: '',
        product_name: '',
        stor_1: 0,
        stor_2: 0,
        stor_3: 0,
        stor_4: 0,
      },
    ]);
  }

  function updateRow(idx: number, patch: Partial<StorEntryRow>) {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  function removeRow(idx: number) {
    setRows((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleUploadBarangMasukSheet(file: File) {
    setFeedback(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseBarangMasukMultiStorSheet(buf);
      if (parsed.rows.length === 0) {
        setFeedback({
          type: 'error',
          text: 'Format Sheet Barang Masuk (Tanggal → Stor 1–4 → Jumlah) tidak ditemukan pada file ini.',
        });
        return;
      }
      const targetDate = parsed.dates[parsed.dates.length - 1] || entryDate;
      setEntryDate(targetDate);

      const imported: StorEntryRow[] = [];
      let unmatched = 0;
      for (const r of parsed.rows) {
        if (r.entry_date !== targetDate && parsed.dates.length > 1) continue;
        const cleanSku = r.sku.trim().toUpperCase();
        const found =
          variantBySkuUpper.get(cleanSku) ||
          variantBySkuUpper.get(cleanSku.replace(/\s+/g, ''));
        if (!found) {
          unmatched += 1;
          continue;
        }
        imported.push({
          rowKey: `imp-${imported.length}-${found.id}`,
          variant_id: found.id,
          sku: found.sku,
          product_name: found.product_name,
          stor_1: r.stor_1,
          stor_2: r.stor_2,
          stor_3: r.stor_3,
          stor_4: r.stor_4,
        });
      }
      if (imported.length > 0) {
        setRows(imported);
        setFeedback({
          type: 'success',
          text: `Berhasil memuat ${imported.length} SKU dari tab "${parsed.sheetName}" (${targetDate})${unmatched > 0 ? ` · ${unmatched} SKU belum terdaftar di Master dilewati` : ''}. Cek angka lalu klik Simpan Semua Setoran.`,
        });
      } else {
        setFeedback({
          type: 'error',
          text: `Ditemukan ${parsed.rows.length} baris, namun belum ada yang cocok dengan Master SKU pada tanggal ${targetDate}.`,
        });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal membaca file Excel Barang Masuk.' });
    }
  }

  async function handleSaveAll() {
    const valid = rows.filter(
      (r) => r.variant_id && r.stor_1 + r.stor_2 + r.stor_3 + r.stor_4 > 0
    );
    if (valid.length === 0) {
      setFeedback({
        type: 'error',
        text: 'Pilih minimal 1 SKU dan isi qty pada kolom Stor 1–4 terlebih dahulu.',
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    let savedCount = 0;
    let totalPcs = 0;
    const errors: string[] = [];

    for (const r of valid) {
      const qty = r.stor_1 + r.stor_2 + r.stor_3 + r.stor_4;
      const storDetail = [
        r.stor_1 > 0 ? `Stor 1: ${r.stor_1}` : '',
        r.stor_2 > 0 ? `Stor 2: ${r.stor_2}` : '',
        r.stor_3 > 0 ? `Stor 3: ${r.stor_3}` : '',
        r.stor_4 > 0 ? `Stor 4: ${r.stor_4}` : '',
      ]
        .filter(Boolean)
        .join(', ');

      try {
        const res = await fetch('/api/stock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'stock_in',
            variant_id: r.variant_id,
            qty,
            notes: `Barang Masuk ${entryDate} (${storDetail})`,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          savedCount += 1;
          totalPcs += qty;
        } else {
          errors.push(`${r.sku}: ${json.error}`);
        }
      } catch {
        errors.push(`${r.sku}: Gagal jaringan`);
      }
    }

    setSaving(false);
    if (savedCount > 0) {
      setFeedback({
        type: 'success',
        text: `Berhasil menyimpan ${savedCount} SKU (+${totalPcs.toLocaleString('id-ID')} pcs) untuk setoran ${entryDate}${errors.length > 0 ? `. Gagal: ${errors.join('; ')}` : '.'}`,
      });
      setRows([
        { rowKey: `r-${Date.now()}`, variant_id: '', sku: '', product_name: '', stor_1: 0, stor_2: 0, stor_3: 0, stor_4: 0 },
      ]);
      await onSaved();
    } else {
      setFeedback({ type: 'error', text: errors.join('; ') || 'Gagal menyimpan setoran.' });
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#141413] flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-700" />
            Input Barang Masuk Multi-Kloter (Stor 1 / Stor 2 / Stor 3 / Stor 4)
          </h3>
          <p className="text-xs text-[#6B675E] mt-0.5">
            Persis alur Sheet <strong>Barang Masuk</strong> SAPAPA — catat setoran konveksi bertahap hingga 4 kloter per hari per SKU, atau unggah langsung file Excel Sheet Barang Masuk.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={entryDate}
            onChange={(e) => setEntryDate(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-mono bg-[#FAF9F7]"
          />
          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] cursor-pointer hover:bg-[#F4F2ED]">
            <UploadCloud className="w-3.5 h-3.5" />
            Impor Excel Sheet Barang Masuk
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUploadBarangMasukSheet(f);
                e.target.value = '';
              }}
            />
          </label>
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

      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <input
            value={searchSku}
            onChange={(e) => setSearchSku(e.target.value)}
            placeholder="Filter dropdown SKU (mis. 33 Fit, Maroon)..."
            className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs w-72"
          />
          <button
            type="button"
            onClick={addRow}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[#E6E3DC] bg-[#FAF9F7] text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
          >
            <Plus className="w-3.5 h-3.5" /> Tambah Baris SKU
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                <th className="py-2 px-3 text-left">SKU / Produk</th>
                <th className="py-2 px-2 text-center w-20">Stor 1</th>
                <th className="py-2 px-2 text-center w-20">Stor 2</th>
                <th className="py-2 px-2 text-center w-20">Stor 3</th>
                <th className="py-2 px-2 text-center w-20">Stor 4</th>
                <th className="py-2 px-3 text-right w-24">Jumlah</th>
                <th className="py-2 px-2 text-center w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E3DC]">
              {rows.map((row, idx) => {
                const rowSum = row.stor_1 + row.stor_2 + row.stor_3 + row.stor_4;
                return (
                  <tr key={row.rowKey}>
                    <td className="py-2 px-3">
                      <select
                        value={row.variant_id}
                        onChange={(e) => {
                          const found = variants.find((v) => v.id === e.target.value);
                          updateRow(idx, {
                            variant_id: e.target.value,
                            sku: found?.sku || '',
                            product_name: found?.product_name || '',
                          });
                        }}
                        className="w-full min-w-[240px] px-2.5 py-1.5 rounded-lg border border-[#E6E3DC] bg-white text-xs"
                      >
                        <option value="">-- Pilih Master SKU --</option>
                        {row.variant_id &&
                          !filteredVariants.some((v) => v.id === row.variant_id) && (
                            <option value={row.variant_id}>
                              {row.sku} — {row.product_name}
                            </option>
                          )}
                        {filteredVariants.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.sku} — {v.product_name} (Stok: {v.stock_qty})
                          </option>
                        ))}
                      </select>
                    </td>
                    {(['stor_1', 'stor_2', 'stor_3', 'stor_4'] as const).map((field) => (
                      <td key={field} className="py-2 px-1.5">
                        <input
                          type="number"
                          min={0}
                          value={row[field] || ''}
                          placeholder="0"
                          onChange={(e) =>
                            updateRow(idx, {
                              [field]: Math.max(0, Math.round(Number(e.target.value || 0))),
                            })
                          }
                          className="w-full px-2 py-1.5 rounded-lg border border-[#E6E3DC] text-center font-mono text-xs"
                        />
                      </td>
                    ))}
                    <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700">
                      +{rowSum}
                    </td>
                    <td className="py-2 px-2 text-center">
                      {rows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeRow(idx)}
                          className="p-1 text-rose-600 hover:bg-rose-50 rounded-lg"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#E6E3DC]">
          <p className="text-xs text-[#524F48]">
            Total Setoran Hari Ini ({entryDate}):{' '}
            <strong className="font-mono text-emerald-700 text-sm">
              +{grandTotal.toLocaleString('id-ID')} pcs
            </strong>
          </p>
          <button
            type="button"
            disabled={saving || grandTotal <= 0}
            onClick={handleSaveAll}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-40"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Menyimpan ke Stok...' : 'Simpan Semua Setoran ke Stok'}
          </button>
        </div>
      </div>
    </div>
  );
}
