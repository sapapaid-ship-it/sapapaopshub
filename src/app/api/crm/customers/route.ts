import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { isMissingTableError } from '@/lib/marketplace-connectors';

function normalizeCustomerKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isPlaceholderCustomer(name: string): boolean {
  const n = name.trim().toLowerCase();
  return (
    !n ||
    n === '-' ||
    n === 'customer' ||
    n === 'customer shopee' ||
    n === 'customer tiktok' ||
    n === 'customer tiktok shop' ||
    n === 'pembeli' ||
    n === 'unknown'
  );
}

export async function GET() {
  const { errorResponse } = await requirePermission('crm');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      customers: [],
      summary: { total_customers: 0, repeat_buyers: 0, vip_count: 0, blacklist_count: 0, high_return_risk: 0 },
      migration_required: false,
    });
  }

  // 1. Agregasi seluruh pesanan nyata dari orders
  const { data: orderRows } = await fetchAllRows<{
    customer_name: string | null;
    customer_phone?: string | null;
    channel: string;
    gross_amount: number;
    order_date: string;
    status: string;
  }>((from, to) =>
    supabase
      .from('orders')
      .select('customer_name, customer_phone, channel, gross_amount, order_date, status')
      .order('order_date', { ascending: false })
      .range(from, to)
  );

  // 2. Hitung riwayat retur per pembeli dari returns
  const { data: returnRows } = await fetchAllRows<{
    buyer_username?: string | null;
    return_kind?: string | null;
    order_no?: string | null;
  }>((from, to) =>
    supabase
      .from('returns')
      .select('buyer_username, return_kind, order_no')
      .range(from, to)
  );

  const returnCountByKey = new Map<string, number>();
  for (const r of returnRows) {
    const raw = String(r.buyer_username || '').trim();
    if (!raw || isPlaceholderCustomer(raw)) continue;
    const key = normalizeCustomerKey(raw);
    returnCountByKey.set(key, (returnCountByKey.get(key) || 0) + 1);
  }

  // 3. Ambil profil CRM tersimpan (VIP, COD Blacklist, tags, catatan)
  let migrationRequired = false;
  const profileMap = new Map<
    string,
    {
      id: string;
      customer_key: string;
      customer_name: string;
      phone: string | null;
      is_vip: boolean;
      is_cod_blacklist: boolean;
      blacklist_reason: string | null;
      tags: string[];
      notes: string | null;
    }
  >();

  const { data: profData, error: profErr } = await supabase
    .from('customer_profiles')
    .select('*')
    .order('updated_at', { ascending: false });

  if (profErr) {
    if (isMissingTableError(profErr)) {
      migrationRequired = true;
    }
  } else {
    for (const p of (profData ?? []) as Array<{
      id: string;
      customer_key: string;
      customer_name: string;
      phone: string | null;
      is_vip: boolean;
      is_cod_blacklist: boolean;
      blacklist_reason: string | null;
      tags: string[];
      notes: string | null;
    }>) {
      profileMap.set(p.customer_key, p);
    }
  }

  // 4. Gabungkan agregasi orders + returns + customer_profiles
  interface CustomerAgg {
    customer_key: string;
    customer_name: string;
    phone: string | null;
    channels: Set<string>;
    total_orders: number;
    total_spent: number;
    total_returns: number;
    last_order_date: string | null;
    is_vip: boolean;
    is_cod_blacklist: boolean;
    blacklist_reason: string | null;
    tags: string[];
    notes: string | null;
  }

  const aggMap = new Map<string, CustomerAgg>();

  for (const o of orderRows) {
    const rawName = String(o.customer_name || '').trim();
    if (isPlaceholderCustomer(rawName)) continue;
    const key = normalizeCustomerKey(rawName);
    const prof = profileMap.get(key);
    const existing = aggMap.get(key);

    if (existing) {
      existing.total_orders += 1;
      existing.total_spent += Number(o.gross_amount || 0);
      existing.channels.add(o.channel);
      if (!existing.phone && o.customer_phone) existing.phone = o.customer_phone;
      if (!existing.last_order_date || (o.order_date && o.order_date > existing.last_order_date)) {
        existing.last_order_date = o.order_date;
      }
    } else {
      aggMap.set(key, {
        customer_key: key,
        customer_name: prof?.customer_name || rawName,
        phone: prof?.phone || o.customer_phone || null,
        channels: new Set([o.channel]),
        total_orders: 1,
        total_spent: Number(o.gross_amount || 0),
        total_returns: returnCountByKey.get(key) || 0,
        last_order_date: o.order_date || null,
        is_vip: Boolean(prof?.is_vip),
        is_cod_blacklist: Boolean(prof?.is_cod_blacklist),
        blacklist_reason: prof?.blacklist_reason || null,
        tags: prof?.tags || [],
        notes: prof?.notes || null,
      });
    }
  }

  // Masukkan juga profil yang dibuat manual (misal langsung blacklist) walau belum ada di orders
  for (const [key, prof] of profileMap.entries()) {
    if (!aggMap.has(key)) {
      aggMap.set(key, {
        customer_key: key,
        customer_name: prof.customer_name,
        phone: prof.phone,
        channels: new Set(),
        total_orders: 0,
        total_spent: 0,
        total_returns: returnCountByKey.get(key) || 0,
        last_order_date: null,
        is_vip: prof.is_vip,
        is_cod_blacklist: prof.is_cod_blacklist,
        blacklist_reason: prof.blacklist_reason,
        tags: prof.tags || [],
        notes: prof.notes,
      });
    }
  }

  const customers = Array.from(aggMap.values())
    .map((c) => ({
      customer_key: c.customer_key,
      customer_name: c.customer_name,
      phone: c.phone,
      channels: Array.from(c.channels),
      total_orders: c.total_orders,
      total_spent: Math.round(c.total_spent),
      total_returns: c.total_returns,
      last_order_date: c.last_order_date,
      is_vip: c.is_vip,
      is_cod_blacklist: c.is_cod_blacklist,
      blacklist_reason: c.blacklist_reason,
      tags: c.tags,
      notes: c.notes,
    }))
    .sort((a, b) => {
      if (a.is_cod_blacklist !== b.is_cod_blacklist) return a.is_cod_blacklist ? -1 : 1;
      if (a.is_vip !== b.is_vip) return a.is_vip ? -1 : 1;
      if (b.total_orders !== a.total_orders) return b.total_orders - a.total_orders;
      return b.total_spent - a.total_spent;
    });

  return NextResponse.json({
    ok: true,
    customers,
    summary: {
      total_customers: customers.length,
      repeat_buyers: customers.filter((c) => c.total_orders >= 2).length,
      vip_count: customers.filter((c) => c.is_vip).length,
      blacklist_count: customers.filter((c) => c.is_cod_blacklist).length,
      high_return_risk: customers.filter((c) => c.total_returns >= 2).length,
    },
    migration_required: migrationRequired,
  });
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('crm');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    customer_name?: string;
    phone?: string | null;
    channels?: string[];
    is_vip?: boolean;
    is_cod_blacklist?: boolean;
    blacklist_reason?: string | null;
    tags?: string[];
    notes?: string | null;
  };

  const name = String(body.customer_name || '').trim();
  if (!name) {
    return NextResponse.json({ ok: false, error: 'Nama pelanggan wajib diisi.' }, { status: 400 });
  }

  const key = normalizeCustomerKey(name);
  const payload = {
    customer_key: key,
    customer_name: name,
    phone: body.phone ? String(body.phone).trim() : null,
    channels: Array.isArray(body.channels) ? body.channels : [],
    is_vip: Boolean(body.is_vip),
    is_cod_blacklist: Boolean(body.is_cod_blacklist),
    blacklist_reason: body.blacklist_reason ? String(body.blacklist_reason).trim() : null,
    tags: Array.isArray(body.tags) ? body.tags : [],
    notes: body.notes ? String(body.notes).trim() : null,
    updated_by: user.full_name || user.username,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('customer_profiles')
    .upsert(payload, { onConflict: 'customer_key' })
    .select('*')
    .single();

  if (error) {
    if (isMissingTableError(error)) {
      return NextResponse.json(
        {
          ok: false,
          migration_required: true,
          error: 'Tabel customer_profiles belum dibuat. Jalankan migration_omnichannel_v4.sql di Supabase.',
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'crm',
    action: payload.is_cod_blacklist ? 'blacklist_customer' : 'update_customer',
    target_id: key,
    summary: `Memperbarui profil CRM "${name}" (VIP: ${payload.is_vip ? 'Ya' : 'Tidak'}, Blacklist COD: ${payload.is_cod_blacklist ? 'Ya' : 'Tidak'})`,
  });

  return NextResponse.json({ ok: true, profile: data });
}
