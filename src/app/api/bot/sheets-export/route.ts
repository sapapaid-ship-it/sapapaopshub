import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSessionUser } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  // Izinkan akses via Owner session (dari Dashboard) ATAU x-api-key (dari Google Apps Script / Bot)
  const sessionUser = await getSessionUser();
  const isOwnerSession = sessionUser?.role === 'owner';

  if (!isOwnerSession) {
    const authError = verifyBotApiKey(req);
    if (authError) return authError;
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Supabase belum dikonfigurasi.' },
      { status: 503 }
    );
  }

  const [
    variantsRes,
    ordRes,
    shpRes,
    retRes,
    adsRes,
    hostRes,
    cfRes,
    lrRes,
    invRes,
  ] = await Promise.all([
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('product_variants')
          .select(
            'id, sku, color, size, hpp, packing_cost, harga_jual_shopee, harga_jual_tiktok, harga_jual_lazada, harga_fix, harga_reseller, stock_qty, min_stock_alert, products(name, category)'
          )
          .order('sku', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('orders')
          .select(
            'id, order_date, order_no, channel, customer_name, status, gross_amount, admin_fee, net_amount, total_hpp, estimated_profit, notes'
          )
          .order('order_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 50000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('shipments')
          .select(
            'id, shipped_at, tracking_no, order_no, channel, courier, item_summary, order_note, is_pinned, issue_tag, delivery_status, courier_last_status, courier_last_location, scanned_by'
          )
          .order('is_pinned', { ascending: false })
          .order('shipped_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 50000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('returns')
          .select(
            'id, created_at, return_no, order_no, channel, return_tracking_no, original_tracking_no, courier, sku, qty, arrival_status, arrived_at, status, refund_amount, reason'
          )
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 20000, initialParallel: true }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('ad_spends')
          .select('id, ad_date, platform, campaign_name, spend_amount, notes')
          .order('ad_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000 }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('hosts_affiliates')
          .select(
            'id, session_date, name, handle, role, session_hours, base_fee, sales_generated, commission_rate, commission_amount, status'
          )
          .order('session_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000 }
    ),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('cashflow')
          .select('id, flow_date, flow_type, category, channel, amount, description')
          .order('flow_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000 }
    ),
    supabase
      .from('v_monthly_income_statement')
      .select('*')
      .order('report_month', { ascending: false }),
    supabase.from('v_inventory_valuation').select('*').maybeSingle(),
  ]);

  // JANGAN kembalikan sheet kosong jika ada query gagal (mencegah Google Sheet backup tertimpa kosong!)
  const queryErrors = [
    variantsRes.error && `product_variants: ${variantsRes.error.message}`,
    ordRes.error && `orders: ${ordRes.error.message}`,
    shpRes.error && `shipments: ${shpRes.error.message}`,
    retRes.error && `returns: ${retRes.error.message}`,
    adsRes.error && `ad_spends: ${adsRes.error.message}`,
    hostRes.error && `hosts_affiliates: ${hostRes.error.message}`,
    cfRes.error && `cashflow: ${cfRes.error.message}`,
    lrRes.error && `v_monthly_income_statement: ${lrRes.error.message}`,
    invRes.error && `v_inventory_valuation: ${invRes.error.message}`,
  ].filter(Boolean);

  if (queryErrors.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        error: `Gagal mengekspor data lengkap dari database (${queryErrors.join('; ')}). Sync dibatalkan agar backup tidak tertimpa data kosong.`,
      },
      { status: 500 }
    );
  }

  const variants = variantsRes.data;
  const orders = ordRes.data;
  const shipments = shpRes.data;
  const returns = retRes.data;
  const ads = adsRes.data;
  const hosts = hostRes.data;
  const cashflow = cfRes.data;
  const labaRugi = lrRes.data ?? [];
  const inv = invRes.data ?? {
    total_inventory_value: 0,
    total_stock_pcs: 0,
    total_skus: 0,
  };

  const nowWib = new Date(Date.now() + 7 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  const pendingReturns = returns.filter(
    (r) => String(r.status || '') === 'pending'
  ).length;

  return NextResponse.json({
    ok: true,
    synced_at: `${nowWib} WIB`,
    sheets: {
      Ringkasan: [
        ['SAPAPA OPS HUB — DATABASE BACKUP & SYNC', '', ''],
        ['Sinkronisasi Terakhir', `${nowWib} WIB`, ''],
        ['Sumber Data', 'https://sapapaopshub.vercel.app', ''],
        ['', '', ''],
        ['Metrik', 'Nilai', 'Keterangan'],
        ['Total SKU Aktif', Number(inv.total_skus || 0), 'Otomatis dari Supabase'],
        ['Total Stok Gudang (pcs)', Number(inv.total_stock_pcs || 0), 'Otomatis dari Supabase'],
        ['Nilai Persediaan Stok (Rp)', Number(inv.total_inventory_value || 0), 'Stok x (HPP + Packing)'],
        ['Total Orders Tercatat', orders.length, 'Semua channel'],
        ['Total Resi Terkirim', shipments.length, 'Semua ekspedisi'],
        ['Total Retur Pending', pendingReturns, 'Menunggu validasi'],
      ],
      'Produk & Stok': [
        [
          'SKU',
          'Nama Produk',
          'Kategori',
          'Warna',
          'Ukuran',
          'HPP',
          'Biaya Packing',
          'Harga Shopee',
          'Harga TikTok',
          'Harga Lazada',
          'Harga Fix',
          'Harga Reseller',
          'Stok',
          'Min Alert',
          'Nilai Stok (HPP)',
        ],
        ...variants.map((v: Record<string, unknown>) => {
          const prod = v.products as { name?: string; category?: string } | null;
          const hpp = Number(v.hpp || 0);
          const pack = Number(v.packing_cost || 0);
          const qty = Number(v.stock_qty || 0);
          return [
            v.sku,
            prod?.name ?? '-',
            prod?.category ?? '-',
            v.color,
            v.size,
            hpp,
            pack,
            Number(v.harga_jual_shopee || 0),
            Number(v.harga_jual_tiktok || 0),
            Number(v.harga_jual_lazada || 0),
            Number(v.harga_fix || 0),
            Number(v.harga_reseller || 0),
            qty,
            Number(v.min_stock_alert || 0),
            qty * (hpp + pack),
          ];
        }),
      ],
      Orders: [
        [
          'Tanggal',
          'No. Order',
          'Channel',
          'Customer',
          'Status',
          'Omzet Kotor',
          'Biaya Admin',
          'Dana Bersih',
          'Total HPP',
          'Est. Profit',
          'Catatan',
        ],
        ...orders.map((o: Record<string, unknown>) => [
          o.order_date,
          o.order_no,
          o.channel,
          o.customer_name ?? '-',
          o.status,
          Number(o.gross_amount || 0),
          Number(o.admin_fee || 0),
          Number(o.net_amount || 0),
          Number(o.total_hpp || 0),
          Number(o.estimated_profit || 0),
          o.notes ?? '',
        ]),
      ],
      'Resi Terkirim': [
        [
          'Waktu Scan',
          'No. Resi',
          'ID Pesanan',
          'Channel',
          'Ekspedisi',
          'Nama Barang',
          'Catatan Pesanan',
          'Pin Bermasalah',
          'Kategori Masalah',
          'Status Kirim',
          'Status Kurir Terakhir',
          'Lokasi Terakhir',
          'Admin Packing',
        ],
        ...shipments.map((s: Record<string, unknown>) => [
          s.shipped_at,
          s.tracking_no,
          s.order_no ?? '-',
          s.channel,
          s.courier,
          s.item_summary ?? '',
          s.order_note ?? '',
          s.is_pinned ? 'DI-PIN' : '',
          s.issue_tag ?? '',
          s.delivery_status,
          s.courier_last_status ?? '',
          s.courier_last_location ?? '',
          s.scanned_by ?? '',
        ]),
      ],
      Retur: [
        [
          'Tanggal',
          'No. Retur',
          'No. Order',
          'Channel',
          'Resi Retur',
          'Resi Awal',
          'Ekspedisi',
          'SKU',
          'Qty',
          'Kedatangan',
          'Tgl Datang',
          'Status Validasi',
          'Refund',
          'Alasan',
        ],
        ...returns.map((r: Record<string, unknown>) => [
          r.created_at,
          r.return_no,
          r.order_no,
          r.channel,
          r.return_tracking_no ?? '',
          r.original_tracking_no ?? '',
          r.courier ?? '',
          r.sku,
          Number(r.qty || 0),
          r.arrival_status,
          r.arrived_at ?? '',
          r.status,
          Number(r.refund_amount || 0),
          r.reason ?? '',
        ]),
      ],
      'Biaya Ads': [
        ['Tanggal', 'Platform', 'Campaign', 'Nominal Spend', 'Catatan'],
        ...ads.map((a: Record<string, unknown>) => [
          a.ad_date,
          a.platform,
          a.campaign_name ?? '',
          Number(a.spend_amount || 0),
          a.notes ?? '',
        ]),
      ],
      'Host & Affiliate': [
        [
          'Tanggal',
          'Nama',
          'Handle',
          'Peran',
          'Jam Live',
          'Fee Pokok',
          'Omzet Terjual',
          'Komisi (%)',
          'Total Komisi',
          'Status',
        ],
        ...hosts.map((h: Record<string, unknown>) => [
          h.session_date,
          h.name,
          h.handle ?? '',
          h.role,
          Number(h.session_hours || 0),
          Number(h.base_fee || 0),
          Number(h.sales_generated || 0),
          Number(h.commission_rate || 0),
          Number(h.commission_amount || 0),
          h.status,
        ]),
      ],
      Kas: [
        ['Tanggal', 'Tipe', 'Kategori', 'Channel', 'Nominal', 'Keterangan'],
        ...cashflow.map((c: Record<string, unknown>) => [
          c.flow_date,
          c.flow_type,
          c.category,
          c.channel,
          Number(c.amount || 0),
          c.description ?? '',
        ]),
      ],
      'Laba Rugi & Neraca': [
        [
          'Bulan',
          'Omzet Shopee',
          'Omzet TikTok',
          'Omzet Lazada',
          'Omzet Reseller',
          'Pendapatan Kotor',
          'Potongan Retur',
          'Biaya Marketplace',
          'Pendapatan Bersih',
          'Total HPP',
          'Laba Kotor',
          'Biaya Ads',
          'Komisi Host',
          'Biaya Operasional',
          'Laba Bersih',
          'Margin (%)',
        ],
        ...labaRugi.map((m: Record<string, unknown>) => [
          m.report_month,
          Number(m.omzet_shopee || 0),
          Number(m.omzet_tiktok || 0),
          Number(m.omzet_lazada || 0),
          Number(m.omzet_reseller || 0),
          Number(m.pendapatan_kotor || 0),
          Number(m.potongan_retur || 0),
          Number(m.biaya_marketplace || 0),
          Number(m.pendapatan_bersih || 0),
          Number(m.total_hpp || 0),
          Number(m.laba_kotor || 0),
          Number(m.biaya_ads || 0),
          Number(m.komisi_host || 0),
          Number(m.biaya_operasional || 0),
          Number(m.laba_bersih || 0),
          Number(m.margin_bersih_pct || 0),
        ]),
      ],
    },
  });
}
