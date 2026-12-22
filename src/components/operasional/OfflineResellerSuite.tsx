'use client';

import { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Download,
  FileText,
  Minus,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Search,
  ShoppingBag,
  Store,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import { escapeHtml } from '@/lib/number-parser';
import {
  computeOfflineRecap,
  formatMonthLabelID,
  getWeekBucketLabel,
  getWeekOfMonthBucket,
  OfflineOrderRecord,
  OfflinePaymentStatus,
  OfflineSaleMode,
  resolveResellerUnitPrice,
} from '@/lib/offline-invoice';

export interface OfflineVariantOption {
  id: string;
  sku: string;
  color: string;
  size: string;
  harga_fix: number;
  harga_reseller: number;
  stock_qty: number;
  product_name: string;
}

interface CartItem {
  variant_id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  qty: number;
  unit_price: number;
  default_price: number;
  stock_qty: number;
}

interface OfflineResellerSuiteProps {
  variants: OfflineVariantOption[];
  orders: OfflineOrderRecord[];
  isOwner: boolean;
  onSubmitAction: (
    payload: Record<string, unknown>,
    onDone?: (json: Record<string, unknown>) => void
  ) => Promise<void>;
  onError: (msg: string) => void;
}

const SAPAPA_STORE_ADDRESS =
  'Kp. Sindang Mulya RT 003/019, Desa Karamat Mulya, Kec. Soreang, Kab. Bandung 40914';

export default function OfflineResellerSuite({
  variants,
  orders,
  isOwner,
  onSubmitAction,
  onError,
}: OfflineResellerSuiteProps) {
  const todayWIB = getTodayDateWIB();
  const currentMonth = todayWIB.slice(0, 7);

  // ---- POS Form State ----
  const [saleMode, setSaleMode] = useState<OfflineSaleMode>('offline');
  const [orderDate, setOrderDate] = useState(todayWIB);
  const [skuSearch, setSkuSearch] = useState('');
  const [inStockOnly, setInStockOnly] = useState(true);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [discountAmount, setDiscountAmount] = useState('');
  const [shippingFee, setShippingFee] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Tunai');
  const [paymentStatus, setPaymentStatus] = useState<OfflinePaymentStatus>('lunas');
  const [paidAmountInput, setPaidAmountInput] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [lastInvoice, setLastInvoice] = useState<OfflineOrderRecord | null>(null);

  // ---- Recap & History Filter State ----
  const [recapView, setRecapView] = useState<'weekly' | 'monthly'>('weekly');
  const [filterMonth, setFilterMonth] = useState<string>('all');
  const [filterWeek, setFilterWeek] = useState<'all' | '1' | '2' | '3' | '4'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | OfflineSaleMode>('all');
  const [filterPay, setFilterPay] = useState<'all' | 'unpaid' | 'lunas'>('all');
  const [historySearch, setHistorySearch] = useState('');

  // ---- Pelunasan DP/Tempo Modal State ----
  const [settlingOrder, setSettlingOrder] = useState<OfflineOrderRecord | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleNotes, setSettleNotes] = useState('');

  // ---- Searchable SKU Catalog ----
  const filteredVariants = useMemo(() => {
    const tokens = skuSearch
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const out: OfflineVariantOption[] = [];
    for (const v of variants) {
      if (inStockOnly && v.stock_qty <= 0) continue;
      if (tokens.length > 0) {
        const hay = `${v.sku} ${v.product_name} ${v.color} ${v.size}`.toLowerCase();
        if (!tokens.every((t) => hay.includes(t))) continue;
      }
      out.push(v);
      if (out.length >= 30) break;
    }
    return out;
  }, [variants, skuSearch, inStockOnly]);

  function addVariantToCart(v: OfflineVariantOption) {
    const defaultPrice = resolveResellerUnitPrice(v.harga_reseller, v.harga_fix);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.variant_id === v.id);
      if (idx >= 0) {
        const current = prev[idx];
        if (current.qty >= v.stock_qty) {
          onError(`Stok ${v.sku} hanya tersisa ${v.stock_qty} pcs.`);
          return prev;
        }
        return prev.map((c, i) => (i === idx ? { ...c, qty: c.qty + 1 } : c));
      }
      if (v.stock_qty <= 0) {
        onError(`Stok ${v.sku} sedang kosong (0 pcs).`);
        return prev;
      }
      return [
        ...prev,
        {
          variant_id: v.id,
          sku: v.sku,
          product_name: v.product_name,
          color: v.color,
          size: v.size,
          qty: 1,
          unit_price: defaultPrice,
          default_price: defaultPrice,
          stock_qty: v.stock_qty,
        },
      ];
    });
  }

  function updateCartQty(idx: number, nextQty: number) {
    setCart((prev) =>
      prev.map((c, i) => {
        if (i !== idx) return c;
        const clamped = Math.max(1, Math.min(c.stock_qty, Math.round(nextQty || 1)));
        return { ...c, qty: clamped };
      })
    );
  }

  function updateCartPrice(idx: number, nextPrice: number) {
    setCart((prev) =>
      prev.map((c, i) => {
        if (i !== idx) return c;
        return { ...c, unit_price: Math.max(0, Math.round(nextPrice || 0)) };
      })
    );
  }

  const cartTotalPcs = cart.reduce((s, c) => s + c.qty, 0);
  const cartItemsSubtotal = cart.reduce((s, c) => s + c.qty * c.unit_price, 0);
  const parsedDiscount = Math.min(
    cartItemsSubtotal,
    Math.max(0, Math.round(Number(discountAmount || 0)))
  );
  const parsedShipping = Math.max(0, Math.round(Number(shippingFee || 0)));
  const cartGrandTotal = Math.max(0, cartItemsSubtotal - parsedDiscount + parsedShipping);

  // ---- Print Invoice A4/A5 Resmi ----
  function printInvoiceA4(inv: OfflineOrderRecord) {
    const w = window.open('', '_blank', 'width=760,height=880');
    if (!w) return;
    const isOffline = inv.sale_mode === 'offline';
    const titleLabel = isOffline
      ? 'NOTA PEMBELIAN OFFLINE'
      : 'INVOICE RESELLER / GROSIR';
    const totalPcs = inv.items.reduce((s, i) => s + i.qty, 0);
    const rowsHtml = inv.items
      .map(
        (it, idx) => `
      <tr>
        <td style="text-align:center">${idx + 1}</td>
        <td>
          <strong>${escapeHtml(it.product_name)}</strong>
          <div style="font-size:11px;color:#475569;margin-top:2px">SKU: <span style="font-family:monospace">${escapeHtml(it.sku)}</span> &bull; ${escapeHtml(it.color)} / ${escapeHtml(it.size)}</div>
        </td>
        <td style="text-align:center;font-weight:700">${it.qty}</td>
        <td style="text-align:right">${formatRupiah(it.unit_price)}</td>
        <td style="text-align:right;font-weight:700">${formatRupiah(it.subtotal)}</td>
      </tr>`
      )
      .join('');

    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(inv.order_no)} — SAPAPA.ID</title>
      <style>
        @page { size: A4; margin: 14mm; }
        body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; font-size: 12.5px; margin: 0; padding: 20px; }
        .hdr { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2.5px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px; }
        .brand { font-size: 22px; font-weight: 900; letter-spacing: 0.5px; color: #1e1b4b; margin: 0; }
        .addr { font-size: 11px; color: #475569; margin-top: 3px; max-width: 340px; line-height: 1.4; }
        .inv-meta { text-align: right; }
        .inv-title { font-size: 14px; font-weight: 800; color: #4338ca; letter-spacing: 0.4px; }
        .inv-no { font-family: monospace; font-size: 13px; font-weight: 800; margin-top: 4px; }
        .badge { display: inline-block; margin-top: 6px; padding: 3px 10px; border-radius: 999px; font-weight: 800; font-size: 10.5px; text-transform: uppercase; background: ${
          inv.payment_status === 'lunas'
            ? '#dcfce7;color:#166534'
            : inv.payment_status === 'dp'
              ? '#fef3c7;color:#92400e'
              : '#fee2e2;color:#991b1b'
        }; }
        .info-grid { display: flex; justify-content: space-between; gap: 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; margin-bottom: 16px; }
        table { width: 100%; border-collapse: collapse; }
        th { background: #eef2ff; color: #1e1b4b; text-align: left; padding: 8px; font-size: 11px; text-transform: uppercase; border-top: 1px solid #c7d2fe; border-bottom: 1.5px solid #818cf8; }
        td { padding: 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
        .summary-wrap { display: flex; justify-content: space-between; align-items: flex-start; margin-top: 16px; gap: 20px; }
        .note-box { flex: 1; font-size: 11.5px; color: #475569; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 10px 12px; }
        .sum { width: 280px; }
        .sum .row { display: flex; justify-content: space-between; padding: 4px 0; font-size: 12.5px; }
        .sum .grand { border-top: 2px solid #0f172a; margin-top: 6px; padding-top: 8px; font-size: 15px; font-weight: 900; color: #0f172a; }
        .signs { display: flex; justify-content: space-between; margin-top: 44px; text-align: center; font-size: 11.5px; color: #334155; }
        .sign-col { width: 200px; }
        .sign-line { border-bottom: 1px solid #64748b; height: 54px; margin-bottom: 6px; }
        @media print { .no-print { display: none; } body { padding: 0; } }
      </style></head><body>
      <div class="hdr">
        <div>
          <h1 class="brand">SAPAPA.ID</h1>
          <div class="addr">${escapeHtml(SAPAPA_STORE_ADDRESS)}</div>
          <div style="font-size:11px;color:#4338ca;font-weight:700;margin-top:4px">Harga Reseller / Grosir Resmi</div>
        </div>
        <div class="inv-meta">
          <div class="inv-title">${titleLabel}</div>
          <div class="inv-no">${escapeHtml(inv.order_no)}</div>
          <div style="font-size:11.5px;color:#475569;margin-top:2px">Tanggal: <strong>${escapeHtml(inv.order_date)}</strong></div>
          <span class="badge">${escapeHtml(inv.payment_status)} &bull; ${escapeHtml(inv.payment_method || 'Tunai')}</span>
        </div>
      </div>

      <div class="info-grid">
        <div>
          <div style="font-size:10px;text-transform:uppercase;color:#64748b;font-weight:700">Kepada / Pembeli</div>
          <div style="font-size:14px;font-weight:800;margin-top:2px">${escapeHtml(inv.customer_name)}</div>
          ${inv.customer_phone ? `<div style="font-size:12px;color:#334155">WA / Telp: ${escapeHtml(inv.customer_phone)}</div>` : ''}
        </div>
        <div style="text-align:right">
          <div style="font-size:10px;text-transform:uppercase;color:#64748b;font-weight:700">Ringkasan Barang</div>
          <div style="font-size:13px;font-weight:700;margin-top:2px">${inv.items.length} Varian &bull; ${totalPcs} Pcs</div>
          <div style="font-size:11px;color:#475569">Tipe: ${isOffline ? 'Pembelian Offline (Toko/Gudang)' : 'Reseller / Grosir'}</div>
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th style="width:32px;text-align:center">No</th>
            <th>Produk &amp; Varian</th>
            <th style="width:60px;text-align:center">Qty</th>
            <th style="width:110px;text-align:right">Harga Reseller</th>
            <th style="width:120px;text-align:right">Subtotal</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>

      <div class="summary-wrap">
        <div class="note-box">
          <strong>Catatan:</strong><br/>
          ${inv.notes ? escapeHtml(inv.notes) : 'Barang yang sudah dibeli mohon diperiksa kembali saat serah terima.'}
        </div>
        <div class="sum">
          <div class="row"><span>Subtotal Barang (${totalPcs} pcs)</span><span>${formatRupiah(inv.subtotal_items)}</span></div>
          ${inv.discount_amount > 0 ? `<div class="row" style="color:#059669"><span>Diskon</span><span>- ${formatRupiah(inv.discount_amount)}</span></div>` : ''}
          ${inv.shipping_fee > 0 ? `<div class="row"><span>Ongkir / Cargo</span><span>+ ${formatRupiah(inv.shipping_fee)}</span></div>` : ''}
          <div class="row grand"><span>TOTAL TAGIHAN</span><span>${formatRupiah(inv.total_amount)}</span></div>
          <div class="row" style="color:#047857;font-weight:700"><span>Sudah Dibayar</span><span>${formatRupiah(inv.paid_amount)}</span></div>
          ${inv.remaining_amount > 0 ? `<div class="row" style="color:#be123c;font-weight:800"><span>SISA TAGIHAN</span><span>${formatRupiah(inv.remaining_amount)}</span></div>` : ''}
        </div>
      </div>

      <div class="signs">
        <div class="sign-col">
          <div>Penerima / Pembeli</div>
          <div class="sign-line"></div>
          <div>(${escapeHtml(inv.customer_name)})</div>
        </div>
        <div class="sign-col">
          <div>Kasir / Admin SAPAPA.ID</div>
          <div class="sign-line"></div>
          <div>( SAPAPA.ID Official )</div>
        </div>
      </div>

      <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
    w.document.close();
  }

  // ---- Print Struk Thermal 80mm ----
  function printThermalReceipt(inv: OfflineOrderRecord) {
    const w = window.open('', '_blank', 'width=360,height=680');
    if (!w) return;
    const totalPcs = inv.items.reduce((s, i) => s + i.qty, 0);
    const itemsHtml = inv.items
      .map(
        (it) => `
      <div class="it">
        <div class="it-name">${escapeHtml(it.product_name)} (${escapeHtml(it.color)}/${escapeHtml(it.size)})</div>
        <div class="it-line">
          <span>${it.qty} x ${formatRupiah(it.unit_price)}</span>
          <strong>${formatRupiah(it.subtotal)}</strong>
        </div>
      </div>`
      )
      .join('');

    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Struk ${escapeHtml(inv.order_no)}</title>
      <style>
        @page { size: 80mm auto; margin: 3mm; }
        body { font-family: 'Courier New', Courier, monospace; width: 72mm; margin: 0 auto; padding: 6px; color: #000; font-size: 11px; line-height: 1.35; }
        .center { text-align: center; }
        .dash { border-top: 1px dashed #000; margin: 6px 0; }
        .row { display: flex; justify-content: space-between; }
        .it { margin-bottom: 5px; }
        .it-name { font-weight: 700; }
        .it-line { display: flex; justify-content: space-between; padding-left: 6px; }
        .big { font-size: 13px; font-weight: 900; }
      </style></head><body>
      <div class="center">
        <div style="font-size:15px;font-weight:900">SAPAPA.ID</div>
        <div style="font-size:10px">Soreang, Kab. Bandung 40914</div>
        <div style="font-size:10px;font-weight:700">${inv.sale_mode === 'offline' ? 'NOTA OFFLINE (HRG RESELLER)' : 'NOTA RESELLER / GROSIR'}</div>
      </div>
      <div class="dash"></div>
      <div class="row"><span>No:</span><strong>${escapeHtml(inv.order_no)}</strong></div>
      <div class="row"><span>Tgl:</span><span>${escapeHtml(inv.order_date)}</span></div>
      <div class="row"><span>Pembeli:</span><span>${escapeHtml(inv.customer_name)}</span></div>
      ${inv.customer_phone ? `<div class="row"><span>WA:</span><span>${escapeHtml(inv.customer_phone)}</span></div>` : ''}
      <div class="row"><span>Bayar:</span><span>${escapeHtml(inv.payment_status.toUpperCase())} (${escapeHtml(inv.payment_method || 'Tunai')})</span></div>
      <div class="dash"></div>
      ${itemsHtml}
      <div class="dash"></div>
      <div class="row"><span>Subtotal (${totalPcs} pcs)</span><span>${formatRupiah(inv.subtotal_items)}</span></div>
      ${inv.discount_amount > 0 ? `<div class="row"><span>Diskon</span><span>-${formatRupiah(inv.discount_amount)}</span></div>` : ''}
      ${inv.shipping_fee > 0 ? `<div class="row"><span>Ongkir</span><span>+${formatRupiah(inv.shipping_fee)}</span></div>` : ''}
      <div class="row big"><span>TOTAL</span><span>${formatRupiah(inv.total_amount)}</span></div>
      <div class="row"><span>Dibayar</span><span>${formatRupiah(inv.paid_amount)}</span></div>
      ${inv.remaining_amount > 0 ? `<div class="row"><strong>SISA</strong><strong>${formatRupiah(inv.remaining_amount)}</strong></div>` : ''}
      ${inv.notes ? `<div class="dash"></div><div style="font-size:10px">Cat: ${escapeHtml(inv.notes)}</div>` : ''}
      <div class="dash"></div>
      <div class="center" style="font-size:10px;margin-top:6px">
        Terima kasih telah berbelanja di SAPAPA.ID!<br/>
        Simpan struk ini sebagai bukti transaksi resmi.
      </div>
      <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
    w.document.close();
  }

  // ---- Dynamic Months Available ----
  const availableMonths = useMemo(() => {
    const set = new Set<string>([currentMonth]);
    for (const o of orders) {
      const m = String(o.order_date || '').slice(0, 7);
      if (m.length === 7) set.add(m);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [orders, currentMonth]);

  // ---- Filtered Orders for Recap & Table ----
  const filteredOrders = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return orders.filter((o) => {
      if (filterMonth !== 'all' && !o.order_date.startsWith(filterMonth)) return false;
      if (filterWeek !== 'all' && String(getWeekOfMonthBucket(o.order_date)) !== filterWeek) {
        return false;
      }
      if (dateFrom && o.order_date < dateFrom) return false;
      if (dateTo && o.order_date > dateTo) return false;
      if (filterMode !== 'all' && o.sale_mode !== filterMode) return false;
      if (filterPay === 'unpaid' && o.remaining_amount <= 0) return false;
      if (filterPay === 'lunas' && o.remaining_amount > 0) return false;
      if (q) {
        const hay = `${o.order_no} ${o.customer_name} ${o.customer_phone} ${o.items
          .map((i) => `${i.sku} ${i.product_name}`)
          .join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    orders,
    filterMonth,
    filterWeek,
    dateFrom,
    dateTo,
    filterMode,
    filterPay,
    historySearch,
  ]);

  const recap = useMemo(() => computeOfflineRecap(filteredOrders), [filteredOrders]);

  const activePeriodLabel = useMemo(() => {
    const parts: string[] = [];
    if (dateFrom || dateTo) {
      parts.push(`Rentang ${dateFrom || '...'} s/d ${dateTo || '...'}`);
    } else if (filterMonth !== 'all') {
      parts.push(formatMonthLabelID(filterMonth));
      if (filterWeek !== 'all') {
        parts.push(getWeekBucketLabel(Number(filterWeek) as 1 | 2 | 3 | 4));
      }
    } else if (filterWeek !== 'all') {
      parts.push(`Semua Bulan — ${getWeekBucketLabel(Number(filterWeek) as 1 | 2 | 3 | 4)}`);
    } else {
      parts.push('Semua Periode');
    }
    if (filterMode !== 'all') {
      parts.push(filterMode === 'offline' ? 'Khusus Offline' : 'Khusus Reseller');
    }
    if (filterPay !== 'all') {
      parts.push(filterPay === 'unpaid' ? 'Belum Lunas' : 'Lunas');
    }
    return parts.join(' • ');
  }, [filterMonth, filterWeek, dateFrom, dateTo, filterMode, filterPay]);

  // ---- Print Out Rekap Nota (Mingguan / Bulanan) ----
  function printRecapReport() {
    if (filteredOrders.length === 0) {
      onError('Tidak ada data nota pada periode filter ini untuk dicetak.');
      return;
    }
    const w = window.open('', '_blank', 'width=960,height=900');
    if (!w) return;
    const t = recap.totals;
    const buckets = recapView === 'weekly' ? recap.by_week : recap.by_month;

    const bucketRowsHtml = buckets
      .map(
        (b) => `
      <tr>
        <td><strong>${escapeHtml(b.label)}</strong></td>
        <td style="text-align:center">${b.order_count} <span style="color:#64748b">(${b.offline_count} Off / ${b.reseller_count} Rsl)</span></td>
        <td style="text-align:center;font-weight:700">${b.total_pcs}</td>
        <td style="text-align:right;font-weight:700">${formatRupiah(b.total_omzet)}</td>
        ${isOwner ? `<td style="text-align:right">${formatRupiah(b.total_hpp)}</td><td style="text-align:right;color:#047857;font-weight:700">${formatRupiah(b.total_profit)}</td>` : ''}
        <td style="text-align:right;color:#047857">${formatRupiah(b.total_paid)}</td>
        <td style="text-align:right;color:${b.total_remaining > 0 ? '#be123c' : '#64748b'};font-weight:${b.total_remaining > 0 ? '700' : '400'}">${formatRupiah(b.total_remaining)}</td>
      </tr>`
      )
      .join('');

    const orderRowsHtml = filteredOrders
      .map((o, idx) => {
        const pcs = o.items.reduce((s, i) => s + i.qty, 0);
        const itemSummary = o.items
          .map((i) => `${escapeHtml(i.sku)} (${escapeHtml(i.color)}/${escapeHtml(i.size)}) x${i.qty}`)
          .join(', ');
        return `
        <tr>
          <td style="text-align:center">${idx + 1}</td>
          <td>
            <div style="font-family:monospace;font-weight:700">${escapeHtml(o.order_no)}</div>
            <div style="font-size:10px;color:#64748b">${escapeHtml(o.order_date)} (M${getWeekOfMonthBucket(o.order_date)}) &bull; ${o.sale_mode === 'offline' ? 'OFFLINE' : 'RESELLER'}</div>
          </td>
          <td>
            <strong>${escapeHtml(o.customer_name)}</strong>
            ${o.customer_phone ? `<div style="font-size:10px;color:#64748b">${escapeHtml(o.customer_phone)}</div>` : ''}
          </td>
          <td style="font-size:10.5px">${itemSummary}</td>
          <td style="text-align:center;font-weight:700">${pcs}</td>
          <td style="text-align:right;font-weight:700">${formatRupiah(o.total_amount)}</td>
          <td style="text-align:right;color:#047857">${formatRupiah(o.paid_amount)}</td>
          <td style="text-align:right;color:${o.remaining_amount > 0 ? '#be123c' : '#64748b'}">${formatRupiah(o.remaining_amount)}</td>
          <td style="text-align:center;font-weight:700;text-transform:uppercase;font-size:10px">${escapeHtml(o.payment_status)}</td>
        </tr>`;
      })
      .join('');

    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Rekap Penjualan Offline & Reseller — SAPAPA.ID</title>
      <style>
        @page { size: A4 landscape; margin: 12mm; }
        body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; font-size: 11.5px; margin: 0; padding: 14px; }
        .hdr { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2.5px solid #0f172a; padding-bottom: 10px; margin-bottom: 14px; }
        h1 { margin: 0; font-size: 18px; color: #1e1b4b; }
        .kpi-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; }
        .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
        .kpi .lbl { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
        .kpi .val { font-size: 16px; font-weight: 900; margin-top: 3px; }
        h2 { font-size: 12.5px; text-transform: uppercase; color: #312e81; margin: 14px 0 6px; letter-spacing: 0.3px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
        th { background: #eef2ff; color: #1e1b4b; padding: 6px 8px; font-size: 10px; text-transform: uppercase; text-align: left; border-top: 1px solid #c7d2fe; border-bottom: 1.5px solid #818cf8; }
        td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
        tfoot td { background: #f1f5f9; font-weight: 800; border-top: 2px solid #0f172a; }
        .signs { display: flex; justify-content: space-between; margin-top: 26px; text-align: center; font-size: 11px; }
        .sign-box { width: 180px; }
        .sign-line { border-bottom: 1px solid #64748b; height: 42px; margin-bottom: 4px; }
        @media print { body { padding: 0; } }
      </style></head><body>
      <div class="hdr">
        <div>
          <h1>LAPORAN REKAP PENJUALAN OFFLINE &amp; RESELLER — SAPAPA.ID</h1>
          <div style="font-size:11px;color:#475569;margin-top:2px">${escapeHtml(SAPAPA_STORE_ADDRESS)}</div>
        </div>
        <div style="text-align:right">
          <div style="font-weight:800;color:#4338ca">${escapeHtml(activePeriodLabel)}</div>
          <div style="font-size:10.5px;color:#64748b">Dicetak: ${escapeHtml(todayWIB)}</div>
        </div>
      </div>

      <div class="kpi-row">
        <div class="kpi"><div class="lbl">Total Nota &amp; Qty</div><div class="val">${t.order_count} Nota (${t.total_pcs} pcs)</div><div style="font-size:10px;color:#64748b">${t.offline_count} Offline &bull; ${t.reseller_count} Reseller</div></div>
        <div class="kpi"><div class="lbl">Total Omzet</div><div class="val">${formatRupiah(t.total_omzet)}</div><div style="font-size:10px;color:#64748b">Diskon: ${formatRupiah(t.total_discount)} &bull; Ongkir: ${formatRupiah(t.total_shipping)}</div></div>
        <div class="kpi"><div class="lbl">${isOwner ? 'Estimasi Laba Bersih' : 'Total Kas Masuk'}</div><div class="val" style="color:#047857">${formatRupiah(isOwner ? t.total_profit : t.total_paid)}</div><div style="font-size:10px;color:#64748b">${isOwner ? `HPP: ${formatRupiah(t.total_hpp)}` : 'Sudah diterima'}</div></div>
        <div class="kpi"><div class="lbl">Piutang Belum Lunas</div><div class="val" style="color:${t.total_remaining > 0 ? '#be123c' : '#047857'}">${formatRupiah(t.total_remaining)}</div><div style="font-size:10px;color:#64748b">Terbayar: ${formatRupiah(t.total_paid)}</div></div>
      </div>

      <h2>Ringkasan ${recapView === 'weekly' ? 'Per Minggu (M1–M4)' : 'Per Bulan'}</h2>
      <table>
        <thead>
          <tr>
            <th>Periode</th>
            <th style="text-align:center">Transaksi</th>
            <th style="text-align:center">Qty (Pcs)</th>
            <th style="text-align:right">Omzet</th>
            ${isOwner ? '<th style="text-align:right">HPP</th><th style="text-align:right">Laba Bersih</th>' : ''}
            <th style="text-align:right">Terbayar</th>
            <th style="text-align:right">Piutang</th>
          </tr>
        </thead>
        <tbody>${bucketRowsHtml}</tbody>
        <tfoot>
          <tr>
            <td>TOTAL</td>
            <td style="text-align:center">${t.order_count} Nota</td>
            <td style="text-align:center">${t.total_pcs}</td>
            <td style="text-align:right">${formatRupiah(t.total_omzet)}</td>
            ${isOwner ? `<td style="text-align:right">${formatRupiah(t.total_hpp)}</td><td style="text-align:right">${formatRupiah(t.total_profit)}</td>` : ''}
            <td style="text-align:right">${formatRupiah(t.total_paid)}</td>
            <td style="text-align:right">${formatRupiah(t.total_remaining)}</td>
          </tr>
        </tfoot>
      </table>

      <h2>Rincian Daftar Nota / Invoice (${filteredOrders.length} Transaksi)</h2>
      <table>
        <thead>
          <tr>
            <th style="width:28px;text-align:center">No</th>
            <th style="width:145px">No. Invoice &amp; Tgl</th>
            <th style="width:130px">Pembeli / Reseller</th>
            <th>Detail Item SKU</th>
            <th style="width:45px;text-align:center">Pcs</th>
            <th style="width:92px;text-align:right">Total Nota</th>
            <th style="width:90px;text-align:right">Terbayar</th>
            <th style="width:85px;text-align:right">Sisa</th>
            <th style="width:55px;text-align:center">Status</th>
          </tr>
        </thead>
        <tbody>${orderRowsHtml}</tbody>
      </table>

      <div class="signs">
        <div class="sign-box"><div>Disiapkan Oleh (Admin/Kasir)</div><div class="sign-line"></div><div>( _____________________ )</div></div>
        <div class="sign-box"><div>Disetujui Oleh (Owner SAPAPA.ID)</div><div class="sign-line"></div><div>( Gilfan Fawaz Rasidin )</div></div>
      </div>
      <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
    w.document.close();
  }

  // ---- Export Excel Multi-Sheet (.xlsx) ----
  async function handleExportExcel() {
    if (filteredOrders.length === 0) {
      onError('Tidak ada data nota untuk di-export ke Excel.');
      return;
    }
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();

    const notaSheetData = filteredOrders.map((o) => ({
      'No. Invoice': o.order_no,
      Tanggal: o.order_date,
      Minggu: `M${getWeekOfMonthBucket(o.order_date)}`,
      Bulan: o.order_date.slice(0, 7),
      Tipe: o.sale_mode === 'offline' ? 'Pembelian Offline' : 'Reseller',
      'Nama Pembeli': o.customer_name,
      'No. WA': o.customer_phone || '-',
      'Jumlah SKU': o.items.length,
      'Total Pcs': o.items.reduce((s, i) => s + i.qty, 0),
      'Rincian SKU': o.items.map((i) => `${i.sku} (${i.color}/${i.size}) x${i.qty}`).join('; '),
      'Subtotal Barang': o.subtotal_items,
      Diskon: o.discount_amount,
      Ongkir: o.shipping_fee,
      'Total Tagihan': o.total_amount,
      ...(isOwner ? { HPP: o.total_hpp, 'Laba Bersih': o.est_profit } : {}),
      Terbayar: o.paid_amount,
      'Sisa Piutang': o.remaining_amount,
      'Status Bayar': o.payment_status.toUpperCase(),
      'Metode Bayar': o.payment_method,
      Catatan: o.notes || '',
    }));

    const weeklySheetData = recap.by_week.map((b) => ({
      Periode: b.label,
      Bulan: b.month,
      Minggu: `M${b.week ?? 1}`,
      'Total Nota': b.order_count,
      'Nota Offline': b.offline_count,
      'Nota Reseller': b.reseller_count,
      'Total Pcs': b.total_pcs,
      'Total Omzet': b.total_omzet,
      ...(isOwner ? { 'Total HPP': b.total_hpp, 'Laba Bersih': b.total_profit } : {}),
      Terbayar: b.total_paid,
      Piutang: b.total_remaining,
    }));

    const monthlySheetData = recap.by_month.map((b) => ({
      Bulan: b.label,
      Kode: b.month,
      'Total Nota': b.order_count,
      'Nota Offline': b.offline_count,
      'Nota Reseller': b.reseller_count,
      'Total Pcs': b.total_pcs,
      'Total Omzet': b.total_omzet,
      ...(isOwner ? { 'Total HPP': b.total_hpp, 'Laba Bersih': b.total_profit } : {}),
      Terbayar: b.total_paid,
      Piutang: b.total_remaining,
    }));

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(notaSheetData), 'Daftar Nota');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(weeklySheetData), 'Rekap Mingguan');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(monthlySheetData), 'Rekap Bulanan');

    const slug = filterMonth === 'all' ? 'Semua_Periode' : filterMonth;
    XLSX.writeFile(wb, `Rekap_Offline_Reseller_SAPAPA_${slug}.xlsx`);
  }

  async function handleSubmitOrder(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (cart.length === 0) {
      onError('Pilih minimal 1 SKU produk ke keranjang terlebih dahulu.');
      return;
    }
    setSubmitting(true);
    try {
      await onSubmitAction(
        {
          type: 'reseller_order',
          sale_mode: saleMode,
          order_date: orderDate,
          items: cart.map((c) => ({
            variant_id: c.variant_id,
            qty: c.qty,
            unit_price: c.unit_price,
          })),
          customer_name:
            customerName.trim() || (saleMode === 'offline' ? 'Pembeli Offline' : 'Reseller'),
          customer_phone: customerPhone.trim(),
          discount_amount: parsedDiscount,
          shipping_fee: parsedShipping,
          payment_method: paymentStatus === 'tempo' ? 'Tempo' : paymentMethod,
          payment_status: paymentStatus,
          paid_amount: paymentStatus === 'dp' ? Number(paidAmountInput || 0) : undefined,
          notes: notes.trim(),
        },
        (json) => {
          if (json.invoice) {
            setLastInvoice(json.invoice as OfflineOrderRecord);
          }
          setCart([]);
          setCustomerName('');
          setCustomerPhone('');
          setDiscountAmount('');
          setShippingFee('');
          setPaidAmountInput('');
          setNotes('');
          setPaymentStatus('lunas');
          setPaymentMethod('Tunai');
        }
      );
    } finally {
      setSubmitting(false);
    }
  }

  const unpaidAllCount = orders.filter((o) => o.remaining_amount > 0).length;
  const recapBuckets = recapView === 'weekly' ? recap.by_week : recap.by_month;

  return (
    <div className="space-y-6">
      {/* Banner Auto-Generated Invoice terbaru siap cetak */}
      {lastInvoice && (
        <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-bold text-emerald-950">
                Invoice Terbuat Otomatis: <span className="font-mono">{lastInvoice.order_no}</span>
              </div>
              <div className="text-xs text-emerald-800 mt-0.5">
                {lastInvoice.sale_mode === 'offline' ? 'Pembelian Offline' : 'Order Reseller'} •{' '}
                <strong>{lastInvoice.customer_name}</strong> • Total{' '}
                <strong>{formatRupiah(lastInvoice.total_amount)}</strong> (
                {lastInvoice.payment_status.toUpperCase()})
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => printInvoiceA4(lastInvoice)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Nota A4/A5
            </button>
            <button
              type="button"
              onClick={() => printThermalReceipt(lastInvoice)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 shadow-xs"
            >
              <Receipt className="w-3.5 h-3.5" />
              Struk 80mm
            </button>
          </div>
        </div>
      )}

      {/* SECTION 1: FORM POS PEMBELIAN OFFLINE & RESELLER */}
      <form
        onSubmit={handleSubmitOrder}
        className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 shadow-xs space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              POS Pembelian Offline &amp; Order Reseller (Auto Harga Reseller + Auto Invoice)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Harga satuan otomatis mengambil data <strong>Master Harga Reseller</strong>, stok
              gudang langsung terpotong, nomor invoice urut otomatis, &amp; siap cetak nota.
            </p>
          </div>

          {/* Toggle Tipe Transaksi */}
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold shrink-0">
            <button
              type="button"
              onClick={() => setSaleMode('offline')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-all ${
                saleMode === 'offline'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Store className="w-3.5 h-3.5" />
              Pembelian Offline
            </button>
            <button
              type="button"
              onClick={() => setSaleMode('reseller')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-all ${
                saleMode === 'reseller'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Order Reseller / Grosir
            </button>
          </div>
        </div>

        {/* 1. Pencarian & Pilih SKU */}
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-700 uppercase flex items-center gap-2">
              <ShoppingBag className="w-3.5 h-3.5 text-indigo-600" />
              1. Cari &amp; Pilih Produk (Harga Otomatis: Harga Reseller)
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={inStockOnly}
                onChange={(e) => setInStockOnly(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              Hanya tampilkan stok tersedia (&gt; 0)
            </label>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={skuSearch}
              onChange={(e) => setSkuSearch(e.target.value)}
              placeholder="Ketik SKU, nama produk, warna, atau ukuran (contoh: COAT HITAM M / ABAYA)..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>

          {/* Grid Hasil Pencarian Produk */}
          <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {filteredVariants.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                Tidak ada varian cocok dengan kata kunci &ldquo;{skuSearch}&rdquo;.
              </div>
            ) : (
              filteredVariants.map((v) => {
                const effPrice = resolveResellerUnitPrice(v.harga_reseller, v.harga_fix);
                const isFallbackFix = v.harga_reseller <= 0 && v.harga_fix > 0;
                const inCart = cart.find((c) => c.variant_id === v.id);
                return (
                  <div
                    key={v.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-indigo-50/40 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-bold text-indigo-700">
                          {v.sku}
                        </span>
                        <span className="text-xs font-semibold text-slate-800 truncate">
                          {v.product_name}
                        </span>
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-medium">
                          {v.color} / {v.size}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 mt-1 text-[11px]">
                        <span
                          className={`font-bold ${
                            v.stock_qty > 5
                              ? 'text-emerald-700'
                              : v.stock_qty > 0
                                ? 'text-amber-700'
                                : 'text-rose-600'
                          }`}
                        >
                          Stok: {v.stock_qty} pcs
                        </span>
                        <span className="font-bold text-slate-900">
                          {formatRupiah(effPrice)}
                          {isFallbackFix ? (
                            <span className="ml-1 text-[10px] font-normal text-amber-600">
                              (Harga Fix)
                            </span>
                          ) : (
                            <span className="ml-1 text-[10px] font-normal text-indigo-600">
                              (Harga Reseller)
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={v.stock_qty <= 0}
                      onClick={() => addVariantToCart(v)}
                      className={`shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                        v.stock_qty <= 0
                          ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                          : inCart
                            ? 'bg-indigo-100 text-indigo-800 hover:bg-indigo-200'
                            : 'bg-indigo-600 text-white hover:bg-indigo-700'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {inCart ? `Di Keranjang (${inCart.qty})` : 'Tambah'}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Keranjang Aktif */}
          {cart.length > 0 && (
            <div className="bg-white rounded-xl border border-indigo-200 overflow-hidden">
              <div className="px-3.5 py-2 bg-indigo-50/70 border-b border-indigo-100 flex items-center justify-between">
                <span className="text-xs font-bold text-indigo-950">
                  Keranjang Belanja ({cart.length} Varian • {cartTotalPcs} pcs)
                </span>
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-[11px] font-semibold text-rose-600 hover:underline"
                >
                  Kosongkan
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2">Produk &amp; SKU</th>
                      <th className="px-3 py-2 text-center w-32">Qty</th>
                      <th className="px-3 py-2 text-right w-40">Harga Satuan (Rp)</th>
                      <th className="px-3 py-2 text-right w-32">Subtotal</th>
                      <th className="px-2 py-2 w-8" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cart.map((c, idx) => (
                      <tr key={c.variant_id}>
                        <td className="px-3 py-2">
                          <div className="font-mono font-bold text-indigo-700">{c.sku}</div>
                          <div className="text-[11px] text-slate-600">
                            {c.product_name} ({c.color}/{c.size}) • Stok:{' '}
                            <strong>{c.stock_qty}</strong>
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="inline-flex items-center gap-1 justify-center w-full">
                            <button
                              type="button"
                              onClick={() => updateCartQty(idx, c.qty - 1)}
                              className="w-6 h-6 rounded-md border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <input
                              type="number"
                              min={1}
                              max={c.stock_qty}
                              value={c.qty}
                              onChange={(e) => updateCartQty(idx, Number(e.target.value))}
                              className="w-12 text-center py-1 rounded-md border border-slate-200 font-bold"
                            />
                            <button
                              type="button"
                              onClick={() => updateCartQty(idx, c.qty + 1)}
                              className="w-6 h-6 rounded-md border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1 justify-end">
                            <input
                              type="number"
                              min={0}
                              value={c.unit_price}
                              onChange={(e) => updateCartPrice(idx, Number(e.target.value))}
                              className="w-28 text-right px-2 py-1 rounded-md border border-slate-200 font-semibold"
                            />
                            {c.unit_price !== c.default_price && (
                              <button
                                type="button"
                                title={`Reset ke Harga Reseller (${formatRupiah(c.default_price)})`}
                                onClick={() => updateCartPrice(idx, c.default_price)}
                                className="p-1 text-indigo-600 hover:bg-indigo-50 rounded"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-bold text-slate-900">
                          {formatRupiah(c.qty * c.unit_price)}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) => prev.filter((_, i) => i !== idx))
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
              </div>
            </div>
          )}
        </div>

        {/* 2. Data Pembeli, Diskon, Ongkir & Pembayaran */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              {saleMode === 'offline' ? 'Nama Pembeli (Offline) *' : 'Nama Reseller *'}
            </label>
            <input
              required
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder={
                saleMode === 'offline'
                  ? 'Contoh: Ibu Dewi (Walk-in Toko)'
                  : 'Contoh: Kak Rina Reseller Bandung'
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              No. WhatsApp (Opsional)
            </label>
            <input
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="0812..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Tanggal Nota
            </label>
            <input
              type="date"
              value={orderDate}
              onChange={(e) => setOrderDate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Metode Pembayaran
            </label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
            >
              <option value="Tunai">Tunai / Cash</option>
              <option value="Transfer Bank">Transfer Bank (BCA/BRI/Mandiri)</option>
              <option value="QRIS">QRIS</option>
              <option value="Tempo">Tempo / Piutang</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Status Pembayaran
            </label>
            <select
              value={paymentStatus}
              onChange={(e) =>
                setPaymentStatus(e.target.value as OfflinePaymentStatus)
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
            >
              <option value="lunas">Lunas (Otomatis Masuk Kas)</option>
              <option value="dp">Bayar DP Sebagian</option>
              <option value="tempo">Tempo / Belum Bayar</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Diskon Nota (Rp)
            </label>
            <input
              type="number"
              min={0}
              value={discountAmount}
              onChange={(e) => setDiscountAmount(e.target.value)}
              placeholder="0"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Ongkir / Cargo (Rp)
            </label>
            <input
              type="number"
              min={0}
              value={shippingFee}
              onChange={(e) => setShippingFee(e.target.value)}
              placeholder="0"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
          {paymentStatus === 'dp' ? (
            <div>
              <label className="block text-xs font-semibold text-indigo-700 mb-1">
                Nominal DP Masuk (Rp) *
              </label>
              <input
                type="number"
                min={1}
                max={cartGrandTotal || undefined}
                required
                value={paidAmountInput}
                onChange={(e) => setPaidAmountInput(e.target.value)}
                placeholder="Contoh: 250000"
                className="w-full px-3 py-2 rounded-xl border border-indigo-300 text-sm font-bold"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Catatan Nota (Opsional)
              </label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ambil di gudang / Cargo JNE JTR"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
          )}
        </div>

        {/* Footer Total & Tombol Simpan */}
        <div className="rounded-xl bg-slate-900 text-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs">
            <div>
              <span className="text-slate-400 block">Subtotal ({cartTotalPcs} pcs)</span>
              <span className="font-bold text-sm">{formatRupiah(cartItemsSubtotal)}</span>
            </div>
            {parsedDiscount > 0 && (
              <div>
                <span className="text-emerald-300 block">Diskon</span>
                <span className="font-bold text-sm text-emerald-300">
                  - {formatRupiah(parsedDiscount)}
                </span>
              </div>
            )}
            {parsedShipping > 0 && (
              <div>
                <span className="text-slate-400 block">Ongkir</span>
                <span className="font-bold text-sm">+ {formatRupiah(parsedShipping)}</span>
              </div>
            )}
            <div className="sm:border-l sm:border-slate-700 sm:pl-6">
              <span className="text-indigo-300 block font-semibold uppercase text-[10px]">
                Grand Total Invoice ({saleMode === 'offline' ? 'INV-OFF' : 'INV-RSL'})
              </span>
              <span className="font-black text-xl tracking-tight">
                {formatRupiah(cartGrandTotal)}
              </span>
            </div>
          </div>
          <button
            type="submit"
            disabled={submitting || cart.length === 0}
            className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl text-sm font-bold bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 disabled:cursor-not-allowed text-white shadow-sm transition-colors shrink-0"
          >
            <FileText className="w-4 h-4" />
            {submitting
              ? 'Menyimpan...'
              : 'Simpan Transaksi & Generate Invoice'}
          </button>
        </div>
      </form>

      {/* SECTION 2: REKAP PENJUALAN OFFLINE & RESELLER (MINGGUAN M1-M4 & BULANAN) */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 shadow-xs space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-indigo-600" />
              Rekap Penjualan Offline &amp; Reseller (Mingguan &amp; Bulanan)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Periode aktif: <strong className="text-slate-800">{activePeriodLabel}</strong> •
              Kumpulkan penjualan per minggu (M1–M4) hingga per bulan, export Excel, atau cetak
              rekap &amp; nota satuan.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={printRecapReport}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Out Rekap Nota
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel (.xlsx)
            </button>
          </div>
        </div>

        {/* Filter Bar Periode Mingguan / Bulanan / Kustom */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Bulan
            </label>
            <select
              value={filterMonth}
              onChange={(e) => {
                setFilterMonth(e.target.value);
                setDateFrom('');
                setDateTo('');
              }}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold"
            >
              <option value="all">Semua Bulan</option>
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {formatMonthLabelID(m)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Minggu Ke-
            </label>
            <select
              value={filterWeek}
              onChange={(e) => {
                setFilterWeek(e.target.value as 'all' | '1' | '2' | '3' | '4');
                setDateFrom('');
                setDateTo('');
              }}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold"
            >
              <option value="all">Semua Minggu</option>
              <option value="1">M1 (Tgl 1–7)</option>
              <option value="2">M2 (Tgl 8–14)</option>
              <option value="3">M3 (Tgl 15–21)</option>
              <option value="4">M4 (Tgl 22–31)</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Dari Tanggal
            </label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Sampai Tanggal
            </label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Tipe &amp; Status
            </label>
            <div className="grid grid-cols-2 gap-1">
              <select
                value={filterMode}
                onChange={(e) => setFilterMode(e.target.value as 'all' | OfflineSaleMode)}
                className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold"
              >
                <option value="all">Semua</option>
                <option value="offline">Offline</option>
                <option value="reseller">Reseller</option>
              </select>
              <select
                value={filterPay}
                onChange={(e) => setFilterPay(e.target.value as 'all' | 'unpaid' | 'lunas')}
                className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold"
              >
                <option value="all">Semua</option>
                <option value="unpaid">Piutang ({unpaidAllCount})</option>
                <option value="lunas">Lunas</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Cari Invoice / Pembeli
            </label>
            <input
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="INV-OFF / nama / SKU..."
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
            />
          </div>
        </div>

        {/* 4 KPI Cards Rekap */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl p-4 bg-slate-50 border border-slate-200">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-500">
              <span>Total Nota &amp; Qty</span>
              <FileText className="w-4 h-4 text-indigo-500" />
            </div>
            <div className="text-xl font-black text-slate-900 mt-1">
              {recap.totals.order_count} Nota{' '}
              <span className="text-sm font-bold text-indigo-600">
                ({recap.totals.total_pcs} pcs)
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {recap.totals.offline_count} Offline • {recap.totals.reseller_count} Reseller
            </div>
          </div>

          <div className="rounded-xl p-4 bg-indigo-50/60 border border-indigo-200">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase text-indigo-700">
              <span>Total Omzet</span>
              <ShoppingBag className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-xl font-black text-indigo-950 mt-1">
              {formatRupiah(recap.totals.total_omzet)}
            </div>
            <div className="text-[11px] text-indigo-700/80 mt-1">
              Diskon {formatRupiah(recap.totals.total_discount)} • Ongkir{' '}
              {formatRupiah(recap.totals.total_shipping)}
            </div>
          </div>

          <div className="rounded-xl p-4 bg-emerald-50/60 border border-emerald-200">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase text-emerald-700">
              <span>{isOwner ? 'Estimasi Laba Bersih' : 'Kas Masuk (Terbayar)'}</span>
              <TrendingUp className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-xl font-black text-emerald-900 mt-1">
              {formatRupiah(isOwner ? recap.totals.total_profit : recap.totals.total_paid)}
            </div>
            <div className="text-[11px] text-emerald-700/80 mt-1">
              {isOwner
                ? `HPP ${formatRupiah(recap.totals.total_hpp)} • Margin ${
                    recap.totals.total_omzet > 0
                      ? ((recap.totals.total_profit / recap.totals.total_omzet) * 100).toFixed(1)
                      : '0.0'
                  }%`
                : 'Total pembayaran lunas & DP'}
            </div>
          </div>

          <div
            className={`rounded-xl p-4 border ${
              recap.totals.total_remaining > 0
                ? 'bg-amber-50/70 border-amber-200'
                : 'bg-slate-50 border-slate-200'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-600">
              <span>Piutang Belum Lunas</span>
              <Wallet className="w-4 h-4 text-amber-600" />
            </div>
            <div
              className={`text-xl font-black mt-1 ${
                recap.totals.total_remaining > 0 ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              {formatRupiah(recap.totals.total_remaining)}
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              Sudah dibayar: {formatRupiah(recap.totals.total_paid)}
            </div>
          </div>
        </div>

        {/* Tabel Agregat Per Minggu (M1-M4) / Per Bulan */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
              <button
                type="button"
                onClick={() => setRecapView('weekly')}
                className={`px-3 py-1.5 rounded-lg transition-colors ${
                  recapView === 'weekly'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Rekap Per Minggu (M1–M4)
              </button>
              <button
                type="button"
                onClick={() => setRecapView('monthly')}
                className={`px-3 py-1.5 rounded-lg transition-colors ${
                  recapView === 'monthly'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Rekap Per Bulan
              </button>
            </div>
            {(filterMonth !== 'all' || filterWeek !== 'all' || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setFilterMonth('all');
                  setFilterWeek('all');
                  setDateFrom('');
                  setDateTo('');
                }}
                className="text-xs font-semibold text-indigo-600 hover:underline"
              >
                Reset Filter Periode
              </button>
            )}
          </div>

          {recapBuckets.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="px-3 py-2.5">
                      {recapView === 'weekly' ? 'Periode Minggu' : 'Periode Bulan'}
                    </th>
                    <th className="px-3 py-2.5 text-center">Nota (Off / Rsl)</th>
                    <th className="px-3 py-2.5 text-center">Qty (Pcs)</th>
                    <th className="px-3 py-2.5 text-right">Omzet</th>
                    {isOwner && <th className="px-3 py-2.5 text-right">HPP</th>}
                    {isOwner && <th className="px-3 py-2.5 text-right">Laba Bersih</th>}
                    <th className="px-3 py-2.5 text-right">Terbayar</th>
                    <th className="px-3 py-2.5 text-right">Piutang</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {recapBuckets.map((b) => (
                    <tr
                      key={b.key}
                      onClick={() => {
                        setFilterMonth(b.month);
                        setFilterWeek(b.week ? (String(b.week) as '1' | '2' | '3' | '4') : 'all');
                        setDateFrom('');
                        setDateTo('');
                      }}
                      className="hover:bg-indigo-50/50 cursor-pointer transition-colors"
                      title="Klik untuk memfilter daftar nota ke periode ini"
                    >
                      <td className="px-3 py-2.5 font-bold text-indigo-900">{b.label}</td>
                      <td className="px-3 py-2.5 text-center">
                        <span className="font-bold text-slate-800">{b.order_count}</span>{' '}
                        <span className="text-[10px] text-slate-400">
                          ({b.offline_count} / {b.reseller_count})
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-center font-bold text-slate-700">
                        {b.total_pcs}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold text-slate-900">
                        {formatRupiah(b.total_omzet)}
                      </td>
                      {isOwner && (
                        <td className="px-3 py-2.5 text-right text-slate-600">
                          {formatRupiah(b.total_hpp)}
                        </td>
                      )}
                      {isOwner && (
                        <td className="px-3 py-2.5 text-right font-bold text-emerald-700">
                          {formatRupiah(b.total_profit)}
                        </td>
                      )}
                      <td className="px-3 py-2.5 text-right font-semibold text-emerald-700">
                        {formatRupiah(b.total_paid)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold">
                        <span
                          className={
                            b.total_remaining > 0 ? 'text-rose-600' : 'text-slate-400 font-normal'
                          }
                        >
                          {formatRupiah(b.total_remaining)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Inline Modal Pelunasan DP / Tempo */}
        {settlingOrder && (
          <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-bold text-indigo-900">
                  Catat Pembayaran / Pelunasan — {settlingOrder.order_no} (
                  {settlingOrder.customer_name})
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
                  Catatan Transfer / Tunai (Opsional)
                </label>
                <input
                  value={settleNotes}
                  onChange={(e) => setSettleNotes(e.target.value)}
                  placeholder="Contoh: Transfer BCA lunas"
                  className="w-full px-3 py-2 rounded-xl border border-indigo-200 bg-white text-sm"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => {
                    if (!settlingOrder.id) return;
                    onSubmitAction(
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

        {/* Tabel Rincian Daftar Nota / Invoice */}
        {filteredOrders.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-8 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            Belum ada transaksi pembelian offline / reseller pada periode filter ini.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2.5">No. Invoice &amp; Tgl</th>
                  <th className="px-3 py-2.5">Pembeli / Reseller</th>
                  <th className="px-3 py-2.5">Detail Produk</th>
                  <th className="px-3 py-2.5 text-right">Total Nota</th>
                  <th className="px-3 py-2.5 text-right">Dibayar / Sisa</th>
                  <th className="px-3 py-2.5 text-center">Status</th>
                  <th className="px-3 py-2.5 text-right">Print Out &amp; Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredOrders.map((ord) => {
                  const totalPcs = ord.items.reduce((s, i) => s + i.qty, 0);
                  const weekNum = getWeekOfMonthBucket(ord.order_date);
                  return (
                    <tr key={ord.order_no} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                              ord.sale_mode === 'offline'
                                ? 'bg-indigo-100 text-indigo-700'
                                : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {ord.sale_mode === 'offline' ? 'OFFLINE' : 'RESELLER'}
                          </span>
                          <span className="font-mono font-bold text-slate-900">
                            {ord.order_no}
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          {ord.order_date} • M{weekNum} • {ord.payment_method || 'Tunai'}
                        </span>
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
                        <span className="block text-[10px] text-slate-400 truncate max-w-[220px]">
                          {ord.items.map((i) => `${i.sku} x${i.qty}`).join(', ')}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span className="font-bold text-slate-900 block">
                          {formatRupiah(ord.total_amount)}
                        </span>
                        {(ord.discount_amount > 0 || ord.shipping_fee > 0) && (
                          <span className="text-[10px] text-slate-400">
                            {ord.discount_amount > 0 ? `Disc -${formatRupiah(ord.discount_amount)}` : ''}
                            {ord.discount_amount > 0 && ord.shipping_fee > 0 ? ' • ' : ''}
                            {ord.shipping_fee > 0 ? `Ongkir +${formatRupiah(ord.shipping_fee)}` : ''}
                          </span>
                        )}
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
                        <div className="inline-flex items-center gap-1 flex-wrap justify-end">
                          {ord.remaining_amount > 0 && ord.id && (
                            <button
                              type="button"
                              onClick={() => {
                                setSettlingOrder(ord);
                                setSettleAmount(String(ord.remaining_amount));
                                setSettleNotes('');
                              }}
                              className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10.5px] font-bold"
                            >
                              Lunasi
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => printInvoiceA4(ord)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10.5px] font-bold"
                            title="Cetak Nota Resmi A4/A5"
                          >
                            <Printer className="w-3 h-3" />
                            Nota A4
                          </button>
                          <button
                            type="button"
                            onClick={() => printThermalReceipt(ord)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10.5px] font-semibold"
                            title="Cetak Struk Thermal 80mm"
                          >
                            <Receipt className="w-3 h-3" />
                            80mm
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
    </div>
  );
}
