import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { PermissionKey } from '@/lib/permissions';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { formatRupiah } from '@/lib/format';
import { UserRole } from '@/lib/types';

const STATUS_ID_LABEL: Record<string, string> = {
  delivered: 'Selesai',
  shipped: 'Dikirim',
  returned: 'Diretur (Pengembalian)',
  cancelled: 'Dibatalkan',
};

const SOP_KB: Array<{
  keywords: string[];
  ownerOnly?: boolean;
  title: string;
  answer: string;
}> = [
  {
    keywords: ['resi', 'scan', 'barcode', 'bulk', 'paste', 'ekspedisi', 'kurir'],
    title: 'Cara Scan Resi & Catatan Pesanan',
    answer:
      'Buka menu **Pesanan & Resi** (`/resi`):\n' +
      '1. **Scan Cepat (USB Scanner):** Pilih channel & kurir (atau biarkan *Auto-Deteksi*), arahkan kursor ke kolom scan, lalu scan barcode resi — otomatis tersimpan & bunyi *beep*. Opsional bisa isi ID Pesanan, Nama Barang, dan Catatan Pesanan.\n' +
      '2. **Bulk Paste (s/d 1.000 resi):** Klik tab *Bulk Paste*, tempel daftar resi 1 baris per resi, atau paste langsung dari Excel dengan format `NO_RESI | ID_PESANAN | NAMA_BARANG | CATATAN`.\n' +
      '3. **Edit Catatan / Status Pesanan:** Klik tombol **Catatan** pada baris resi untuk mengubah ID Pesanan, Nama Barang, Catatan Pembeli, atau Status (*Selesai / Dikirim / Diretur / Dibatalkan*).',
  },
  {
    keywords: ['retur', 'pengembalian', 'batal', 'dibatalkan', 'cancel', 'rusak', 'restock'],
    title: 'Cara Tangani Retur & Pesanan Dibatalkan',
    answer:
      'Untuk paket **Retur / Pengembalian** atau **Dibatalkan**:\n' +
      '1. Buka menu **Pesanan & Resi** (`/resi`) → tab **Cek Kedatangan Resi Retur**.\n' +
      '2. Saat paket fisik datang di gudang, cukup scan nomor resinya — sistem otomatis menandai status **Sudah Datang**.\n' +
      '3. Setelah dicek fisik (unboxing), klik **Valid (Restock)** jika barang bagus (stok gudang otomatis bertambah) atau **Valid (Rusak)** jika tidak layak jual.\n' +
      '4. Untuk menandai resi/order sebagai *Dibatalkan* atau *Diretur*, klik tombol **Catatan** di tabel resi lalu pilih statusnya.',
  },
  {
    keywords: ['upload', 'excel', 'csv', 'foto', 'nota', 'import', 'shopee', 'tiktok', 'lazada'],
    title: 'Cara Upload Data Excel / CSV & Foto Nota',
    answer:
      'Buka menu **Upload Data** (`/upload`):\n' +
      '1. Pilih dulu **Keterangan / Jenis Data**: *Barang Keluar Marketplace*, *Barang Keluar Reseller*, atau *Barang Masuk (Konveksi)*.\n' +
      '2. **Mode Excel / CSV:** Drag & drop file export dari Shopee (termasuk *Performa Produk*), TikTok Shop, atau Lazada → cek preview → klik **Impor ke Database**. Stok & catatan resi otomatis terupdate (pesanan *Dibatalkan* tidak memotong stok).\n' +
      '3. **Mode Foto (Olahan Agent):** Pilih tab *Foto*, upload foto nota/surat jalan/rekap tulis tangan + keterangan singkat agar langsung bisa diolah Agent.',
  },
  {
    keywords: ['absen', 'absensi', 'selfie', 'hadir', 'checkin', 'checkout', 'shift'],
    title: 'Cara Absensi Selfie Harian',
    answer:
      'Buka menu **Absensi Selfie** (`/absensi`):\n' +
      '1. Pilih status kehadiran (*Hadir / Terlambat / Izin / Sakit*) dan isi catatan shift jika perlu.\n' +
      '2. Klik **Ambil / Upload Selfie** (bisa langsung buka kamera HP/laptop).\n' +
      '3. Klik **Simpan Absen Masuk**. Saat pulang, tinggal klik tombol **Check-Out** pada riwayat absensi hari ini.',
  },
  {
    keywords: ['stok', 'gudang', 'barang masuk', 'restock', 'menipis', 'habis', 'tambah stok'],
    title: 'Cara Cek & Tambah Stok Gudang',
    answer:
      'Buka menu **Stok & Harga** (`/stok`):\n' +
      '1. Gunakan kotak pencarian untuk cari berdasarkan nama produk, SKU, warna, atau ukuran.\n' +
      '2. Untuk menambah stok barang masuk dari konveksi, klik tombol **+ Barang Masuk (Restock)**, pilih varian SKU, isi jumlah pcs, lalu simpan.\n' +
      '3. Anda juga bisa langsung ketik di chatbox ini, misalnya: *"cek stok barton"* atau *"cek stok menipis"*.',
  },
  {
    keywords: ['host', 'live', 'streaming', 'konten', 'reseller', 'kas'],
    title: 'Cara Catat Host Live, Order Reseller & Kas',
    answer:
      'Buka menu **Reseller, Host & Kas** (`/operasional`):\n' +
      '1. **Tab Order Reseller:** Input pesanan reseller (pilih SKU & qty → stok otomatis terpotong).\n' +
      '2. **Tab Host Live:** Catat nama host, **Total Jam Streaming**, dan **Jumlah Konten Diupload** hari itu.\n' +
      '3. **Tab Kas:** Catat kas masuk/keluar operasional harian.',
  },
  {
    keywords: ['kalkulator', 'margin', 'hpp', 'biaya', 'ads', 'iklan', 'packing', 'operasional', 'admin', 'edit massal'],
    ownerOnly: true,
    title: 'Master Produk, Edit Massal & Kalkulator Margin',
    answer:
      'Buka menu **Produk & Kalkulator** (`/produk`):\n' +
      '1. **Edit Massal:** Centang SKU (atau klik *Edit Massal Mode Tabel* / *Export-Import Excel*) untuk ubah HPP, Packing, Harga Shopee/TikTok/Lazada/Reseller sekaligus (+/- Rp atau +/- %).\n' +
      '2. **Data Penjualan per Produk:** Klik tab *Data Penjualan Berdasarkan Produk* untuk melihat produk terlaris, margin, retur, serta rasio warna & ukuran terlaris.\n' +
      '3. Atur tarif Admin & Biaya Ads di `/biaya`, dan pantau Laba Rugi + Neraca otomatis di `/keuangan`.',
  },
  {
    keywords: ['konveksi', 'po', 'hutang', 'nota pdf', 'supplier', 'opname', 'dead stock', 'stok mati'],
    title: 'Pembelian Konveksi, Smart Restock & Stock Opname',
    answer:
      '1. **Pembelian Konveksi (`/konveksi`):** Upload nota PDF konveksi → otomatis terbaca item & totalnya, pantau DP/cicilan hutang jatuh tempo, dan sinkronkan ke stok gudang.\n' +
      '2. **Smart Restock & Dead Stock (`/stok` → tab Smart Restock):** Cek sisa hari stok (*Days of Stock*), daftar *Dead Stock* (stok mati), lalu 1-klik buat Draft PO Konveksi.\n' +
      '3. **Stock Opname (`/stok` → tab Stock Opname):** Input hitung fisik atau import Excel → otomatis hitung selisih & terapkan ke stok gudang.',
  },
  {
    keywords: ['rekonsiliasi', 'settlement', 'cair', 'minus', 'selisih berat', 'penghasilan', 'mingguan'],
    title: 'Rekonsiliasi Mingguan & Status Selesai',
    answer:
      'Buka menu **Rekonsiliasi Mingguan** (`/rekonsiliasi`):\n' +
      '1. Upload file penghasilan mingguan Shopee/TikTok — hanya pesanan yang sudah **uang cair (`settled_paid`)** yang mengubah status resi menjadi **Selesai (Uang Masuk)**.\n' +
      '2. Pesanan **minus / selisih berat** otomatis masuk daftar *Take Action* dan bisa diekspor Excel untuk banding.\n' +
      '3. Biaya Ads mingguan bisa langsung di-push ke menu `/biaya` secara anti-duplikat.',
  },
];

