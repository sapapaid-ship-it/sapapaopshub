import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  MarketplaceStoreRecord,
  verifyShopeeWebhookSignature,
} from '@/lib/marketplace-connectors';

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get('authorization') || '';

  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(rawBody || '{}') as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, received: true });
  }

  const shopId = payload.shop_id ? String(payload.shop_id) : null;
  const eventCode = payload.code !== undefined ? String(payload.code) : 'unknown';

  // Cocokkan store Shopee berdasarkan shop_id untuk verifikasi HMAC signature
  let matchedStore: MarketplaceStoreRecord | null = null;
  if (shopId) {
    const { data } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'shopee')
      .eq('shop_id', shopId)
      .maybeSingle();
    matchedStore = (data as MarketplaceStoreRecord | null) ?? null;
  }

  if (matchedStore?.app_secret) {
    const valid = verifyShopeeWebhookSignature({
      webhookUrl: req.nextUrl.toString(),
      rawBody,
      partnerKey: matchedStore.app_secret,
      receivedSignature: signature,
    });
    if (!valid) {
      return NextResponse.json(
        { ok: false, error: 'Invalid Shopee webhook HMAC signature' },
        { status: 401 }
      );
    }
  } else if (process.env.SHOPEE_PARTNER_KEY && signature) {
    const valid = verifyShopeeWebhookSignature({
      webhookUrl: req.nextUrl.toString(),
      rawBody,
      partnerKey: process.env.SHOPEE_PARTNER_KEY,
      receivedSignature: signature,
    });
    if (!valid) {
      return NextResponse.json(
        { ok: false, error: 'Invalid Shopee webhook HMAC signature' },
        { status: 401 }
      );
    }
  } else {
    // Tolak webhook tak terverifikasi bila tidak ada toko/key yang cocok
    return NextResponse.json(
      { ok: false, error: 'Shopee store/partner key belum terkonfigurasi.' },
      { status: 401 }
    );
  }

  try {
    await supabase.from('marketplace_sync_logs').insert({
      store_id: matchedStore?.id ?? null,
      store_name: matchedStore?.store_name ?? (shopId ? `Shopee #${shopId}` : 'Shopee'),
      channel: 'shopee',
      sync_type: 'webhook',
      direction: 'inbound',
      status: 'success',
      items_processed: 1,
      message: `Webhook Shopee diterima (event code: ${eventCode})`,
      payload,
    });
  } catch {
    // Pastikan Shopee tetap menerima 200 OK agar tidak retry loop
  }

  return NextResponse.json({ ok: true, received: true });
}
