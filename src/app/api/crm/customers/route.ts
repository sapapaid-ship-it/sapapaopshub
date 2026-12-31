import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { isMissingTableError } from '@/lib/marketplace-connectors';
import {
  buildBuyerIdentityKey,
  BuyerRiskLevel,
  classifyBuyerRisk,
  normalizeBuyerName,
  normalizeBuyerPhone,
} from '@/lib/buyer-risk';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('crm');
  if (errorResponse) return errorResponse;
  const isOwner = user.role === 'owner' || user.role === 'viewer';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      customers: [],
      total_filtered: 0,
      summary: {
        total_customers: 0,
        repeat_buyers: 0,
        vip_count: 0,
        blacklist_count: 0,
        high_return_risk: 0,
        medium_return_risk: 0,
      },
      migration_required: false,
    });
  }

  const sp = req.nextUrl.searchParams;
  const filter = (sp.get('filter') || 'all').toLowerCase();
  const q = (sp.get('q') || '').trim().toLowerCase();
  const wantAll = sp.get('all') === '1';
  const parsedPage = Number(sp.get('page') || 1);
  const parsedLimit = Number(sp.get('limit') || 200);
  const page = Number.isFinite(parsedPage) ? Math.max(1, Math.floor(parsedPage)) : 1;
  const limit = wantAll
    ? 50000
    : Number.isFinite(parsedLimit)
      ? Math.min(500, Math.max(20, Math.floor(parsedLimit)))
      : 200;

  const cached = await getOrComputeCached('crm:customers:all', 120_000, async () => {
    // 1. Agregasi seluruh pesanan nyata dari orders + returns + profiles secara PARALEL PENUH (zero 5000-row truncation!)
    const [{ data: orderRows }, { data: returnRows }, profRes] = await Promise.all([
      fetchAllRows<{
        order_no: string;
        customer_name: string | null;
        customer_phone?: string | null;
        channel: string;
        gross_amount: number;
        order_date: string;
        status: string;
        notes?: string | null;
      }>(
        (from, to) =>
          supabase
            .from('orders')
            .select('id, order_no, customer_name, customer_phone, channel, gross_amount, order_date, status, notes')
            .order('order_date', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 50000, concurrency: 4 }
      ),
      fetchAllRows<{
        channel?: string | null;
        buyer_username?: string | null;
        return_kind?: string | null;
        order_no?: string | null;
        reason?: string | null;
        refund_amount?: number | null;
        status?: string | null;
        arrival_status?: string | null;
        office_scanned?: boolean | null;
      }>(
        (from, to) =>
          supabase
            .from('returns')
            .select('id, channel, buyer_username, return_kind, order_no, reason, refund_amount, status, arrival_status, office_scanned')
            .neq('status', 'rejected')
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 15000, initialParallel: true }
      ),
      fetchAllRows<Record<string, unknown>>(
        (from, to) =>
          supabase
            .from('customer_profiles')
            .select('*')
            .order('updated_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000 }
      ),
    ]);

    const { data: profData, error: profErr } = profRes;

  const orderLookupByNo = new Map<string, { customer_name: string; phone: string | null }>();
  for (const o of orderRows) {
    orderLookupByNo.set(String(o.order_no || '').trim(), {
      customer_name: String(o.customer_name || '').trim(),
      phone: o.customer_phone ? String(o.customer_phone).trim() : null,
    });
  }

  // 2. Hitung riwayat retur per pembeli (cocokkan via buyer_username DAN via order_no -> orders.customer_name!)
  const returnInfoByKey = new Map<
    string,
    {
      count: number;
      rts_count: number;
      refund_total: number;
      reasons: string[];
      unscanned_count: number;
    }
  >();
  const addReturnForKey = (
    key: string,
    r: {
      return_kind?: string | null;
      reason?: string | null;
      refund_amount?: number | null;
      status?: string | null;
      arrival_status?: string | null;
      office_scanned?: boolean | null;
    }
  ) => {
    const cur = returnInfoByKey.get(key) || {
      count: 0,
      rts_count: 0,
      refund_total: 0,
      reasons: [],
      unscanned_count: 0,
    };
    cur.count += 1;
    if (r.return_kind === 'batal_gagal_kirim') cur.rts_count += 1;
    cur.refund_total += Number(r.refund_amount || 0);
    if (r.reason && cur.reasons.length < 3 && !cur.reasons.includes(r.reason)) {
      cur.reasons.push(r.reason);
    }
    const isScanned = Boolean(r.office_scanned) || r.arrival_status === 'sudah_datang';
    if (r.status === 'pending' && !isScanned) cur.unscanned_count += 1;
    returnInfoByKey.set(key, cur);
  };

  const returnOnlyBuyers = new Map<string, { name: string; phone: string | null; channels: Set<string> }>();
  for (const r of returnRows) {
    const fromOrder = r.order_no ? orderLookupByNo.get(String(r.order_no).trim()) : undefined;
    const rawName = String(fromOrder?.customer_name || r.buyer_username || '').trim();
    const rawPhone = fromOrder?.phone || null;
    const key = buildBuyerIdentityKey(rawName, rawPhone);
    if (!key) continue;
    addReturnForKey(key, r);
    const ch = String(r.channel || 'tiktok').toLowerCase();
    const prev = returnOnlyBuyers.get(key);
    if (!prev) {
      returnOnlyBuyers.set(key, { name: rawName, phone: rawPhone, channels: new Set([ch]) });
    } else {
      prev.channels.add(ch);
    }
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
      profileMap.set(normalizeBuyerName(p.customer_key), p);
    }
  }

  // 4. Gabungkan agregasi orders + returns + customer_profiles (mendukung pencocokan nomor WA)
  interface CustomerAgg {
    customer_key: string;
    customer_name: string;
    phone: string | null;
    channels: Set<string>;
    total_orders: number;
    completed_orders: number;
    cancelled_orders: number;
    cod_orders: number;
    total_spent: number;
    total_returns: number;
    rts_count: number;
    unscanned_returns: number;
    refund_total: number;
    recent_return_reasons: string[];
    last_order_date: string | null;
    is_vip: boolean;
    is_cod_blacklist: boolean;
    blacklist_reason: string | null;
    tags: string[];
    notes: string | null;
  }

  const aggMap = new Map<string, CustomerAgg>();
  const keyByPhone = new Map<string, string>();

  for (const o of orderRows) {
    const rawName = String(o.customer_name || '').trim();
    const idKey = buildBuyerIdentityKey(rawName, o.customer_phone);
    if (!idKey) continue;
    const nameKey = normalizeBuyerName(rawName);
    const phoneNorm = normalizeBuyerPhone(o.customer_phone);
    const existingPhoneKey = phoneNorm ? keyByPhone.get(phoneNorm) : undefined;
    const key = existingPhoneKey || idKey;
    if (phoneNorm && !keyByPhone.has(phoneNorm)) keyByPhone.set(phoneNorm, key);

    const allowNameFallback = !rawName.includes('*') && rawName.replace(/[^a-zA-Z]/g, '').length >= 3;
    const prof = profileMap.get(key) || (allowNameFallback ? profileMap.get(nameKey) : undefined);
    const retInfo = returnInfoByKey.get(key) || returnInfoByKey.get(idKey);
    const ordStatus = String(o.status || '').toLowerCase();
    const isCancelled = ordStatus === 'cancelled';
    const isDeadForSpend = ordStatus === 'cancelled' || ordStatus === 'returned';
    const isCod =
      String(o.notes || '').toUpperCase().includes('COD') &&
      !String(o.notes || '').toUpperCase().includes('NON-COD');

    const existing = aggMap.get(key);
    if (existing) {
      existing.total_orders += 1;
      if (isCancelled) {
        existing.cancelled_orders += 1;
      } else if (!isDeadForSpend) {
        existing.completed_orders += 1;
        existing.total_spent += Number(o.gross_amount || 0);
      }
      if (isCod) existing.cod_orders += 1;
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
        completed_orders: isDeadForSpend ? 0 : 1,
        cancelled_orders: isCancelled ? 1 : 0,
        cod_orders: isCod ? 1 : 0,
        total_spent: isDeadForSpend ? 0 : Number(o.gross_amount || 0),
        total_returns: retInfo?.count || 0,
        rts_count: retInfo?.rts_count || 0,
        unscanned_returns: retInfo?.unscanned_count || 0,
        refund_total: retInfo?.refund_total || 0,
        recent_return_reasons: retInfo?.reasons || [],
        last_order_date: o.order_date || null,
        is_vip: Boolean(prof?.is_vip),
        is_cod_blacklist: Boolean(prof?.is_cod_blacklist),
        blacklist_reason: prof?.blacklist_reason || null,
        tags: prof?.tags || [],
        notes: prof?.notes || null,
      });
    }
  }

  // Masukkan pembeli yang muncul di tabel returns (misal order retur > 7 hari) agar tetap terdeteksi di Cek Pembeli!
  for (const [key, buyerMeta] of returnOnlyBuyers.entries()) {
    if (aggMap.has(key)) continue;
    const retInfo = returnInfoByKey.get(key)!;
    const prof = profileMap.get(key) || profileMap.get(normalizeBuyerName(buyerMeta.name));
    aggMap.set(key, {
      customer_key: key,
      customer_name: prof?.customer_name || buyerMeta.name,
      phone: prof?.phone || buyerMeta.phone,
      channels: buyerMeta.channels.size > 0 ? buyerMeta.channels : new Set(['tiktok']),
      total_orders: retInfo.count,
      completed_orders: 0,
      cancelled_orders: retInfo.rts_count,
      cod_orders: 0,
      total_spent: 0,
      total_returns: retInfo.count,
      rts_count: retInfo.rts_count,
      unscanned_returns: retInfo.unscanned_count,
      refund_total: retInfo.refund_total,
      recent_return_reasons: retInfo.reasons,
      last_order_date: null,
      is_vip: Boolean(prof?.is_vip),
      is_cod_blacklist: Boolean(prof?.is_cod_blacklist),
      blacklist_reason: prof?.blacklist_reason || null,
      tags: prof?.tags || [],
      notes: prof?.notes || null,
    });
  }

  // Masukkan profil yang dibuat manual (misal langsung blacklist)
  for (const [key, prof] of profileMap.entries()) {
    if (!aggMap.has(key)) {
      const retInfo = returnInfoByKey.get(key);
      aggMap.set(key, {
        customer_key: key,
        customer_name: prof.customer_name,
        phone: prof.phone,
        channels: new Set(),
        total_orders: 0,
        completed_orders: 0,
        cancelled_orders: 0,
        cod_orders: 0,
        total_spent: 0,
        total_returns: retInfo?.count || 0,
        rts_count: retInfo?.rts_count || 0,
        unscanned_returns: retInfo?.unscanned_count || 0,
        refund_total: retInfo?.refund_total || 0,
        recent_return_reasons: retInfo?.reasons || [],
        last_order_date: null,
        is_vip: prof.is_vip,
        is_cod_blacklist: prof.is_cod_blacklist,
        blacklist_reason: prof.blacklist_reason,
        tags: prof.tags || [],
        notes: prof.notes,
      });
    }
  }

  const riskSortRank: Record<BuyerRiskLevel, number> = {
    blacklisted: 0,
    high: 1,
    medium: 2,
    loyal: 3,
    normal: 4,
  };

  const customers = Array.from(aggMap.values())
    .map((c) => {
      const risk = classifyBuyerRisk({
        total_orders: c.total_orders,
        completed_orders: c.completed_orders,
        return_count: c.total_returns,
        cancel_count: c.cancelled_orders,
        is_cod_blacklist: c.is_cod_blacklist,
        blacklist_reason: c.blacklist_reason,
        recent_return_reasons: c.recent_return_reasons,
      });
      return {
        customer_key: c.customer_key,
        customer_name: c.customer_name,
        phone: c.phone,
        channels: Array.from(c.channels),
        total_orders: c.total_orders,
        completed_orders: c.completed_orders,
        cancelled_orders: c.cancelled_orders,
        cod_orders: c.cod_orders,
        total_spent: Math.round(c.total_spent),
        total_returns: c.total_returns,
        rts_count: c.rts_count,
        unscanned_returns: c.unscanned_returns,
        refund_total: Math.round(c.refund_total),
        return_cancel_rate_pct: risk.return_cancel_rate_pct,
        risk_level: risk.risk_level,
        risk_label: risk.label,
        recent_return_reasons: risk.recent_return_reasons,
        last_order_date: c.last_order_date,
        is_vip: c.is_vip,
        is_cod_blacklist: c.is_cod_blacklist,
        blacklist_reason: c.blacklist_reason,
        tags: c.tags,
        notes: c.notes,
      };
    })
    .sort((a, b) => {
      if (riskSortRank[a.risk_level] !== riskSortRank[b.risk_level]) {
        return riskSortRank[a.risk_level] - riskSortRank[b.risk_level];
      }
      if (b.total_returns !== a.total_returns) return b.total_returns - a.total_returns;
      if (b.total_orders !== a.total_orders) return b.total_orders - a.total_orders;
      return b.total_spent - a.total_spent;
    });

    return {
      customers,
      summary: {
        total_customers: customers.length,
        repeat_buyers: customers.filter((c) => c.total_orders >= 2).length,
        vip_count: customers.filter((c) => c.is_vip).length,
        blacklist_count: customers.filter((c) => c.is_cod_blacklist).length,
        high_return_risk: customers.filter(
          (c) => c.risk_level === 'high' || c.risk_level === 'blacklisted'
        ).length,
        medium_return_risk: customers.filter((c) => c.risk_level === 'medium').length,
      },
      migration_required: migrationRequired,
    };
  });

  // Server-side filter & pagination agar payload turun dari 5.1 MB -> ~90 KB namun seluruh 10.000+ pembeli tetap bisa dicari instan!
  const filtered = cached.customers.filter((c) => {
    if (filter === 'return_risk') {
      if (
        c.risk_level !== 'blacklisted' &&
        c.risk_level !== 'high' &&
        c.risk_level !== 'medium' &&
        c.total_returns === 0
      ) {
        return false;
      }
    } else if (filter === 'repeat' && c.total_orders < 2) {
      return false;
    } else if (filter === 'vip' && !c.is_vip) {
      return false;
    } else if (filter === 'blacklist' && !c.is_cod_blacklist) {
      return false;
    }
    if (q) {
      const hay = `${c.customer_name} ${c.phone || ''} ${c.blacklist_reason || ''} ${(c.recent_return_reasons || []).join(' ')} ${c.notes || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const startIdx = (page - 1) * limit;
  const pageSlice = filtered.slice(startIdx, startIdx + limit).map((c) =>
    isOwner ? c : { ...c, total_spent: 0, refund_total: 0 }
  );

  return NextResponse.json(
    {
      ok: true,
      can_see_finance: isOwner,
      customers: pageSlice,
      total_filtered: filtered.length,
      page,
      limit,
      summary: cached.summary,
      migration_required: cached.migration_required,
    },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
  );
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

  const cleanPhone = body.phone ? String(body.phone).trim() : null;
  // Gunakan buildBuyerIdentityKey(name, phone) agar nama bermasker TikTok (M***) tidak pernah mem-blacklist pembeli lain!
  const key = buildBuyerIdentityKey(name, cleanPhone) || normalizeBuyerName(name);
  const payload = {
    customer_key: key,
    customer_name: name,
    phone: cleanPhone,
    channels: Array.isArray(body.channels) ? body.channels : [],
    is_vip: Boolean(body.is_vip),
    is_cod_blacklist: Boolean(body.is_cod_blacklist),
    blacklist_reason: body.blacklist_reason ? String(body.blacklist_reason).trim() : null,
    tags: Array.isArray(body.tags) ? body.tags : [],
    notes: body.notes ? String(body.notes).trim() : null,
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
          error: 'Tabel CRM belum dibuat. Jalankan migration_omnichannel_v4.sql terlebih dahulu.',
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'crm',
    action: payload.is_cod_blacklist ? 'blacklist_customer' : 'upsert_customer_profile',
    target_id: key,
    summary: `${payload.is_cod_blacklist ? 'Blacklist COD' : payload.is_vip ? 'Tandai VIP' : 'Update profil'} pelanggan ${name}`,
  });
  invalidateServerCache('crm:');
  invalidateServerCache('seller-center:');

  return NextResponse.json({ ok: true, profile: data });
}