async function tryLiveLookup(
  message: string,
  role: UserRole,
  permissions: PermissionKey[]
): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  const q = message.trim();
  const lower = q.toLowerCase();
  const isOwner = role === 'owner';
  const canSeeFinance = isOwner || permissions.includes('keuangan');
  const canSeeKonveksi = isOwner || permissions.includes('konveksi');
  const canSeeRekonsiliasi = isOwner || permissions.includes('rekonsiliasi');
  const canSeeStok = isOwner || permissions.includes('stok') || permissions.includes('produk');
  const canSeeResi = isOwner || permissions.includes('resi');

  // 1. Cek stok menipis
  if (
    (lower.includes('menipis') || lower.includes('low stock') || lower.includes('hampir habis')) &&
    lower.includes('stok')
  ) {
    if (!canSeeStok) {
      return 'Data stok gudang dibatasi khusus role yang memiliki izin **Stok / Produk**.';
    }
    const { data } = await supabase
      .from('v_low_stock_alerts')
      .select('sku, product_name, color, size, stock_qty, min_stock_alert')
      .order('stock_qty', { ascending: true })
      .limit(10);

    if (!data || data.length === 0) {
      return 'Aman! Saat ini belum ada SKU yang stoknya di bawah batas minimum alert.';
    }
    const lines = data.map(
      (r: Record<string, unknown>) =>
        `- **${r.sku}** (${r.product_name} ${r.color}/${r.size}): sisa **${r.stock_qty} pcs** (min ${r.min_stock_alert})`
    );
    return `Daftar stok menipis (maks. 10 teratas):\n${lines.join('\n')}`;
  }

  // 2. Cek resi / pesanan berdasarkan kode resi atau ID pesanan
  const resiMatch = q.match(
    /(?:cek|cari|lacak|status|info)\s+(?:resi|pesanan|order)\s+([A-Za-z0-9\-_]{5,})/i
  );
  if (resiMatch) {
    if (!canSeeResi) {
      return 'Data pelacakan resi & pesanan dibatasi khusus role yang memiliki izin **Resi**.';
    }
    const code = resiMatch[1].trim().toUpperCase().replace(/[,()\\]/g, '');
    const { data: shpRows } = await supabase
      .from('shipments')
      .select('*')
      .or(`tracking_no.ilike.%${code}%,order_no.ilike.%${code}%`)
      .limit(5);

    if (shpRows && shpRows.length > 0) {
      const lines = shpRows.map((s: Record<string, unknown>) => {
        const st =
          STATUS_ID_LABEL[String(s.delivery_status || 'shipped')] ||
          String(s.delivery_status || '-');
        return (
          `- **Resi:** \`${s.tracking_no}\` (${String(s.courier || '-')}, ${String(s.channel || '-').toUpperCase()})\n` +
          `  • **ID Pesanan:** ${s.order_no || '-'}\n` +
          `  • **Status:** ${st}\n` +
          `  • **Nama Barang:** ${s.item_summary || 'Belum diisi'}\n` +
          `  • **Catatan:** ${s.order_note || '-'}`
        );
      });
      return `Hasil pencarian resi/pesanan \`${code}\`:\n${lines.join('\n')}`;
    }
    return `Belum ditemukan data resi atau ID pesanan yang cocok dengan \`${code}\`. Pastikan resi sudah di-scan atau di-upload di menu **Pesanan & Resi**.`;
  }

  // 3. Cek stok / harga produk tertentu
  const stockMatch = q.match(
    /(?:cek|cari|info|berapa)?\s*(?:stok|harga|sku)\s+([A-Za-z0-9\s\-/]{2,40})/i
  );
  if (
    stockMatch &&
    !['menipis', 'gudang', 'masuk', 'cara', 'tambah'].some((w) =>
      stockMatch[1].toLowerCase().includes(w)
    )
  ) {
    if (!canSeeStok) {
      return 'Data stok & katalog produk dibatasi khusus role yang memiliki izin **Stok / Produk**.';
    }
    const term = stockMatch[1].trim();
    const { data: vars } = await supabase
      .from('product_variants')
      .select(
        'sku, color, size, stock_qty, hpp, harga_jual_shopee, harga_jual_tiktok, harga_reseller, products(name)'
      )
      .ilike('sku', `%${term}%`)
      .order('sku', { ascending: true })
      .limit(8);

    if (vars && vars.length > 0) {
      const lines = vars.map((v: Record<string, unknown>) => {
        const hppPart = canSeeFinance ? ` | HPP: ${formatRupiah(Number(v.hpp || 0))}` : '';
        return (
          `- **${v.sku}** — Stok: **${v.stock_qty} pcs** | ` +
          `Shopee/TikTok: ${formatRupiah(Number(v.harga_jual_shopee || v.harga_jual_tiktok || 0))} | ` +
          `Reseller: ${formatRupiah(Number(v.harga_reseller || 0))}${hppPart}`
        );
      });
      return `Data produk untuk **"${term}"** (menampilkan ${vars.length} hasil):\n${lines.join('\n')}`;
    }
    return `Tidak ditemukan SKU yang cocok dengan **"${term}"**. Coba ketik kata kunci yang lebih singkat (misal: *"cek stok barton"* atau *"cek stok pixel"*).`;
  }

  // 4. Cek Hutang Konveksi & Jatuh Tempo (hanya role yang punya izin konveksi / keuangan)
  if (lower.includes('konveksi') && (lower.includes('hutang') || lower.includes('tagihan') || lower.includes('jatuh tempo') || lower.includes('cek'))) {
    if (!canSeeKonveksi && !canSeeFinance) {
      return 'Data hutang & tagihan konveksi dibatasi khusus role yang memiliki izin **Konveksi / Keuangan**.';
    }
    const { data: poRows } = await supabase
      .from('konveksi_purchases')
      .select('po_number, supplier_name, due_date, remaining_amount, payment_status')
      .in('payment_status', ['unpaid', 'partial'])
      .order('due_date', { ascending: true })
      .limit(8);
    if (!poRows || poRows.length === 0) {
      return 'Aman! Tidak ada hutang/tagihan konveksi yang belum lunas saat ini.';
    }
    const totalDebt = poRows.reduce((s, r) => s + Number(r.remaining_amount || 0), 0);
    const lines = poRows.map(
      (r) =>
        `- **${r.po_number}** (${r.supplier_name}): sisa **${formatRupiah(Number(r.remaining_amount || 0))}** | JT: ${r.due_date || '-'}`
    );
    return `**Tagihan Konveksi Belum Lunas (${poRows.length} nota, total ${formatRupiah(totalDebt)}):**\n${lines.join('\n')}`;
  }

  // 5. Cek Selisih Klaim Retur (MP klaim selesai tapi belum scan fisik kantor)
  if (
    (lower.includes('selisih') || lower.includes('klaim') || lower.includes('belum datang')) &&
    (lower.includes('retur') || lower.includes('failed') || lower.includes('pengembalian'))
  ) {
    if (!canSeeResi) {
      return 'Data selisih klaim retur dibatasi khusus role yang memiliki izin **Resi & Retur**.';
    }
    const { data: rRows } = await supabase
      .from('returns')
      .select('return_tracking_no, order_no, channel, marketplace_status, refund_amount')
      .eq('arrival_status', 'belum_datang')
      .order('created_at', { ascending: false })
      .limit(200);
    const discrepancies = (rRows ?? []).filter((r) => {
      const st = String(r.marketplace_status || '').toLowerCase();
      return (
        st.includes('selesai dikirim ke penjual') ||
        st.includes('pengiriman pengembalian barang selesai') ||
        st === 'completed' ||
        st.includes('hilang') ||
        st.includes('rusak')
      );
    });
    if (discrepancies.length === 0) {
      return 'Aman! Tidak ada paket retur yang diklaim selesai oleh marketplace tapi belum discan fisik di kantor.';
    }
    const lines = discrepancies
      .slice(0, 8)
      .map(
        (r) =>
          `- \`${r.return_tracking_no || r.order_no}\` (${String(r.channel).toUpperCase()}) — MP: *${r.marketplace_status}* (${formatRupiah(Number(r.refund_amount || 0))})`
      );
    return `**Radar Selisih Klaim Retur (${discrepancies.length} paket — MP klaim selesai tapi belum scan kantor):**\n${lines.join('\n')}\n\nBuka **/resi → Tab Retur → klik kartu Selisih Klaim** untuk export Excel bahan banding.`;
  }

  // 6. Cek Pesanan Minus Rekonsiliasi (hanya role dengan izin rekonsiliasi / keuangan)
  if (lower.includes('minus') || (lower.includes('selisih') && lower.includes('berat'))) {
    if (!canSeeRekonsiliasi && !canSeeFinance) {
      return 'Data pesanan minus & rekonsiliasi penghasilan dibatasi khusus role dengan izin **Rekonsiliasi / Keuangan**.';
    }
    const { data: negRows } = await supabase
      .from('settlement_items')
      .select('order_no, store_name, settlement_amount, reason_detail')
      .eq('needs_action', true)
      .in('action_status', ['open', 'investigating'])
      .order('settlement_amount', { ascending: true })
      .limit(8);
    if (!negRows || negRows.length === 0) {
      return 'Aman! Tidak ada pesanan minus terbuka dari Rekonsiliasi Mingguan.';
    }
    const lines = negRows.map(
      (r) =>
        `- **${r.order_no}** (${r.store_name}): **${formatRupiah(Number(r.settlement_amount || 0))}** — ${r.reason_detail || 'Potongan berlebih'}`
    );
    return `**Pesanan Minus Belum Ditindak (${negRows.length} teratas):**\n${lines.join('\n')}\n\nBuka **/rekonsiliasi** untuk menindaklanjuti & export klaim.`;
  }

  // 7. Cek Produk Terlaris (7 hari terakhir — paginasi penuh)
  if (lower.includes('terlaris') || lower.includes('paling laku') || lower.includes('best seller')) {
    const d7 = new Date(Date.now() + 7 * 3600_000 - 6 * 86400_000).toISOString().slice(0, 10);
    const { data: ordRows } = await fetchAllRows<{
      order_items?: Array<{ product_name?: string; qty?: number; subtotal?: number }>;
    }>((from, to) =>
      supabase
        .from('orders')
        .select('id, order_items(product_name, qty, subtotal)')
        .neq('status', 'cancelled')
        .gte('order_date', d7)
        .order('id', { ascending: true })
        .range(from, to)
    );
    const agg = new Map<string, { qty: number; omzet: number }>();
    for (const o of ordRows) {
      for (const it of o.order_items ?? []) {
        const name = String(it.product_name || 'Produk');
        const cur = agg.get(name) ?? { qty: 0, omzet: 0 };
        cur.qty += Number(it.qty || 0);
        cur.omzet += Number(it.subtotal || 0);
        agg.set(name, cur);
      }
    }
    const top5 = Array.from(agg.entries())
      .sort((a, b) => b[1].qty - a[1].qty)
      .slice(0, 5);
    if (top5.length === 0) {
      return 'Belum ada data penjualan produk dalam 7 hari terakhir.';
    }
    const lines = top5.map(
      ([name, v], i) =>
        `${i + 1}. **${name}** — **${v.qty} pcs**${canSeeFinance ? ` (${formatRupiah(v.omzet)})` : ''}`
    );
    return `**Top 5 Produk Terlaris (7 Hari Terakhir):**\n${lines.join('\n')}\n\nLihat rincian lengkap & rasio warna/ukuran di **/produk → Data Penjualan Berdasarkan Produk**.`;
  }

  // 8. Ringkasan operasional hari ini
  if (
    lower.includes('ringkasan') ||
    lower.includes('hari ini') ||
    lower.includes('omzet') ||
    lower.includes('laporan')
  ) {
    const { data: resiSum } = await supabase
      .from('v_resi_summary')
      .select('*')
      .maybeSingle();

    const baseText =
      `**Ringkasan Operasional Hari Ini:**\n` +
      `- Resi terkirim hari ini: **${resiSum?.total_resi_hari_ini ?? 0} resi**\n` +
      `- Retur belum datang: **${resiSum?.retur_belum_datang ?? 0} paket**\n` +
      `- Retur sudah datang (pending validasi): **${resiSum?.retur_sudah_datang_pending ?? 0} paket**`;

    if (!canSeeFinance) {
      return `${baseText}\n\n*(Data omzet & profit hanya ditampilkan untuk role dengan izin Keuangan / Owner.)*`;
    }

    const { data: inv } = await supabase
      .from('v_inventory_valuation')
      .select('*')
      .maybeSingle();

    return (
      `${baseText}\n` +
      `- Total SKU aktif: **${inv?.total_skus ?? 0} SKU** (${Number(inv?.total_stock_pcs ?? 0).toLocaleString('id-ID')} pcs)`
    );
  }

  return null;
}

