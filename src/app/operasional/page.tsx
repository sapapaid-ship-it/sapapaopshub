'use client';

import { useEffect, useState } from 'react';
import {
  ShoppingCart,
  RotateCcw,
  Users,
  Wallet,
  CheckCircle2,
  AlertCircle,
  Plus,
  Trash2,
  Printer,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import { escapeHtml } from '@/lib/number-parser';
import {
  CashflowRow,
  HostAffiliateRow,
  ReturnRow,
  ReturnStatus,
  UserRole,
} from '@/lib/types';

interface VariantOption {
  id: string;
  sku: string;
  color: string;
  size: string;
  harga_reseller: number;
  stock_qty: number;
  product_name: string;
}

interface ResellerCartItem {
  variant_id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  qty: number;
  unit_price: number;
  stock_qty: number;
}

interface ResellerInvoiceData {
  id?: string;
  order_no: string;
  order_date: string;
  customer_name: string;
  customer_phone: string;
  payment_status: 'lunas' | 'dp' | 'tempo';
  paid_amount: number;
  total_amount: number;
  remaining_amount: number;
  notes: string;
  items: Array<{
    sku: string;
    product_name: string;
    color: string;
    size: string;
    qty: number;
    unit_price: number;
    subtotal: number;
  }>;
}

type TabKey = 'reseller' | 'retur' | 'host' | 'keuangan';

export default function OperasionalPage() {
  const [tab, setTab] = useState<TabKey>('reseller');
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [hosts, setHosts] = useState<HostAffiliateRow[]>([]);
  const [cashflow, setCashflow] = useState<CashflowRow[]>([]);
  const [role, setRole] = useState<UserRole>('admin_cs');
  const [canManageAll, setCanManageAll] = useState(false);
  const [isDemo, setIsDemo] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Reseller Multi-SKU Cart state
  const [resVariantId, setResVariantId] = useState('');
  const [resQty, setResQty] = useState('1');
  const [resUnitPrice, setResUnitPrice] = useState('');
  const [resCart, setResCart] = useState<ResellerCartItem[]>([]);
  const [resName, setResName] = useState('');
  const [resPhone, setResPhone] = useState('');
  const [resPayStatus, setResPayStatus] = useState<'lunas' | 'dp' | 'tempo'>('lunas');
  const [resPaidAmount, setResPaidAmount] = useState('');
  const [resNotes, setResNotes] = useState('');
  const [lastInvoice, setLastInvoice] = useState<ResellerInvoiceData | null>(null);
  const [resellerOrders, setResellerOrders] = useState<ResellerInvoiceData[]>([]);
  const [resHistoryFilter, setResHistoryFilter] = useState<'all' | 'unpaid' | 'lunas'>('all');
  const [settlingOrder, setSettlingOrder] = useState<ResellerInvoiceData | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleNotes, setSettleNotes] = useState('');

  // Return state
  const [retOrderNo, setRetOrderNo] = useState('');
  const [retChannel, setRetChannel] = useState('shopee');
  const [retSku, setRetSku] = useState('');
  const [retQty, setRetQty] = useState('1');
  const [retReason, setRetReason] = useState('');

  // Host state (jam streaming, jumlah konten & link konten Data Host SAPAPA)
  const [hostName, setHostName] = useState('');
  const [hostHandle, setHostHandle] = useState('');
  const [hostHours, setHostHours] = useState('2');
  const [hostContentCount, setHostContentCount] = useState('3');
  const [hostTikTokFree, setHostTikTokFree] = useState('');
  const [hostTikTokStory, setHostTikTokStory] = useState('');
  const [hostShopeeFree, setHostShopeeFree] = useState('');
  const [hostShopeeStory, setHostShopeeStory] = useState('');
  const [hostDriveUrl, setHostDriveUrl] = useState('');
  const [hostNotes, setHostNotes] = useState('');

  // Cashflow state (termasuk Bukti Transfer & Nama Karyawan Kasbon)
  const [cfType, setCfType] = useState<'in' | 'out'>('in');
  const [cfCategory, setCfCategory] = useState('Pencairan Marketplace');
  const [cfChannel, setCfChannel] = useState('shopee');
  const [cfAmount, setCfAmount] = useState('');
  const [cfProofUrl, setCfProofUrl] = useState('');
  const [cfEmployee, setCfEmployee] = useState('');
  const [cfDesc, setCfDesc] = useState('');

  async function loadOps() {
    try {
      const res = await fetch('/api/operations', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setRole(json.role ?? 'admin_cs');
        setCanManageAll(
          json.can_manage_all !== undefined
            ? Boolean(json.can_manage_all)
            : json.role === 'owner'
        );
        setVariants(json.variants ?? []);
        setReturns(json.returns ?? []);
        setHosts(json.hosts ?? []);
        setCashflow(json.cashflow ?? []);
        setResellerOrders(json.reseller_orders ?? []);
        if (!resVariantId && json.variants?.length > 0) {
          setResVariantId(json.variants[0].id);
        }
      }
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    loadOps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submitAction(
    payload: Record<string, unknown>,
    onDone?: (json: Record<string, unknown>) => void
  ) {
    setFeedback(null);
    const res = await fetch('/api/operations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      onDone?.(json);
      loadOps();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan data.' });
    }
  }

  function handleAddToResellerCart() {
    const v = variants.find((x) => x.id === resVariantId);
    if (!v) return;
    const qty = Math.max(1, Math.round(Number(resQty || 1)));
    const price =
      resUnitPrice.trim() !== '' && Number.isFinite(Number(resUnitPrice))
        ? Math.max(0, Number(resUnitPrice))
        : v.harga_reseller;

    setResCart((prev) => {
      const idx = prev.findIndex((c) => c.variant_id === v.id && c.unit_price === price);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, qty: c.qty + qty } : c));
      }
      return [
        ...prev,
        {
          variant_id: v.id,
          sku: v.sku,
          product_name: v.product_name,
          color: v.color,
          size: v.size,
          qty,
          unit_price: price,
          stock_qty: v.stock_qty,
        },
      ];
    });
    setResQty('1');
    setResUnitPrice('');
  }

  function handlePrintResellerInvoice(inv: ResellerInvoiceData) {
    const w = window.open('', '_blank', 'width=640,height=780');
    if (!w) return;
    const rowsHtml = inv.items
      .map(
        (it, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${escapeHtml(it.product_name)}</strong><br/><span style="font-size:11px;color:#64748b">${escapeHtml(it.sku)} (${escapeHtml(it.color)} / ${escapeHtml(it.size)})</span></td>
        <td style="text-align:center">${it.qty}</td>
        <td style="text-align:right">${formatRupiah(it.unit_price)}</td>
        <td style="text-align:right;font-weight:600">${formatRupiah(it.subtotal)}</td>
      </tr>`
      )
      .join('');
    w.document.write(`<!doctype html><html><head><title>Invoice ${escapeHtml(inv.order_no)}</title>
      <style>
        body{font-family:system-ui,sans-serif;padding:28px;color:#0f172a;font-size:13px}
        .hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:12px;margin-bottom:16px}
        h1{margin:0;font-size:20px;letter-spacing:0.5px}
        .badge{display:inline-block;padding:4px 10px;border-radius:999px;font-weight:700;font-size:11px;text-transform:uppercase;background:${
          inv.payment_status === 'lunas' ? '#dcfce7;color:#166534' : '#fef3c7;color:#92400e'
        }}
        table{width:100%;border-collapse:collapse;margin-top:12px}
        th{background:#f1f5f9;text-align:left;padding:8px;font-size:11px;text-transform:uppercase;border-bottom:1px solid #cbd5e1}
        td{padding:8px;border-bottom:1px solid #e2e8f0;vertical-align:top}
        .sum{margin-top:16px;width:280px;margin-left:auto}
        .sum div{display:flex;justify-content:space-between;padding:4px 0}
        .sum .tot{border-top:2px solid #0f172a;font-size:15px;font-weight:800;padding-top:8px;margin-top:4px}
      </style></head><body>
      <div class="hdr">
        <div>
          <h1>INVOICE RESELLER — SAPAPA</h1>
          <div style="color:#64748b;font-size:12px;margin-top:2px">No. Nota: <strong>${escapeHtml(inv.order_no)}</strong> • Tanggal: ${escapeHtml(inv.order_date)}</div>
        </div>
        <span class="badge">${escapeHtml(inv.payment_status)}</span>
      </div>
      <div style="margin-bottom:12px">
        <div><strong>Kepada:</strong> ${escapeHtml(inv.customer_name)} ${inv.customer_phone ? `(${escapeHtml(inv.customer_phone)})` : ''}</div>
        ${inv.notes ? `<div style="color:#64748b;font-size:12px">Catatan: ${escapeHtml(inv.notes)}</div>` : ''}
      </div>
      <table>
        <thead><tr><th>#</th><th>Produk &amp; Varian</th><th style="text-align:center">Qty</th><th style="text-align:right">Harga</th><th style="text-align:right">Subtotal</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="sum">
        <div class="tot"><span>TOTAL TAGIHAN</span><span>${formatRupiah(inv.total_amount)}</span></div>
        <div><span>Sudah Dibayar</span><span>${formatRupiah(inv.paid_amount)}</span></div>
        ${inv.remaining_amount > 0 ? `<div style="color:#be123c;font-weight:700"><span>Sisa Tagihan</span><span>${formatRupiah(inv.remaining_amount)}</span></div>` : ''}
      </div>
      <div style="margin-top:32px;font-size:11px;color:#64748b;text-align:center">Terima kasih atas kerjasama Anda bersama SAPAPA!</div>
      <script>window.print();</script></body></html>`);
    w.document.close();
  }

  const cartTotalPcs = resCart.reduce((s, c) => s + c.qty, 0);
  const cartTotalAmount = resCart.reduce((s, c) => s + c.qty * c.unit_price, 0);

  const [validatingReturnId, setValidatingReturnId] = useState<string | null>(null);

  async function handleValidateReturn(returnId: string, status: ReturnStatus) {
    if (validatingReturnId === returnId) return;
    setValidatingReturnId(returnId);
    setFeedback(null);
    try {
      const res = await fetch('/api/operations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ return_id: returnId, status }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        loadOps();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal memvalidasi retur.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat memvalidasi retur.' });
    } finally {
      setValidatingReturnId(null);
    }
  }

  const totalCashIn = cashflow
    .filter((c) => c.flow_type === 'in')
    .reduce((s, c) => s + Number(c.amount), 0);
  const totalCashOut = cashflow
    .filter((c) => c.flow_type === 'out')
    .reduce((s, c) => s + Number(c.amount), 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          Operasional: Reseller, Retur, Host & Keuangan
        </h1>
        <p className="text-sm text-slate-500">
          Input cepat order reseller, validasi paket retur, komisi host live, dan
          rekap kas masuk/keluar.{isDemo && ' (Mode Demo)'}
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { key: 'reseller', label: 'Order Reseller (Multi-SKU)', icon: ShoppingCart },
          ...(canManageAll || role === 'owner'
            ? [
                { key: 'retur', label: 'Retur Valid', icon: RotateCcw },
                { key: 'host', label: 'Data Host & Affiliate', icon: Users },
                { key: 'keuangan', label: 'Kas Masuk / Keluar', icon: Wallet },
              ]
            : []),
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => {
                setTab(t.key as TabKey);
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
                active
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm ${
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

      {/* TAB 1: ORDER RESELLER MULTI-SKU + INVOICE */}
      {tab === 'reseller' && (
        <div className="space-y-5 max-w-4xl">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const effectiveItems =
                resCart.length > 0
                  ? resCart.map((c) => ({
                      variant_id: c.variant_id,
                      qty: c.qty,
                      unit_price: c.unit_price,
                    }))
                  : resVariantId
                    ? [
                        {
                          variant_id: resVariantId,
                          qty: Math.max(1, Number(resQty || 1)),
                          unit_price:
                            resUnitPrice.trim() !== '' ? Number(resUnitPrice) : undefined,
                        },
                      ]
                    : [];

              if (effectiveItems.length === 0) {
                setFeedback({
                  type: 'error',
                  text: 'Tambahkan minimal 1 SKU produk ke keranjang order reseller.',
                });
                return;
              }

              submitAction(
                {
                  type: 'reseller_order',
                  items: effectiveItems,
                  customer_name: resName,
                  customer_phone: resPhone,
                  payment_status: resPayStatus,
                  paid_amount:
                    resPayStatus === 'dp' ? Number(resPaidAmount || 0) : undefined,
                  notes: resNotes,
                },
                (json) => {
                  if (json.invoice) {
                    setLastInvoice(json.invoice as ResellerInvoiceData);
                  }
                  setResCart([]);
                  setResName('');
                  setResPhone('');
                  setResNotes('');
                  setResPaidAmount('');
                  setResPayStatus('lunas');
                }
              );
            }}
            className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Order Reseller Multi-SKU (Auto Potong Stok + Cetak Invoice)
                </h2>
                <p className="text-xs text-slate-500">
                  Tambahkan banyak warna/ukuran sekaligus ke keranjang, pilih status bayar (Lunas/DP/Tempo), lalu cetak nota PDF.
                </p>
              </div>
              {lastInvoice && (
                <button
                  type="button"
                  onClick={() => handlePrintResellerInvoice(lastInvoice)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 shrink-0"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Cetak Invoice {lastInvoice.order_no}
                </button>
              )}
            </div>

            {/* Pemilih SKU untuk ditambahkan ke keranjang */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="text-xs font-bold text-slate-700 uppercase">
                1. Pilih Produk &amp; Tambah ke Keranjang
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-6">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Produk / SKU
                  </label>
                  <select
                    value={resVariantId}
                    onChange={(e) => setResVariantId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    {variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.sku} — {v.product_name} ({v.color}/{v.size}) • Stok:{' '}
                        {v.stock_qty} • {formatRupiah(v.harga_reseller)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Qty (pcs)
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={resQty}
                    onChange={(e) => setResQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white font-bold"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Harga Khusus (ops)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={resUnitPrice}
                    onChange={(e) => setResUnitPrice(e.target.value)}
                    placeholder="Default"
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    onClick={handleAddToResellerCart}
                    className="w-full inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Tambah
                  </button>
                </div>
              </div>

              {resCart.length > 0 && (
                <div className="mt-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-2">SKU &amp; Produk</th>
                        <th className="px-3 py-2 text-center">Qty</th>
                        <th className="px-3 py-2 text-right">Harga</th>
                        <th className="px-3 py-2 text-right">Subtotal</th>
                        <th className="px-3 py-2 w-8" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {resCart.map((c, idx) => (
                        <tr key={`${c.variant_id}-${idx}`}>
                          <td className="px-3 py-2">
                            <span className="font-mono font-bold text-indigo-700">
                              {c.sku}
                            </span>{' '}
                            — {c.product_name} ({c.color}/{c.size})
                          </td>
                          <td className="px-3 py-2 text-center font-bold">{c.qty}</td>
                          <td className="px-3 py-2 text-right">
                            {formatRupiah(c.unit_price)}
                          </td>
                          <td className="px-3 py-2 text-right font-bold text-slate-900">
                            {formatRupiah(c.qty * c.unit_price)}
                          </td>
                          <td className="px-2 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setResCart((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="px-3 py-2 bg-indigo-50 border-t border-indigo-100 flex items-center justify-between text-xs font-bold text-indigo-950">
                    <span>
                      Total Keranjang: {resCart.length} SKU ({cartTotalPcs} pcs)
                    </span>
                    <span>{formatRupiah(cartTotalAmount)}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Info Reseller & Pembayaran */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Nama Reseller *
                </label>
                <input
                  required
                  value={resName}
                  onChange={(e) => setResName(e.target.value)}
                  placeholder="Contoh: Ibu Rina (Bandung)"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  No. WhatsApp
                </label>
                <input
                  value={resPhone}
                  onChange={(e) => setResPhone(e.target.value)}
                  placeholder="0812..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Status Pembayaran
                </label>
                <select
                  value={resPayStatus}
                  onChange={(e) =>
                    setResPayStatus(e.target.value as 'lunas' | 'dp' | 'tempo')
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
                >
                  <option value="lunas">Lunas (Otomatis Masuk Kas)</option>
                  <option value="dp">Bayar DP Sebagian</option>
                  <option value="tempo">Tempo / Belum Bayar</option>
                </select>
              </div>
              {resPayStatus === 'dp' ? (
                <div>
                  <label className="block text-xs font-semibold text-indigo-700 mb-1">
                    Nominal DP Masuk (Rp) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={resPaidAmount}
                    onChange={(e) => setResPaidAmount(e.target.value)}
                    placeholder="Contoh: 500000"
                    className="w-full px-3 py-2 rounded-xl border border-indigo-300 text-sm font-bold"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Catatan Pengiriman / Transfer
                  </label>
                  <input
                    value={resNotes}
                    onChange={(e) => setResNotes(e.target.value)}
                    placeholder="Transfer BCA / Cargo"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <span className="text-xs text-slate-500">
                {resCart.length > 0
                  ? `Siap simpan ${resCart.length} SKU (${cartTotalPcs} pcs) — Total ${formatRupiah(cartTotalAmount)}`
                  : 'Tips: klik "+ Tambah" untuk gabungkan beberapa SKU, atau langsung simpan 1 SKU terpilih.'}
              </span>
              <button
                type="submit"
                className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
              >
                Simpan Order Reseller &amp; Potong Stok
              </button>
            </div>
          </form>

          {/* Riwayat Order Reseller & Pelunasan DP/Tempo */}
          {(() => {
            const unpaidOrders = resellerOrders.filter((o) => o.remaining_amount > 0);
            const totalPiutang = unpaidOrders.reduce((s, o) => s + o.remaining_amount, 0);
            const filteredResOrders = resellerOrders.filter((o) => {
              if (resHistoryFilter === 'unpaid') return o.remaining_amount > 0;
              if (resHistoryFilter === 'lunas') return o.remaining_amount <= 0;
              return true;
            });

            return (
              <div className="mt-6 pt-6 border-t border-slate-200 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Riwayat Order Reseller &amp; Piutang DP / Tempo
                    </h3>
                    <p className="text-xs text-slate-500">
                      Pantau nota belum lunas, catat pelunasan ke Kas Masuk, dan cetak ulang invoice kapan saja.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                        totalPiutang > 0
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      Piutang Aktif: {formatRupiah(totalPiutang)} ({unpaidOrders.length} nota)
                    </span>
                    <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-xs font-semibold">
                      {(
                        [
                          { id: 'all', label: `Semua (${resellerOrders.length})` },
                          { id: 'unpaid', label: `Belum Lunas (${unpaidOrders.length})` },
                          { id: 'lunas', label: 'Lunas' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setResHistoryFilter(f.id)}
                          className={`px-2.5 py-1 rounded-lg transition-colors ${
                            resHistoryFilter === f.id
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Inline Modal Pelunasan DP / Tempo */}
                {settlingOrder && (
                  <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-bold text-indigo-900">
                          Catat Pembayaran / Pelunasan — {settlingOrder.order_no} ({settlingOrder.customer_name})
                        </p>
                        <p className="text-[11px] text-indigo-700">
                          Total {formatRupiah(settlingOrder.total_amount)} • Sudah bayar{' '}
                          {formatRupiah(settlingOrder.paid_amount)} • Sisa{' '}
                          <strong>{formatRupiah(settlingOrder.remaining_amount)}</strong>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSettlingOrder(null)}
                        className="text-xs font-semibold text-indigo-700 hover:underline"
                      >
                        Batal
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-indigo-900 mb-1">
                          Nominal Dibayar Sekarang (Rp)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={settlingOrder.remaining_amount}
                          value={settleAmount}
                          onChange={(e) => setSettleAmount(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-indigo-300 bg-white text-sm font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-indigo-900 mb-1">
                          Catatan Transfer (Opsional)
                        </label>
                        <input
                          value={settleNotes}
                          onChange={(e) => setSettleNotes(e.target.value)}
                          placeholder="Contoh: Transfer BCA lunas"
                          className="w-full px-3 py-2 rounded-xl border border-indigo-200 bg-white text-sm"
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (!settlingOrder.id) return;
                            submitAction(
                              {
                                type: 'settle_reseller_payment',
                                order_id: settlingOrder.id,
                                amount: Number(settleAmount || 0),
                                notes: settleNotes,
                              },
                              () => {
                                setSettlingOrder(null);
                                setSettleAmount('');
                                setSettleNotes('');
                              }
                            );
                          }}
                          className="w-full px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs"
                        >
                          Simpan Pembayaran &amp; Masuk Kas
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {filteredResOrders.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                    Belum ada riwayat order reseller pada filter ini.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                        <tr>
                          <th className="px-3 py-2.5">No. Nota &amp; Tgl</th>
                          <th className="px-3 py-2.5">Reseller</th>
                          <th className="px-3 py-2.5">Item</th>
                          <th className="px-3 py-2.5 text-right">Total</th>
                          <th className="px-3 py-2.5 text-right">Dibayar / Sisa</th>
                          <th className="px-3 py-2.5 text-center">Status</th>
                          <th className="px-3 py-2.5 text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {filteredResOrders.map((ord) => {
                          const totalPcs = ord.items.reduce((s, i) => s + i.qty, 0);
                          return (
                            <tr key={ord.order_no} className="hover:bg-slate-50/70">
                              <td className="px-3 py-2.5">
                                <span className="font-mono font-bold text-slate-900 block">
                                  {ord.order_no}
                                </span>
                                <span className="text-[10px] text-slate-400">{ord.order_date}</span>
                              </td>
                              <td className="px-3 py-2.5">
                                <span className="font-semibold text-slate-800 block">
                                  {ord.customer_name}
                                </span>
                                {ord.customer_phone && (
                                  <span className="text-[10px] text-slate-400">
                                    {ord.customer_phone}
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2.5">
                                <span className="font-semibold text-slate-700">
                                  {ord.items.length} SKU ({totalPcs} pcs)
                                </span>
                                <span className="block text-[10px] text-slate-400 truncate max-w-[200px]">
                                  {ord.items.map((i) => `${i.sku} x${i.qty}`).join(', ')}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-right font-bold text-slate-900">
                                {formatRupiah(ord.total_amount)}
                              </td>
                              <td className="px-3 py-2.5 text-right">
                                <span className="text-emerald-700 font-semibold block">
                                  {formatRupiah(ord.paid_amount)}
                                </span>
                                {ord.remaining_amount > 0 && (
                                  <span className="text-[10px] font-bold text-rose-600">
                                    Sisa {formatRupiah(ord.remaining_amount)}
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                <span
                                  className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    ord.payment_status === 'lunas'
                                      ? 'bg-emerald-100 text-emerald-700'
                                      : ord.payment_status === 'dp'
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-rose-100 text-rose-700'
                                  }`}
                                >
                                  {ord.payment_status}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  {ord.remaining_amount > 0 && ord.id && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSettlingOrder(ord);
                                        setSettleAmount(String(ord.remaining_amount));
                                        setSettleNotes('');
                                      }}
                                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                                    >
                                      Lunasi
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handlePrintResellerInvoice(ord)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold"
                                    title="Cetak Ulang Invoice"
                                  >
                                    <Printer className="w-3 h-3" />
                                    Invoice
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* TAB 2: RETUR VALID */}
      {tab === 'retur' && (
        <div className="space-y-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitAction(
                {
                  type: 'create_return',
                  order_no: retOrderNo,
                  channel: retChannel,
                  sku: retSku,
                  qty: Number(retQty),
                  reason: retReason,
                },
                () => {
                  setRetOrderNo('');
                  setRetSku('');
                  setRetReason('');
                }
              );
            }}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">
              Catat Paket Retur Masuk
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              <input
                required
                value={retOrderNo}
                onChange={(e) => setRetOrderNo(e.target.value)}
                placeholder="No. Pesanan"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <select
                value={retChannel}
                onChange={(e) => setRetChannel(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="shopee">Shopee</option>
                <option value="tiktok">TikTok Shop</option>
                <option value="lazada">Lazada</option>
                <option value="reseller">Reseller</option>
              </select>
              <input
                required
                value={retSku}
                onChange={(e) => setRetSku(e.target.value.toUpperCase())}
                placeholder="SKU (misal KML-SG-L)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono uppercase"
              />
              <input
                type="number"
                min={1}
                value={retQty}
                onChange={(e) => setRetQty(e.target.value)}
                placeholder="Qty"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                value={retReason}
                onChange={(e) => setRetReason(e.target.value)}
                placeholder="Alasan retur"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              Tambah ke Antrean Validasi
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-bold text-slate-900">
                Daftar Retur & Validasi Gudang
              </h3>
              <p className="text-xs text-slate-500">
                Klik &quot;Valid Restock&quot; jika barang masih bagus — stok otomatis
                kembali ke gudang.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">No. Retur / Order</th>
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">SKU</th>
                    <th className="px-4 py-3">Qty</th>
                    <th className="px-4 py-3">Alasan</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Aksi Validasi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {returns.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-mono text-xs font-semibold">
                          {r.return_no}
                        </div>
                        <div className="text-xs text-slate-500">{r.order_no}</div>
                      </td>
                      <td className="px-4 py-3 uppercase text-xs font-semibold">
                        {r.channel}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">{r.sku}</td>
                      <td className="px-4 py-3">{r.qty}</td>
                      <td className="px-4 py-3 text-slate-600">{r.reason || '-'}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                            r.status === 'valid_restock'
                              ? 'bg-emerald-100 text-emerald-700'
                              : r.status === 'pending'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                        {r.status === 'pending' && (
                          <>
                            <button
                              disabled={validatingReturnId === r.id}
                              onClick={() =>
                                handleValidateReturn(r.id, 'valid_restock')
                              }
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {validatingReturnId === r.id ? 'Proses...' : 'Valid Restock'}
                            </button>
                            <button
                              disabled={validatingReturnId === r.id}
                              onClick={() =>
                                handleValidateReturn(r.id, 'valid_damaged')
                              }
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50"
                            >
                              Rusak
                            </button>
                            <button
                              disabled={validatingReturnId === r.id}
                              onClick={() => handleValidateReturn(r.id, 'rejected')}
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
                            >
                              Tolak
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: HOST (RINGKAS: JAM STREAMING & JUMLAH KONTEN HARIAN) */}
      {tab === 'host' && (
        <div className="space-y-6">
          {/* Ringkasan Hari Ini */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs font-semibold uppercase text-slate-500">
                Total Jam Streaming Hari Ini ({getTodayDateWIB()})
              </span>
              <p className="mt-1 text-2xl font-bold text-indigo-600">
                {hosts
                  .filter((h) => h.session_date === getTodayDateWIB())
                  .reduce((s, h) => s + Number(h.session_hours || 0), 0)}{' '}
                <span className="text-sm font-medium text-slate-500">jam</span>
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs font-semibold uppercase text-slate-500">
                Total Konten Diupload Hari Ini ({getTodayDateWIB()})
              </span>
              <p className="mt-1 text-2xl font-bold text-emerald-600">
                {hosts
                  .filter((h) => h.session_date === getTodayDateWIB())
                  .reduce((s, h) => s + Number(h.content_uploaded_count || 0), 0)}{' '}
                <span className="text-sm font-medium text-slate-500">konten</span>
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const linkParts = [
                hostTikTokFree.trim() ? `TT-Free: ${hostTikTokFree.trim()}` : '',
                hostTikTokStory.trim() ? `TT-Story: ${hostTikTokStory.trim()}` : '',
                hostShopeeFree.trim() ? `SHP-Free: ${hostShopeeFree.trim()}` : '',
                hostShopeeStory.trim() ? `SHP-Story: ${hostShopeeStory.trim()}` : '',
                hostDriveUrl.trim() ? `Drive: ${hostDriveUrl.trim()}` : '',
                hostNotes.trim(),
              ]
                .filter(Boolean)
                .join(' | ');
              submitAction(
                {
                  type: 'create_host',
                  name: hostName,
                  handle: hostHandle,
                  role: 'host_live',
                  session_date: getTodayDateWIB(),
                  session_hours: Number(hostHours || 0),
                  content_uploaded_count: Number(hostContentCount || 0),
                  notes: linkParts,
                },
                () => {
                  setHostName('');
                  setHostHandle('');
                  setHostTikTokFree('');
                  setHostTikTokStory('');
                  setHostShopeeFree('');
                  setHostShopeeStory('');
                  setHostDriveUrl('');
                  setHostNotes('');
                }
              );
            }}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">
              Catat Aktivitas Harian Host (Streaming &amp; Link Konten Data Host)
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Nama Host *
                </label>
                <input
                  required
                  value={hostName}
                  onChange={(e) => setHostName(e.target.value)}
                  placeholder="Mis. Dinda"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Akun / Handle
                </label>
                <input
                  value={hostHandle}
                  onChange={(e) => setHostHandle(e.target.value)}
                  placeholder="@username"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Total Jam Streaming
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  value={hostHours}
                  onChange={(e) => setHostHours(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Jumlah Konten Diupload
                </label>
                <input
                  type="number"
                  min="0"
                  value={hostContentCount}
                  onChange={(e) => setHostContentCount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Catatan
                </label>
                <input
                  value={hostNotes}
                  onChange={(e) => setHostNotes(e.target.value)}
                  placeholder="Opsional"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-100">
              <input
                value={hostTikTokFree}
                onChange={(e) => setHostTikTokFree(e.target.value)}
                placeholder="Link TikTok Free (vt.tiktok.com/...)"
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs"
              />
              <input
                value={hostTikTokStory}
                onChange={(e) => setHostTikTokStory(e.target.value)}
                placeholder="Link TikTok Story Telling"
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs"
              />
              <input
                value={hostShopeeFree}
                onChange={(e) => setHostShopeeFree(e.target.value)}
                placeholder="Link Shopee Video Free"
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs"
              />
              <input
                value={hostShopeeStory}
                onChange={(e) => setHostShopeeStory(e.target.value)}
                placeholder="Link Shopee Story Telling"
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs"
              />
              <input
                value={hostDriveUrl}
                onChange={(e) => setHostDriveUrl(e.target.value)}
                placeholder="Link Folder/File Drive"
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              Simpan Data Host Hari Ini
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Tanggal</th>
                    <th className="px-4 py-3">Nama Host / Akun</th>
                    <th className="px-4 py-3 text-right">Total Jam Streaming</th>
                    <th className="px-4 py-3 text-right">Konten Diupload</th>
                    <th className="px-4 py-3">Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {hosts.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {h.session_date}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{h.name}</div>
                        <div className="text-xs text-slate-500">{h.handle || '-'}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-indigo-600">
                        {h.session_hours} jam
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-emerald-600">
                        {h.content_uploaded_count ?? 0} konten
                      </td>
                      <td className="px-4 py-3 text-slate-600 text-xs">
                        {h.notes ? (
                          <div className="flex flex-wrap gap-1.5">
                            {h.notes.split(' | ').map((part, pIdx) => {
                              const urlMatch = part.match(/(https?:\/\/\S+)/i);
                              if (urlMatch) {
                                const label = part.replace(urlMatch[1], '').replace(/:?\s*$/, '') || 'Buka Link';
                                return (
                                  <a
                                    key={pIdx}
                                    href={urlMatch[1]}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold hover:bg-indigo-100"
                                  >
                                    {label}
                                  </a>
                                );
                              }
                              return <span key={pIdx}>{part}</span>;
                            })}
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: KEUANGAN (KAS MASUK / KELUAR) */}
      {tab === 'keuangan' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs text-slate-500 font-semibold uppercase">
                Total Kas Masuk
              </span>
              <p className="mt-1 text-xl font-bold text-emerald-600">
                {formatRupiah(totalCashIn)}
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs text-slate-500 font-semibold uppercase">
                Total Kas Keluar
              </span>
              <p className="mt-1 text-xl font-bold text-rose-600">
                {formatRupiah(totalCashOut)}
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs text-slate-500 font-semibold uppercase">
                Saldo Bersih Tercatat
              </span>
              <p className="mt-1 text-xl font-bold text-slate-900">
                {formatRupiah(totalCashIn - totalCashOut)}
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const composedDesc = [
                cfEmployee.trim() ? `Karyawan: ${cfEmployee.trim()}` : '',
                cfDesc.trim(),
                cfProofUrl.trim() ? `Bukti: ${cfProofUrl.trim()}` : '',
              ]
                .filter(Boolean)
                .join(' | ');
              submitAction(
                {
                  type: 'create_cashflow',
                  flow_date: getTodayDateWIB(),
                  flow_type: cfType,
                  category: cfCategory,
                  channel: cfChannel,
                  amount: Number(cfAmount),
                  description: composedDesc,
                },
                () => {
                  setCfAmount('');
                  setCfDesc('');
                  setCfProofUrl('');
                  setCfEmployee('');
                }
              );
            }}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">
                Catat Transaksi Kas Masuk / Keluar (Bukti Transfer &amp; Kasbon)
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {['Operasional', 'Bahan', 'Kasbon', 'Transport', 'Konsumsi', 'Pencairan Marketplace'].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setCfCategory(cat);
                      setCfType(cat === 'Pencairan Marketplace' ? 'in' : 'out');
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                      cfCategory === cat
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <select
                value={cfType}
                onChange={(e) => setCfType(e.target.value as 'in' | 'out')}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="in">Kas Masuk (+)</option>
                <option value="out">Kas Keluar (-)</option>
              </select>
              <input
                required
                value={cfCategory}
                onChange={(e) => setCfCategory(e.target.value)}
                placeholder="Kategori (Kasbon / Bahan / Operasional)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <select
                value={cfChannel}
                onChange={(e) => setCfChannel(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="general">Umum</option>
                <option value="shopee">Shopee</option>
                <option value="tiktok">TikTok</option>
                <option value="lazada">Lazada</option>
                <option value="reseller">Reseller</option>
              </select>
              <input
                type="number"
                required
                value={cfAmount}
                onChange={(e) => setCfAmount(e.target.value)}
                placeholder="Nominal (Rp)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                value={cfEmployee}
                onChange={(e) => setCfEmployee(e.target.value)}
                placeholder="Nama Karyawan (khusus Kasbon / Bonus)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                value={cfDesc}
                onChange={(e) => setCfDesc(e.target.value)}
                placeholder="Keterangan transaksi"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm lg:col-span-2"
              />
              <input
                value={cfProofUrl}
                onChange={(e) => setCfProofUrl(e.target.value)}
                placeholder="Link Bukti Transfer (Drive / URL)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              Simpan Transaksi Kas
            </button>
          </form>

          {/* Ringkasan Saldo Kasbon Karyawan (Auto-Aggregated) */}
          {(() => {
            const kasbonMap = new Map<string, { name: string; totalOut: number; totalIn: number }>();
            for (const c of cashflow) {
              const txt = `${c.category || ''} ${c.description || ''}`;
              if (!/kasbon/i.test(txt)) continue;
              const empMatch = String(c.description || '').match(/Karyawan:\s*([^|]+)/i);
              const fallbackName = String(c.description || '')
                .replace(/kasbon/gi, '')
                .replace(/Bukti:\s*https?:\/\/\S+/gi, '')
                .replace(/\|/g, '')
                .trim();
              const name = (empMatch?.[1] || fallbackName || 'Karyawan').trim();
              const key = name.toLowerCase();
              const prev = kasbonMap.get(key) || { name, totalOut: 0, totalIn: 0 };
              if (c.flow_type === 'out') prev.totalOut += Number(c.amount || 0);
              else prev.totalIn += Number(c.amount || 0);
              kasbonMap.set(key, prev);
            }
            const kasbonList = Array.from(kasbonMap.values());
            if (kasbonList.length === 0) return null;
            return (
              <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900">
                  Ringkasan Saldo Kasbon Karyawan (Potong Payroll)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  {kasbonList.map((k) => {
                    const sisa = Math.max(0, k.totalOut - k.totalIn);
                    return (
                      <div
                        key={k.name}
                        className="bg-white rounded-xl border border-amber-200 p-3 flex items-center justify-between"
                      >
                        <div>
                          <p className="text-xs font-bold text-slate-900">{k.name}</p>
                          <p className="text-[10px] text-slate-500">
                            Pinjam {formatRupiah(k.totalOut)} · Lunas {formatRupiah(k.totalIn)}
                          </p>
                        </div>
                        <span className="font-mono text-xs font-bold text-rose-700">
                          {formatRupiah(sisa)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Tanggal</th>
                    <th className="px-4 py-3">Tipe</th>
                    <th className="px-4 py-3">Kategori</th>
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">Keterangan</th>
                    <th className="px-4 py-3 text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cashflow.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {c.flow_date}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                            c.flow_type === 'in'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {c.flow_type === 'in' ? 'Masuk' : 'Keluar'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {c.category}
                      </td>
                      <td className="px-4 py-3 uppercase text-xs text-slate-500">
                        {c.channel}
                      </td>
                      <td className="px-4 py-3 text-slate-600 text-xs">
                        {(() => {
                          const desc = String(c.description || '');
                          const proofMatch = desc.match(/(https?:\/\/\S+)/i);
                          const cleanText = proofMatch
                            ? desc.replace(/\|?\s*Bukti:\s*https?:\/\/\S+/i, '').replace(proofMatch[1], '').trim()
                            : desc;
                          return (
                            <div className="flex flex-wrap items-center gap-2">
                              <span>{cleanText || '-'}</span>
                              {proofMatch && (
                                <a
                                  href={proofMatch[1]}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold hover:bg-emerald-100"
                                >
                                  Lihat Bukti TF
                                </a>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-bold ${
                          c.flow_type === 'in' ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {c.flow_type === 'in' ? '+' : '-'}
                        {formatRupiah(c.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
