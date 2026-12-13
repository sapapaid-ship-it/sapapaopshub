import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  MarketplaceStoreRecord,
  verifyTikTokWebhookSignature,
} from '@/lib/marketplace-connectors';

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get('authorization') || req.headers.get('x-tts-signature') || '';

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
  const eventType = payload.type !== undefined ? String(payload.type) : 'unknown';

  let matchedStore: MarketplaceStoreRecord | null = null;
  if (shopId) {
    const { data } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'tiktok')
      .eq('shop_id', shopId)
      .maybeSingle();
    matchedStore = (data as MarketplaceStoreRecord | null) ?? null;
  }

  if (matchedStore?.app_key && matchedStore?.app_secret) {
    const valid = verifyTikTokWebhookSignature({
      appKey: matchedStore.app_key,
      appSecret: matchedStore.app_secret,
      rawBody,
      receivedSignature: signature,
    });
    if (!valid) {
      return NextResponse.json(
        { ok: false, error: 'Invalid TikTok Shop webhook HMAC signature' },
        { status: 401 }
      );
    }
  } else if (process.env.TIKTOK_APP_KEY && process.env.TIKTOK_APP_SECRET && signature) {
    const valid = verifyTikTokWebhookSignature({
      appKey: process.env.TIKTOK_APP_KEY,
      appSecret: process.env.TIKTOK_APP_SECRET,
      rawBody,
      receivedSignature: signature,
    });
    if (!valid) {
      return NextResponse.json(
        { ok: false, error: 'Invalid TikTok Shop webhook HMAC signature' },
        { status: 401 }
      );
    }
  } else {
    return NextResponse.json(
      { ok: false, error: 'TikTok Shop store/app credentials belum terkonfigurasi.' },
      { status: 401 }
    );
  }

  try {
    await supabase.from('marketplace_sync_logs').insert({
      store_id: matchedStore?.id ?? null,
      store_name: matchedStore?.store_name ?? (shopId ? `TikTok #${shopId}` : 'TikTok Shop'),
      channel: 'tiktok',
      sync_type: 'webhook',
      direction: 'inbound',
      status: 'success',
      items_processed: 1,
      message: `Webhook TikTok Shop diterima (event type: ${eventType})`,
      payload,
    });
  } catch {
    // Kembalikan 200 OK agar TikTok tidak mengulang push terus-menerus
  }

  return NextResponse.json({ ok: true, received: true });
}