async function tryGeminiReply(
  message: string,
  role: UserRole,
  liveContext: string | null
): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  let apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (supabase) {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', 'GEMINI_API_KEY')
      .maybeSingle();
    if (data?.value && String(data.value).trim()) {
      apiKey = String(data.value).trim();
    }
  }
  if (!apiKey) return null;

  try {
    const roleRule =
      role === 'owner'
        ? 'Pengguna adalah OWNER (boleh melihat seluruh info operasional, HPP, biaya, dan laporan keuangan).'
        : `Pengguna adalah ${role.toUpperCase()} (JANGAN pernah menyebut atau membocorkan angka HPP, profit bersih, atau laporan keuangan).`;

    const prompt =
      `Kamu adalah Asisten Operasional SAPAPA Seller Center (toko fashion multi-toko: SAPAPA, By.Fanna, your.outwear di Shopee, TikTok Shop, Lazada, Reseller). ` +
      `Jawab dalam Bahasa Indonesia yang ramah, ringkas, dan praktis untuk pekerja toko.\n` +
      `CATATAN PENTING MULTI-TOKO: Setiap toko marketplace sering memakai judul/nama produk marketing yang berbeda-beda, namun kode SKU / model inti + warna + ukuran hampir sama. Saat membantu pencocokan produk, selalu utamakan kode SKU / model inti + warna + ukuran dibanding judul panjang toko.\n` +
      `${roleRule}\n` +
      `Menu aplikasi: Beranda (/), Pesanan & Resi (/resi), Upload Data (/upload), Produk & Edit Massal & Penjualan Produk (/produk - Owner), Stok, Smart Restock & Opname (/stok), Pembelian Konveksi (/konveksi), Reseller Multi-SKU, Host & Kas (/operasional), Absensi Selfie & Payroll KPI (/absensi), Rekonsiliasi Mingguan (/rekonsiliasi), Biaya & Ads (/biaya - Owner), Laba Rugi & Neraca (/keuangan - Owner), Kelola Tim, Role & Audit Log (/users).\n` +
      (liveContext ? `Data live dari database:\n${liveContext}\n\n` : '') +
      `Pertanyaan pekerja: ${message}`;

    const models = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'];
    for (const model of models) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
        }
      );
      if (!res.ok) continue;
      const json = await res.json();
      const parts = (json?.candidates?.[0]?.content?.parts ?? []) as Array<{
        text?: string;
        thought?: boolean;
      }>;
      const text =
        parts
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n') ||
        parts.find((p) => typeof p.text === 'string')?.text ||
        '';
      if (text.trim()) return text.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission('dashboard');
  if (auth.errorResponse) return auth.errorResponse;

  let body: { message?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const message = String(body.message || '').trim();
  if (!message) {
    return NextResponse.json(
      { ok: false, error: 'Pertanyaan tidak boleh kosong.' },
      { status: 400 }
    );
  }

  const role = auth.user.role;
  const canSeeFinance = role === 'owner' || auth.permissions.includes('keuangan');
  const lower = message.toLowerCase();

  // 1. Cek query data live dari Supabase (stok, resi, ringkasan — sesuai RBAC role)
  const liveAnswer = await tryLiveLookup(message, role, auth.permissions);

  // 2. Jika ada GEMINI_API_KEY, pakai Gemini untuk jawaban natural + konteks live
  let reply = await tryGeminiReply(message, role, liveAnswer);

  // 3. Jika belum ada reply dari LLM, gunakan liveAnswer atau Knowledge Base SOP lokal
  if (!reply) {
    if (liveAnswer) {
      reply = liveAnswer;
    } else {
      const matched = SOP_KB.filter((item) =>
        item.keywords.some((kw) => lower.includes(kw))
      );
      if (matched.length > 0) {
        const allowed = matched.filter((m) => !m.ownerOnly || canSeeFinance);
        if (allowed.length === 0) {
          reply =
            'Menu pengaturan biaya, HPP, dan laporan keuangan khusus dapat diakses oleh akun **Owner**. Silakan hubungi Owner jika membutuhkan informasi tersebut.';
        } else {
          reply = allowed
            .slice(0, 2)
            .map((m) => `**${m.title}**\n${m.answer}`)
            .join('\n\n');
        }
      } else {
        reply =
          `Halo **${auth.user.full_name}**! Saya Asisten SAPAPA Seller Center. Anda bisa tanya saya hal-hal seperti:\n` +
          `- *"Cara scan resi & isi catatan pesanan"*\n` +
          `- *"Cara tangani retur atau pesanan dibatalkan"*\n` +
          `- *"Cara upload Excel atau foto nota"*\n` +
          `- *"Cara absen selfie"*\n` +
          `- *"Cek stok barton"* (langsung cek stok & harga live!)\n` +
          `- *"Cek resi SPX..."* (langsung cek rincian & catatan pesanan!)`;
      }
    }
  }

  // Log ke chat_logs (best-effort — sesuai kolom schema.sql: message & response)
  const supabase = getSupabaseAdmin();
  if (supabase) {
    await supabase
      .from('chat_logs')
      .insert({
        phone_number: auth.user.username,
        direction: 'in',
        message: `[CHATBOX] ${message}`,
        command: 'assistant_chat',
        response: reply.slice(0, 1000),
      })
      .then(() => {});
  }

  return NextResponse.json({
    ok: true,
    reply,
  });
}
