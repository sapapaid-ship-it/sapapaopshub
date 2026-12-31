import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  isMissingTableError,
  MarketplaceStoreRecord,
  OmnichannelChannel,
} from '@/lib/marketplace-connectors';

const VALID_CHANNELS: OmnichannelChannel[] = ['shopee', 'tiktok', 'lazada', 'tokopedia'];

function sanitizeStoreForClient(row: MarketplaceStoreRecord) {
  return {
    id: row.id,
    store_name: row.store_name,
    channel: row.channel,
    shop_id: row.shop_id,
    owner_entity_name: row.owner_entity_name,
    nib_number: row.nib_number,
    mode: row.mode,
    status: row.status,
    partner_id: row.partner_id,
    app_key: row.app_key,
    has_secret: Boolean(row.app_secret),
    has_access_token: Boolean(row.access_token),
    token_expires_at: row.token_expires_at,
    refresh_expires_at: row.refresh_expires_at,
    auto_sync_orders: row.auto_sync_orders,
    auto_sync_stock: row.auto_sync_stock,
    safety_stock_buffer: row.safety_stock_buffer,
    stock_allocation_pct: row.stock_allocation_pct,
    max_stock_cap: row.max_stock_cap,
    last_sync_at: row.last_sync_at,
    last_sync_status: row.last_sync_status,
    last_sync_note: row.last_sync_note,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function GET() {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;
  const isOwner = user.role === 'owner' || user.role === 'viewer';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      stores: [],
      detected_stores: [],
      migration_required: false,
    });
  }

  const payload = await getOrComputeCached('integrasi:stores:list', 60_000, async () => {
    // Ambil daftar toko yang terdeteksi otomatis dari orders (pakai index order_date DESC, id DESC!)
    const detectedMap = new Map<string, { store_name: string; channel: string; order_count: number }>();
    const [orderSampleRes, storesRes] = await Promise.all([
      supabase
        .from('orders')
        .select('store_name, channel')
        .not('store_name', 'is', null)
        .order('order_date', { ascending: false })
        .order('id', { ascending: false })
        .limit(600),
      supabase
        .from('marketplace_stores')
        .select('*')
        .order('created_at', { ascending: true }),
    ]);

    for (const row of (orderSampleRes.data ?? []) as Array<{ store_name?: string | null; channel?: string | null }>) {
      const name = String(row.store_name || '').trim();
      const ch = String(row.channel || '').trim().toLowerCase();
      if (!name || !['shopee', 'tiktok', 'lazada', 'tokopedia'].includes(ch)) continue;
      const key = `${ch}|${name.toLowerCase()}`;
      const existing = detectedMap.get(key);
      if (existing) {
        existing.order_count += 1;
      } else {
        detectedMap.set(key, { store_name: name, channel: ch, order_count: 1 });
      }
    }

    if (storesRes.error) {
      if (isMissingTableError(storesRes.error)) {
        return {
          status: 200,
          body: {
            ok: true,
            stores: [],
            detected_stores: Array.from(detectedMap.values()),
            migration_required: true,
            migration_file: 'migration_omnichannel_v4.sql',
          },
        };
      }
      return { status: 500, body: { ok: false, error: storesRes.error.message } };
    }

    const stores = ((storesRes.data ?? []) as MarketplaceStoreRecord[]).map(sanitizeStoreForClient);
    const existingKeys = new Set(
      stores.map((s) => `${s.channel}|${s.store_name.toLowerCase()}`)
    );
    const detectedStores = Array.from(detectedMap.values()).filter(
      (d) => !existingKeys.has(`${d.channel}|${d.store_name.toLowerCase()}`)
    );

    return {
      status: 200,
      body: {
        ok: true,
        stores,
        detected_stores: detectedStores,
        migration_required: false,
      },
    };
  });

  if (!isOwner && payload.body.ok && Array.isArray((payload.body as { stores?: unknown[] }).stores)) {
    const cleanStores = ((payload.body as { stores: Array<Record<string, unknown>> }).stores).map(
      (s) => {
        const rawNote = typeof s.last_sync_note === 'string' ? s.last_sync_note : '';
        const cleaned = /Sync Finance|Sync Escrow|GMV Max|Shopee Ads|ROAS|Saldo|Afiliasi|potongan aktual/i.test(
          rawNote
        )
          ? rawNote
              .replace(/\s*·\s*Shopee Ads[^·]*/gi, '')
              .replace(/\s*·\s*Finance:[^·]*/gi, '')
              .replace(/\s*·\s*Escrow Aktual:[^·]*/gi, '')
              .replace(/^Sync (Finance|Escrow)[^|]*/gi, 'Sinkronisasi berhasil')
              .trim()
          : rawNote;
        return {
          ...s,
          last_sync_note: typeof s.last_sync_note === 'string' ? cleaned : s.last_sync_note,
        };
      }
    );
    return NextResponse.json(
      { ...payload.body, stores: cleanStores },
      { status: payload.status }
    );
  }

  return NextResponse.json(payload.body, { status: payload.status });
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const storeName = String(body.store_name || '').trim();
  const channel = String(body.channel || '').trim().toLowerCase() as OmnichannelChannel;

  if (!storeName) {
    return NextResponse.json({ ok: false, error: 'Nama toko wajib diisi.' }, { status: 400 });
  }
  if (!VALID_CHANNELS.includes(channel)) {
    return NextResponse.json({ ok: false, error: 'Channel tidak valid.' }, { status: 400 });
  }

  const modeRaw = String(body.mode || 'manual').toLowerCase();
  const mode = modeRaw === 'live' || modeRaw === 'sandbox' ? modeRaw : 'manual';
  const safetyBuffer = Math.max(0, Math.floor(Number(body.safety_stock_buffer ?? 2) || 0));
  const allocationPct = Math.min(
    100,
    Math.max(0, Math.floor(Number(body.stock_allocation_pct ?? 100) || 0))
  );
  const maxStockCap =
    body.max_stock_cap !== undefined && body.max_stock_cap !== null && String(body.max_stock_cap).trim() !== ''
      ? Math.max(0, Math.floor(Number(body.max_stock_cap)))
      : null;

  const insertPayload = {
    store_name: storeName,
    channel,
    shop_id: String(body.shop_id || '').trim() || null,
    owner_entity_name: String(body.owner_entity_name || '').trim() || null,
    nib_number: String(body.nib_number || '').trim() || null,
    mode,
    status: 'disconnected',
    partner_id: String(body.partner_id || '').trim() || null,
    app_key: String(body.app_key || '').trim() || null,
    app_secret: String(body.app_secret || '').trim() || null,
    auto_sync_orders: body.auto_sync_orders !== false,
    auto_sync_stock: Boolean(body.auto_sync_stock),
    safety_stock_buffer: safetyBuffer,
    stock_allocation_pct: allocationPct,
    max_stock_cap: maxStockCap,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('marketplace_stores')
    .insert(insertPayload)
    .select('*')
    .single();

  if (error) {
    if (isMissingTableError(error)) {
      return NextResponse.json(
        {
          ok: false,
          migration_required: true,
          error: 'Tabel Omnichannel belum dibuat. Jalankan migration_omnichannel_v4.sql di Supabase SQL Editor terlebih dahulu.',
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'integrasi',
    action: 'create_store',
    target_id: data.id,
    summary: `Menambahkan toko omnichannel "${storeName}" (${channel.toUpperCase()}, mode ${mode})`,
  });

  invalidateServerCache('integrasi:stores');
  invalidateServerCache('webhook:');

  return NextResponse.json({
    ok: true,
    store: sanitizeStoreForClient(data as MarketplaceStoreRecord),
  });
}

export async function PATCH(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(body.id || '').trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'ID toko wajib diisi.' }, { status: 400 });
  }

  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (body.store_name !== undefined) patch.store_name = String(body.store_name).trim();
  if (body.channel !== undefined && VALID_CHANNELS.includes(String(body.channel) as OmnichannelChannel)) {
    patch.channel = String(body.channel);
  }
  if (body.shop_id !== undefined) patch.shop_id = String(body.shop_id || '').trim() || null;
  if (body.owner_entity_name !== undefined) {
    patch.owner_entity_name = String(body.owner_entity_name || '').trim() || null;
  }
  if (body.nib_number !== undefined) patch.nib_number = String(body.nib_number || '').trim() || null;
  if (body.mode === 'manual' || body.mode === 'sandbox' || body.mode === 'live') {
    patch.mode = body.mode;
  }
  if (body.partner_id !== undefined) patch.partner_id = String(body.partner_id || '').trim() || null;
  if (body.app_key !== undefined) patch.app_key = String(body.app_key || '').trim() || null;
  // Hanya timpa app_secret jika user mengetik nilai baru (tidak kosong)
  if (typeof body.app_secret === 'string' && body.app_secret.trim().length > 0) {
    patch.app_secret = body.app_secret.trim();
  }
  if (body.auto_sync_orders !== undefined) patch.auto_sync_orders = Boolean(body.auto_sync_orders);
  if (body.auto_sync_stock !== undefined) patch.auto_sync_stock = Boolean(body.auto_sync_stock);
  if (body.safety_stock_buffer !== undefined) {
    patch.safety_stock_buffer = Math.max(0, Math.floor(Number(body.safety_stock_buffer) || 0));
  }
  if (body.stock_allocation_pct !== undefined) {
    patch.stock_allocation_pct = Math.min(
      100,
      Math.max(0, Math.floor(Number(body.stock_allocation_pct) || 0))
    );
  }
  if (body.max_stock_cap !== undefined) {
    patch.max_stock_cap =
      body.max_stock_cap === null || String(body.max_stock_cap).trim() === ''
        ? null
        : Math.max(0, Math.floor(Number(body.max_stock_cap) || 0));
  }

  const { data, error } = await supabase
    .from('marketplace_stores')
    .update(patch)
    .eq('id', id)
    .select('*')
    .single();

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'integrasi',
    action: 'update_store',
    target_id: id,
    summary: `Memperbarui konfigurasi toko "${data.store_name}" (${String(data.channel).toUpperCase()})`,
  });

  invalidateServerCache('integrasi:stores');
  invalidateServerCache('webhook:');

  return NextResponse.json({
    ok: true,
    store: sanitizeStoreForClient(data as MarketplaceStoreRecord),
  });
}

export async function DELETE(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;
  if (user.role !== 'owner') {
    return NextResponse.json(
      { ok: false, error: 'Hanya Owner yang dapat menghapus koneksi toko.' },
      { status: 403 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const id = req.nextUrl.searchParams.get('id')?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'Parameter id wajib diisi.' }, { status: 400 });
  }

  const { error } = await supabase.from('marketplace_stores').delete().eq('id', id);
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'integrasi',
    action: 'delete_store',
    target_id: id,
    summary: `Menghapus toko omnichannel ID ${id}`,
  });

  invalidateServerCache('integrasi:stores');
  invalidateServerCache('webhook:');

  return NextResponse.json({ ok: true });
}
