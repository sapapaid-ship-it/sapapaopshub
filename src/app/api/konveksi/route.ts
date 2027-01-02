import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { getTodayDateWIB } from '@/lib/format';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { TENANT_CONFIG } from '@/lib/tenant-config';

export const maxDuration = 60;

function konveksiDisabledResponse() {
  return NextResponse.json(
    { ok: false, error: 'Modul Pembelian Konveksi tidak aktif pada workspace ini.' },
    { status: 403 }
  );
}

interface KonveksiItemInput {
  variant_id?: string | null;
  sku?: string;
  item_name: string;
  color?: string;
  size?: string;
  qty: number;
  unit_cost: number;
}

export async function GET(req: NextRequest) {
  if (!TENANT_CONFIG.enableKonveksi) return konveksiDisabledResponse();
  const auth = await requireRole(['owner', 'viewer', 'admin_gudang', 'admin_keuangan'], 'konveksi');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner' || auth.user.role === 'viewer';

  const sp = req.nextUrl.searchParams;
  const pdfId = (sp.get('pdf_id') || '').trim();
  const supplier = (sp.get('supplier') || 'all').trim();
  const paymentStatus = (sp.get('payment_status') || 'all').trim();
  const search = (sp.get('search') || '').trim().toLowerCase();

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      kpi: {
        total_purchases: 0,
        total_qty: 0,
        total_amount: 0,
        total_paid: 0,
        total_remaining: 0,
        unpaid_count: 0,
      },
      suppliers: [],
      variants: [],
      purchases: [],
    });
  }

  // Lazy-load PDF lampiran PO hanya saat tombol "PDF" diklik (hindari payload 10-50MB pada list!)
  // Lampiran invoice berisi harga/HPP supplier -> khusus Owner!
  if (pdfId) {
    if (!isOwner) {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: Lampiran invoice/PDF konveksi hanya dapat diakses oleh Owner.' },
        { status: 403 }
      );
    }
    const { data: pdfRow, error: pdfErr } = await supabase
      .from('konveksi_purchases')
      .select('id, po_number, pdf_file_name, pdf_data_url')
      .eq('id', pdfId)
      .maybeSingle();
    if (pdfErr || !pdfRow) {
      return NextResponse.json({ ok: false, error: 'Lampiran PDF tidak ditemukan.' }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      pdf_file_name: pdfRow.pdf_file_name || `${pdfRow.po_number || 'PO'}.pdf`,
      pdf_data_url: pdfRow.pdf_data_url || null,
    });
  }

  try {
    const baseData = await getOrComputeCached(
      `konveksi:list:${isOwner ? 1 : 0}:${supplier}:${paymentStatus}`,
      45_000,
      async () => {
        let q = supabase
          .from('konveksi_purchases')
          .select(
            `
        id,
        po_number,
        purchase_date,
        supplier_name,
        supplier_phone,
        payment_status,
        total_qty,
        subtotal_amount,
        shipping_cost,
        other_cost,
        total_amount,
        paid_amount,
        remaining_amount,
        due_date,
        stock_synced,
        pdf_file_name,
        notes,
        created_by,
        created_at,
        konveksi_purchase_items (
          id, variant_id, sku, item_name, color, size, qty, unit_cost, subtotal
        ),
        konveksi_payments (
          id, payment_date, amount, payment_method, notes, created_by, created_at
        )
      `
          )
          .order('purchase_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(200);

        if (supplier !== 'all') q = q.eq('supplier_name', supplier);
        if (paymentStatus !== 'all') q = q.eq('payment_status', paymentStatus);

        const [purchRes, allSuppRes, varRes] = await Promise.all([
          q,
          supabase.from('konveksi_purchases').select('supplier_name'),
          fetchAllRows<Record<string, unknown>>(
            (from, to) =>
              supabase
                .from('product_variants')
                .select('id, sku, color, size, hpp, stock_qty, products(name)')
                .order('sku', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to),
            { pageSize: 1000, maxRows: 5000, concurrency: 2 }
          ),
        ]);
        return { purchRes, allSuppRes, varRes };
      }
    );

    const { purchRes, allSuppRes, varRes } = baseData;

    if (purchRes.error) {
      return NextResponse.json({
        ok: false,
        needs_migration: true,
        error: `Tabel pembelian konveksi belum dimigrasi (${purchRes.error.message}). Jalankan migration_konveksi.sql di Supabase.`,
      });
    }

    let purchases = (purchRes.data ?? []).map((p) => ({
      ...p,
      has_pdf: Boolean(p.pdf_file_name),
      pdf_data_url: null as string | null,
    }));
    if (search) {
      purchases = purchases.filter((p) => {
        const itemsText = (
          (p.konveksi_purchase_items as Array<{
            sku?: string;
            item_name?: string;
            color?: string;
          }>) || []
        )
          .map((i) => `${i.sku || ''} ${i.item_name || ''} ${i.color || ''}`)
          .join(' ')
          .toLowerCase();
        return (
          String(p.po_number || '').toLowerCase().includes(search) ||
          String(p.supplier_name || '').toLowerCase().includes(search) ||
          String(p.notes || '').toLowerCase().includes(search) ||
          itemsText.includes(search)
        );
      });
    }

    const totalQty = purchases.reduce((s, p) => s + Number(p.total_qty || 0), 0);
    const totalAmount = purchases.reduce(
      (s, p) => s + Number(p.total_amount || 0),
      0
    );
    const totalPaid = purchases.reduce(
      (s, p) => s + Number(p.paid_amount || 0),
      0
    );
    const totalRemaining = purchases.reduce(
      (s, p) => s + Number(p.remaining_amount || 0),
      0
    );
    const unpaidCount = purchases.filter(
      (p) => p.payment_status !== 'paid'
    ).length;

    const suppliers = Array.from(
      new Set(
        (allSuppRes.data ?? [])
          .map((s) => String(s.supplier_name || '').trim())
          .filter(Boolean)
      )
    ).sort();

    const variants = (varRes.data ?? []).map((v: Record<string, unknown>) => {
      const prod = v.products as { name?: string } | null;
      return {
        id: String(v.id),
        sku: String(v.sku || ''),
        color: String(v.color || '-'),
        size: String(v.size || 'All Size'),
        hpp: isOwner ? Number(v.hpp || 0) : 0,
        stock_qty: Number(v.stock_qty || 0),
        product_name: prod?.name || '-',
      };
    });

    const safePurchases = isOwner
      ? purchases
      : purchases.map((p) => ({
          ...p,
          subtotal_amount: 0,
          shipping_cost: 0,
          other_cost: 0,
          total_amount: 0,
          paid_amount: 0,
          remaining_amount: 0,
          konveksi_purchase_items: (
            (p.konveksi_purchase_items as Array<Record<string, unknown>>) || []
          ).map((it) => ({
            ...it,
            unit_cost: 0,
            subtotal: 0,
          })),
          konveksi_payments: [],
        }));

    return NextResponse.json({
      ok: true,
      kpi: {
        total_purchases: purchases.length,
        total_qty: totalQty,
        total_amount: isOwner ? totalAmount : 0,
        total_paid: isOwner ? totalPaid : 0,
        total_remaining: isOwner ? totalRemaining : 0,
        unpaid_count: unpaidCount,
      },
      suppliers,
      variants,
      purchases: safePurchases,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Gagal memuat data pembelian konveksi.',
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!TENANT_CONFIG.enableKonveksi) return konveksiDisabledResponse();
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_keuangan'], 'konveksi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, is_demo: true });
  }

  let body: {
    po_number?: string;
    purchase_date?: string;
    supplier_name?: string;
    supplier_phone?: string;
    shipping_cost?: number;
    other_cost?: number;
    paid_amount?: number;
    payment_method?: string;
    due_date?: string | null;
    sync_stock_now?: boolean;
    update_variant_hpp?: boolean;
    pdf_file_name?: string | null;
    pdf_data_url?: string | null;
    notes?: string;
    items?: KonveksiItemInput[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const supplierName = String(body.supplier_name || '').trim();
  const items = Array.isArray(body.items) ? body.items : [];
  if (!supplierName) {
    return NextResponse.json(
      { ok: false, error: 'Nama Konveksi / Supplier wajib diisi.' },
      { status: 400 }
    );
  }
  if (items.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Minimal 1 barang pembelian wajib diisi.' },
      { status: 400 }
    );
  }

  const cleanItems = items
    .map((it) => {
      const qty = Math.max(1, Math.round(Number(it.qty || 1)));
      const unitCost = Math.max(0, Math.round(Number(it.unit_cost || 0)));
      return {
        variant_id: it.variant_id || null,
        sku: String(it.sku || '').trim() || null,
        item_name: String(it.item_name || '').trim(),
        color: String(it.color || '-').trim() || '-',
        size: String(it.size || 'All Size').trim() || 'All Size',
        qty,
        unit_cost: unitCost,
        subtotal: qty * unitCost,
      };
    })
    .filter((it) => it.item_name.length > 0);

  if (cleanItems.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Nama barang tidak boleh kosong.' },
      { status: 400 }
    );
  }

  const purchaseDate = body.purchase_date || getTodayDateWIB();
  const poNumber =
    String(body.po_number || '').trim() ||
    `KNV-${purchaseDate.replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;

  const totalQty = cleanItems.reduce((s, i) => s + i.qty, 0);
  const subtotalAmount = cleanItems.reduce((s, i) => s + i.subtotal, 0);
  const shippingCost = Math.max(0, Math.round(Number(body.shipping_cost || 0)));
  const otherCost = Math.max(0, Math.round(Number(body.other_cost || 0)));
  const totalAmount = subtotalAmount + shippingCost + otherCost;
  const paidAmount = Math.min(
    totalAmount,
    Math.max(0, Math.round(Number(body.paid_amount || 0)))
  );
  const remainingAmount = Math.max(0, totalAmount - paidAmount);
  const paymentStatus =
    remainingAmount === 0
      ? 'paid'
      : paidAmount > 0
        ? 'partial'
        : 'unpaid';

  const syncStockNow = body.sync_stock_now !== false;
  const updateHpp = Boolean(body.update_variant_hpp);

  try {
    const { data: purchase, error: pErr } = await supabase
      .from('konveksi_purchases')
      .insert({
        po_number: poNumber,
        purchase_date: purchaseDate,
        supplier_name: supplierName,
        supplier_phone: String(body.supplier_phone || '').trim() || null,
        payment_status: paymentStatus,
        total_qty: totalQty,
        subtotal_amount: subtotalAmount,
        shipping_cost: shippingCost,
        other_cost: otherCost,
        total_amount: totalAmount,
        paid_amount: paidAmount,
        remaining_amount: remainingAmount,
        due_date: body.due_date || null,
        stock_synced: false,
        pdf_file_name: body.pdf_file_name || null,
        pdf_data_url: body.pdf_data_url || null,
        notes: String(body.notes || '').trim() || null,
        created_by: auth.user.full_name,
      })
      .select('id')
      .single();

    if (pErr || !purchase) {
      throw new Error(pErr?.message || 'Gagal menyimpan nota pembelian konveksi.');
    }

    const purchaseId = String(purchase.id);

    // 1. Simpan detail item
    const itemRows = cleanItems.map((it) => ({
      purchase_id: purchaseId,
      ...it,
    }));
    const { error: iErr } = await supabase
      .from('konveksi_purchase_items')
      .insert(itemRows);
    if (iErr) throw new Error(`Gagal menyimpan detail barang: ${iErr.message}`);

    // 2. Catat pembayaran awal / DP jika ada
    if (paidAmount > 0) {
      await supabase.from('konveksi_payments').insert({
        purchase_id: purchaseId,
        payment_date: purchaseDate,
        amount: paidAmount,
        payment_method: body.payment_method || 'Transfer Bank',
        notes:
          paymentStatus === 'paid'
            ? `Pelunasan awal nota ${poNumber}`
            : `DP / Pembayaran awal nota ${poNumber}`,
        created_by: auth.user.full_name,
      });
    }

    // 3. Sinkron stok masuk (inventory_movements) jika diminta — baru tandai stock_synced = true setelah insert SUKSES!
    let stockAddedCount = 0;
    let addedVariantIds: string[] = [];
    if (syncStockNow) {
      const movements = cleanItems
        .filter((it) => Boolean(it.variant_id))
        .map((it) => ({
          variant_id: it.variant_id as string,
          movement_type: 'in',
          qty_change: it.qty,
          reference_type: 'konveksi',
          reference_id: poNumber,
          notes: `Pembelian Konveksi ${supplierName} (${poNumber}) — ${it.item_name}`,
          created_by: auth.user.full_name,
        }));

      if (movements.length > 0) {
        const { error: mErr } = await supabase
          .from('inventory_movements')
          .insert(movements);
        if (mErr) {
          throw new Error(
            `Nota ${poNumber} tersimpan namun gagal tambah stok gudang: ${mErr.message}`
          );
        }
        stockAddedCount = movements.length;
        addedVariantIds = movements.map((m) => m.variant_id);
      }
      await supabase
        .from('konveksi_purchases')
        .update({ stock_synced: true, updated_at: new Date().toISOString() })
        .eq('id', purchaseId);
    }

    // 4. Opsional update HPP varian di master produk (KHUSUS OWNER)
    if (updateHpp && auth.user.role === 'owner') {
      const hppUpdates = cleanItems.filter(
        (it) => Boolean(it.variant_id) && it.unit_cost > 0
      );
      await Promise.all(
        hppUpdates.map((it) =>
          supabase
            .from('product_variants')
            .update({
              hpp: it.unit_cost,
              updated_at: new Date().toISOString(),
            })
            .eq('id', it.variant_id as string)
        )
      );
    }

    const autoSyncKonv =
      addedVariantIds.length > 0
        ? await triggerAutoStockSyncSafe(supabase, {
            variantIds: addedVariantIds,
            triggerSource: 'konveksi_receive',
          })
        : null;

    invalidateServerCache('konveksi:');
    invalidateServerCache('stock:');
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');
    invalidateServerCache('keuangan:');
    invalidateServerCache('produk:');
    await logActivity(auth.user, {
      module: 'konveksi',
      action: 'create_purchase',
      target_id: poNumber,
      summary: `Catat Nota Konveksi ${poNumber} (${supplierName}) — ${totalQty} pcs, total Rp ${totalAmount.toLocaleString('id-ID')}`,
      metadata: {
        po_number: poNumber,
        supplier_name: supplierName,
        total_amount: totalAmount,
        paid_amount: paidAmount,
        auto_synced_skus: autoSyncKonv?.total_processed ?? 0,
      },
    });

    return NextResponse.json({
      ok: true,
      id: purchaseId,
      po_number: poNumber,
      stock_added_items: stockAddedCount,
      auto_synced_skus: autoSyncKonv?.total_processed ?? 0,
      message: `Nota Konveksi ${poNumber} (${supplierName}, ${totalQty} pcs, Rp${totalAmount.toLocaleString('id-ID')}) berhasil disimpan!${stockAddedCount > 0 ? ` Stok gudang otomatis bertambah untuk ${stockAddedCount} varian.` : ''}${autoSyncKonv && autoSyncKonv.total_processed > 0 ? ` Auto-sync ${autoSyncKonv.total_processed} SKU ke marketplace.` : ''}`,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Gagal menyimpan pembelian konveksi.',
      },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  if (!TENANT_CONFIG.enableKonveksi) return konveksiDisabledResponse();
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_keuangan'], 'konveksi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: true, is_demo: true });

  let body: {
    action?: 'add_payment' | 'sync_stock';
    purchase_id?: string;
    amount?: number;
    payment_date?: string;
    payment_method?: string;
    notes?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  if (!body.purchase_id) {
    return NextResponse.json(
      { ok: false, error: 'purchase_id wajib diisi.' },
      { status: 400 }
    );
  }

  if (body.action === 'sync_stock') {
    const { data: purchase } = await supabase
      .from('konveksi_purchases')
      .select(
        'id, po_number, supplier_name, stock_synced, konveksi_purchase_items(variant_id, item_name, qty)'
      )
      .eq('id', body.purchase_id)
      .single();

    if (!purchase) {
      return NextResponse.json(
        { ok: false, error: 'Nota konveksi tidak ditemukan.' },
        { status: 404 }
      );
    }
    if (purchase.stock_synced) {
      return NextResponse.json(
        { ok: false, error: 'Stok nota ini sudah pernah dimasukkan ke gudang.' },
        { status: 400 }
      );
    }

    const items = (purchase.konveksi_purchase_items || []) as Array<{
      variant_id: string | null;
      item_name: string;
      qty: number;
    }>;
    const movements = items
      .filter((i) => Boolean(i.variant_id))
      .map((i) => ({
        variant_id: i.variant_id as string,
        movement_type: 'in',
        qty_change: i.qty,
        reference_type: 'konveksi',
        reference_id: purchase.po_number,
        notes: `Terima Barang Konveksi ${purchase.supplier_name} (${purchase.po_number}) — ${i.item_name}`,
        created_by: auth.user.full_name,
      }));

    if (movements.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Belum ada item pada nota ini yang cocok dengan varian di Master Produk. Daftarkan SKU terlebih dahulu sebelum sync stok.',
        },
        { status: 400 }
      );
    }

    // Atomic claim stock_synced = false -> true SEBELUM insert mutasi agar klik ganda tidak pernah menggandakan stok!
    const { data: claimed, error: claimErr } = await supabase
      .from('konveksi_purchases')
      .update({ stock_synced: true, updated_at: new Date().toISOString() })
      .eq('id', body.purchase_id)
      .eq('stock_synced', false)
      .select('id');

    if (claimErr || !claimed || claimed.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Stok nota ini sudah sedang/pernah dimasukkan ke gudang.' },
        { status: 409 }
      );
    }

    const { error: mvErr } = await supabase
      .from('inventory_movements')
      .insert(movements);
    if (mvErr) {
      // Rollback stock_synced jika gagal insert mutasi stok
      await supabase
        .from('konveksi_purchases')
        .update({ stock_synced: false, updated_at: new Date().toISOString() })
        .eq('id', body.purchase_id);
      return NextResponse.json(
        { ok: false, error: `Gagal memperbarui stok gudang: ${mvErr.message}` },
        { status: 500 }
      );
    }

    const autoSyncPatch =
      movements.length > 0
        ? await triggerAutoStockSyncSafe(supabase, {
            variantIds: movements.map((m) => m.variant_id),
            triggerSource: 'konveksi_receive',
          })
        : null;

    invalidateServerCache('konveksi:');
    invalidateServerCache('stock:');
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');
    invalidateServerCache('keuangan:');

    return NextResponse.json({
      ok: true,
      auto_synced_skus: autoSyncPatch?.total_processed ?? 0,
      message: `Stok masuk dari nota ${purchase.po_number} berhasil ditambahkan (${movements.length} varian cocok katalog).${autoSyncPatch && autoSyncPatch.total_processed > 0 ? ` Auto-sync ${autoSyncPatch.total_processed} SKU ke marketplace.` : ''}`,
    });
  }

  // Default: add_payment (cicilan / pelunasan)
  const payAmount = Math.round(Number(body.amount || 0));
  if (payAmount <= 0) {
    return NextResponse.json(
      { ok: false, error: 'Nominal pembayaran harus lebih dari 0.' },
      { status: 400 }
    );
  }

  const { data: purchase, error: fErr } = await supabase
    .from('konveksi_purchases')
    .select('id, po_number, total_amount, paid_amount, remaining_amount')
    .eq('id', body.purchase_id)
    .single();

  if (fErr || !purchase) {
    return NextResponse.json(
      { ok: false, error: 'Nota konveksi tidak ditemukan.' },
      { status: 404 }
    );
  }

  const currentRemaining = Math.max(
    0,
    Number(purchase.total_amount) - Number(purchase.paid_amount || 0)
  );
  if (currentRemaining <= 0) {
    return NextResponse.json(
      { ok: false, error: `Nota ${purchase.po_number} sudah lunas.` },
      { status: 400 }
    );
  }

  // Samakan nominal tercatat di konveksi_payments dengan jumlah efektif + optimistic lock pada paid_amount!
  const currentPaid = Number(purchase.paid_amount || 0);
  const effectivePay = Math.min(payAmount, currentRemaining);
  const nextPaid = currentPaid + effectivePay;
  const nextRemaining = Math.max(0, Number(purchase.total_amount) - nextPaid);
  const nextStatus = nextRemaining === 0 ? 'paid' : 'partial';

  const { data: lockedPurch, error: purchUpdErr } = await supabase
    .from('konveksi_purchases')
    .update({
      paid_amount: nextPaid,
      remaining_amount: nextRemaining,
      payment_status: nextStatus,
      updated_at: new Date().toISOString(),
    })
    .eq('id', body.purchase_id)
    .eq('paid_amount', currentPaid)
    .select('id');
  if (purchUpdErr) {
    return NextResponse.json(
      { ok: false, error: `Gagal memperbarui status pembayaran nota: ${purchUpdErr.message}` },
      { status: 500 }
    );
  }
  if (!lockedPurch || lockedPurch.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Pembayaran nota ini sedang diproses di tab lain. Muat ulang halaman lalu cek kembali.' },
      { status: 409 }
    );
  }

  const { error: payInsErr } = await supabase.from('konveksi_payments').insert({
    purchase_id: body.purchase_id,
    payment_date: body.payment_date || getTodayDateWIB(),
    amount: effectivePay,
    payment_method: body.payment_method || 'Transfer Bank',
    notes: body.notes || `Pembayaran nota ${purchase.po_number}`,
    created_by: auth.user.full_name,
  });
  if (payInsErr) {
    // Rollback paid_amount bila gagal menulis riwayat pembayaran
    await supabase
      .from('konveksi_purchases')
      .update({
        paid_amount: currentPaid,
        remaining_amount: currentRemaining,
        payment_status: currentPaid > 0 ? 'partial' : 'unpaid',
        updated_at: new Date().toISOString(),
      })
      .eq('id', body.purchase_id);
    return NextResponse.json(
      { ok: false, error: `Gagal mencatat pembayaran: ${payInsErr.message}` },
      { status: 500 }
    );
  }

  invalidateServerCache('konveksi:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('keuangan:');
  return NextResponse.json({
    ok: true,
    message:
      nextRemaining === 0
        ? `Pembayaran Rp${effectivePay.toLocaleString('id-ID')} dicatat — Nota ${purchase.po_number} sekarang LUNAS!`
        : `Pembayaran Rp${effectivePay.toLocaleString('id-ID')} dicatat — Sisa tagihan Rp${nextRemaining.toLocaleString('id-ID')}.`,
  });
}

export async function DELETE(req: NextRequest) {
  if (!TENANT_CONFIG.enableKonveksi) return konveksiDisabledResponse();
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  const id = req.nextUrl.searchParams.get('id');
  if (!id) {
    return NextResponse.json(
      { ok: false, error: 'Parameter id wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: true, is_demo: true });

  // Cegah penghapusan nota yang sudah sync stok atau sudah ada cicilan pembayaran (anti phantom stock!)
  const { data: existingPo } = await supabase
    .from('konveksi_purchases')
    .select('id, po_number, stock_synced, paid_amount')
    .eq('id', id)
    .maybeSingle();
  if (!existingPo) {
    return NextResponse.json({ ok: false, error: 'Nota konveksi tidak ditemukan.' }, { status: 404 });
  }
  if (existingPo.stock_synced) {
    return NextResponse.json(
      {
        ok: false,
        error: `Nota ${existingPo.po_number} sudah masuk stok gudang dan tidak boleh dihapus langsung agar tidak meninggalkan stok hantu. Lakukan penyesuaian via Stock Opname.`,
      },
      { status: 400 }
    );
  }
  if (Number(existingPo.paid_amount || 0) > 0) {
    return NextResponse.json(
      {
        ok: false,
        error: `Nota ${existingPo.po_number} sudah memiliki catatan pembayaran Rp${Number(existingPo.paid_amount).toLocaleString('id-ID')} dan tidak boleh dihapus langsung.`,
      },
      { status: 400 }
    );
  }

  const { error } = await supabase
    .from('konveksi_purchases')
    .delete()
    .eq('id', id);
  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 }
    );
  }

  invalidateServerCache('konveksi:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('stock:');
  return NextResponse.json({ ok: true });
}
