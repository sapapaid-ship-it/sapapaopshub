import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { getRoleInfo } from '@/lib/permissions';
import { getSupabaseAdmin } from '@/lib/supabase';
import { DEMO_SHIPMENTS, DEMO_VARIANTS } from '@/lib/demo-data';

export interface GlobalSearchItem {
  id: string;
  category: 'resi' | 'retur' | 'produk' | 'konveksi';
  title: string;
  subtitle: string;
  badge: string;
  href: string;
}

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  const q = (req.nextUrl.searchParams.get('q') || '').trim();
  if (q.length < 2) {
    return NextResponse.json({ ok: true, results: [] });
  }

  const roleInfo = await getRoleInfo(user.role);
  const perms = roleInfo.permissions;
  const isOwner = user.role === 'owner' || user.role === 'viewer';
  const canSeeResi = isOwner || perms.includes('resi');
  const canSeeStok = isOwner || perms.includes('stok') || perms.includes('produk');
  const canSeeKonveksi = isOwner || perms.includes('konveksi');

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const ql = q.toLowerCase();
    const demo: GlobalSearchItem[] = [
      ...(canSeeStok
        ? DEMO_VARIANTS.filter(
            (v) =>
              v.sku.toLowerCase().includes(ql) ||
              v.product_name.toLowerCase().includes(ql) ||
              v.color.toLowerCase().includes(ql)
          )
            .slice(0, 5)
            .map((v) => ({
              id: `v-${v.id}`,
              category: 'produk' as const,
              title: v.sku,
              subtitle: `${v.product_name} (${v.color}/${v.size}) • Stok: ${v.stock_qty}`,
              badge: 'SKU',
              href: '/stok',
            }))
        : []),
      ...(canSeeResi
        ? DEMO_SHIPMENTS.filter(
            (s) =>
              s.tracking_no.toLowerCase().includes(ql) ||
              (s.order_no || '').toLowerCase().includes(ql)
          )
            .slice(0, 5)
            .map((s) => ({
              id: `s-${s.id}`,
              category: 'resi' as const,
              title: s.tracking_no,
              subtitle: `Order: ${s.order_no || '-'} • ${s.courier}`,
              badge: s.delivery_status,
              href: '/resi',
            }))
        : []),
    ];
    return NextResponse.json({ ok: true, results: demo });
  }

  // Sanitasi karakter pemisah filter PostgREST (, ( ) \) agar .or() tidak error
  const safeQ = q.replace(/[,()\\]/g, ' ').trim();
  if (safeQ.length < 2) {
    return NextResponse.json({ ok: true, results: [] });
  }
  const like = `%${safeQ}%`;
  const emptyRes = Promise.resolve({ data: [] as Record<string, unknown>[], error: null });

  const [shipRes, retRes, varRes, konvRes] = await Promise.all([
    canSeeResi
      ? supabase
          .from('shipments')
          .select('id, tracking_no, order_no, courier, delivery_status, item_summary')
          .or(`tracking_no.ilike.${like},order_no.ilike.${like},item_summary.ilike.${like}`)
          .order('shipped_at', { ascending: false })
          .limit(5)
      : emptyRes,
    canSeeResi
      ? supabase
          .from('returns')
          .select('id, return_tracking_no, order_no, sku, arrival_status, marketplace_status')
          .or(
            `return_tracking_no.ilike.${like},original_tracking_no.ilike.${like},order_no.ilike.${like},sku.ilike.${like}`
          )
          .order('created_at', { ascending: false })
          .limit(5)
      : emptyRes,
    canSeeStok
      ? supabase
          .from('product_variants')
          .select('id, sku, color, size, stock_qty, products!inner(name)')
          .or(`sku.ilike.${like},color.ilike.${like}`)
          .limit(6)
      : emptyRes,
    canSeeKonveksi
      ? supabase
          .from('konveksi_purchases')
          .select('id, po_number, supplier_name, payment_status, remaining_amount')
          .or(`po_number.ilike.${like},supplier_name.ilike.${like}`)
          .order('purchase_date', { ascending: false })
          .limit(4)
      : emptyRes,
  ]);

  const results: GlobalSearchItem[] = [];

  for (const s of (shipRes.data ?? []) as Array<Record<string, unknown>>) {
    results.push({
      id: `shp-${s.id}`,
      category: 'resi',
      title: String(s.tracking_no || '-'),
      subtitle: `Order: ${s.order_no || '-'} • ${s.courier || '-'}${s.item_summary ? ` • ${String(s.item_summary).slice(0, 45)}` : ''}`,
      badge: String(s.delivery_status || 'shipped'),
      href: '/resi',
    });
  }

  for (const r of (retRes.data ?? []) as Array<Record<string, unknown>>) {
    results.push({
      id: `ret-${r.id}`,
      category: 'retur',
      title: String(r.return_tracking_no || r.order_no || '-'),
      subtitle: `Order: ${r.order_no || '-'} • ${r.sku || '-'}${r.marketplace_status ? ` • ${r.marketplace_status}` : ''}`,
      badge: String(r.arrival_status || 'belum_datang'),
      href: '/resi',
    });
  }

  for (const v of (varRes.data ?? []) as Array<Record<string, unknown>>) {
    const prod = v.products as { name?: string } | null;
    results.push({
      id: `var-${v.id}`,
      category: 'produk',
      title: String(v.sku || '-'),
      subtitle: `${prod?.name || '-'} (${v.color || '-'}/${v.size || '-'}) • Stok: ${v.stock_qty ?? 0} pcs`,
      badge: 'SKU',
      href: '/stok',
    });
  }

  if (!konvRes.error) {
    for (const k of (konvRes.data ?? []) as Array<Record<string, unknown>>) {
      results.push({
        id: `knv-${k.id}`,
        category: 'konveksi',
        title: String(k.po_number || '-'),
        subtitle: `${k.supplier_name || '-'} • Sisa: Rp ${Number(k.remaining_amount || 0).toLocaleString('id-ID')}`,
        badge: String(k.payment_status || 'unpaid'),
        href: '/konveksi',
      });
    }
  }

  return NextResponse.json({ ok: true, results });
}
