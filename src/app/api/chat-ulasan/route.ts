import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import {
  fetchShopeeComments,
  fetchShopeeConversations,
  fetchShopeeMessages,
  fetchTikTokConversations,
  MarketplaceStoreRecord,
  replyShopeeComment,
  sendShopeeChatMessage,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';
import { logActivity } from '@/lib/activity-logger';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function toIso(secOrNano: unknown): string {
  const n = Number(secOrNano || 0);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  if (n > 1e15) return new Date(Math.floor(n / 1e6)).toISOString();
  if (n > 1e12) return new Date(n).toISOString();
  return new Date(n * 1000).toISOString();
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('crm');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      can_act: auth.user.role === 'owner' || auth.user.role === 'admin_toko' || auth.user.role === 'admin_cs',
      shopee_store_id: null,
      conversations: [],
      reviews: [],
      tiktok_cs_scope_missing: false,
    });
  }

  const sp = req.nextUrl.searchParams;
  const conversationId = sp.get('conversation_id')?.trim() || '';
  const storeIdParam = sp.get('store_id')?.trim() || '';

  // Load messages for a single Shopee conversation
  if (conversationId && storeIdParam) {
    const { data: rawStore } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('id', storeIdParam)
      .eq('channel', 'shopee')
      .maybeSingle();
    if (!rawStore) return NextResponse.json({ ok: false, error: 'Toko tidak ditemukan.' }, { status: 404 });
    const fresh = await ensureFreshShopeeStore(supabase, rawStore as MarketplaceStoreRecord);
    if (!fresh.ok || !fresh.store) return NextResponse.json({ ok: false, error: fresh.error || 'Token gagal refresh.' }, { status: 400 });
    const mRes = await fetchShopeeMessages({ store: fresh.store, conversationId, pageSize: 30 });
    if (!mRes.ok) return NextResponse.json({ ok: false, error: mRes.error }, { status: 400 });
    const messages = mRes.messages
      .map((m) => {
        const contentObj = (m.content as Record<string, unknown> | undefined) || {};
        const text =
          typeof contentObj.text === 'string'
            ? contentObj.text
            : typeof contentObj.url === 'string'
              ? `[Media] ${contentObj.url}`
              : `[${String(m.message_type || 'pesan')}]`;
        return {
          message_id: String(m.message_id || ''),
          from_shop_id: Number(m.from_shop_id || 0),
          from_id: Number(m.from_id || 0),
          is_seller: String(m.from_shop_id || '') === String(fresh.store!.shop_id),
          message_type: String(m.message_type || 'text'),
          text,
          created_at: toIso(m.created_timestamp),
        };
      })
      .reverse();
    return NextResponse.json({ ok: true, conversation_id: conversationId, messages });
  }

  const { data: rawStores } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('status', 'connected')
    .in('channel', ['shopee', 'tiktok']);
  const stores = (rawStores ?? []) as MarketplaceStoreRecord[];

  let shopeeStoreId: string | null = null;
  const conversations: Array<{
    channel: 'shopee' | 'tiktok';
    store_id: string;
    store_name: string;
    conversation_id: string;
    to_id: number;
    buyer_name: string;
    buyer_avatar: string | null;
    unread_count: number;
    last_message_text: string;
    last_message_at: string;
  }> = [];

  const reviews: Array<{
    channel: 'shopee';
    store_id: string;
    store_name: string;
    comment_id: number;
    order_sn: string;
    item_id: number;
    buyer_username: string;
    rating_star: number;
    comment: string;
    reply_text: string | null;
    create_time: string;
  }> = [];

  let tiktokCsScopeMissing = false;

  await Promise.all(
    stores.map(async (rawStore) => {
      try {
        if (rawStore.channel === 'shopee') {
          const fresh = await ensureFreshShopeeStore(supabase, rawStore);
          if (!fresh.ok || !fresh.store) return;
          const store = fresh.store;
          if (!shopeeStoreId) shopeeStoreId = store.id;
          const [convRes, revRes] = await Promise.all([
            fetchShopeeConversations({ store, type: 'all', pageSize: 50 }),
            fetchShopeeComments({ store, pageSize: 100 }),
          ]);
          for (const c of convRes.conversations) {
            const latestContent = (c.latest_message_content as Record<string, unknown> | undefined) || {};
            conversations.push({
              channel: 'shopee',
              store_id: store.id,
              store_name: store.store_name,
              conversation_id: String(c.conversation_id || ''),
              to_id: Number(c.to_id || 0),
              buyer_name: String(c.to_name || 'Pembeli Shopee'),
              buyer_avatar: c.to_avatar ? String(c.to_avatar) : null,
              unread_count: Number(c.unread_count || 0),
              last_message_text: String(
                latestContent.text ||
                  (c.latest_message_type ? `[${String(c.latest_message_type)}]` : '(Pesan)')
              ),
              last_message_at: toIso(c.last_message_timestamp),
            });
          }
          for (const r of revRes.comments) {
            const replyObj = (r.comment_reply as Record<string, unknown> | undefined) || null;
            reviews.push({
              channel: 'shopee',
              store_id: store.id,
              store_name: store.store_name,
              comment_id: Number(r.comment_id || 0),
              order_sn: String(r.order_sn || '-'),
              item_id: Number(r.item_id || 0),
              buyer_username: String(r.buyer_username || 'Pembeli'),
              rating_star: Number(r.rating_star || 5),
              comment: String(r.comment || ''),
              reply_text: replyObj?.reply ? String(replyObj.reply) : null,
              create_time: toIso(r.create_time),
            });
          }
        } else if (rawStore.channel === 'tiktok') {
          const fresh = await ensureFreshTikTokStore(supabase, rawStore);
          if (!fresh.ok || !fresh.store) return;
          const ttConv = await fetchTikTokConversations({ store: fresh.store, pageSize: 20 });
          if (ttConv.scope_missing) {
            tiktokCsScopeMissing = true;
          } else if (ttConv.ok) {
            for (const tc of ttConv.conversations) {
              conversations.push({
                channel: 'tiktok',
                store_id: rawStore.id,
                store_name: rawStore.store_name,
                conversation_id: String(tc.id || ''),
                to_id: 0,
                buyer_name: String((tc.participants as Array<{ nickname?: string }> | undefined)?.[0]?.nickname || 'Pembeli TikTok'),
                buyer_avatar: null,
                unread_count: Number(tc.unread_count || 0),
                last_message_text: String((tc.latest_message as { content?: string } | undefined)?.content || '(Pesan TikTok)'),
                last_message_at: toIso((tc.latest_message as { create_time?: number } | undefined)?.create_time),
              });
            }
          }
        }
      } catch {
        // Isolasi error per toko agar toko lain tetap tampil normal
      }
    })
  );

  conversations.sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at));
  reviews.sort((a, b) => Date.parse(b.create_time) - Date.parse(a.create_time));

  const lowStarCount = reviews.filter((r) => r.rating_star <= 3).length;
  const unrepliedCount = reviews.filter((r) => !r.reply_text).length;
  const unreadChatCount = conversations.reduce((s, c) => s + c.unread_count, 0);
  const avgRating =
    reviews.length > 0
      ? Number((reviews.reduce((s, r) => s + r.rating_star, 0) / reviews.length).toFixed(2))
      : 0;

  return NextResponse.json({
    ok: true,
    can_act: auth.user.role === 'owner' || auth.user.role === 'admin_toko',
    shopee_store_id: shopeeStoreId,
    summary: {
      total_conversations: conversations.length,
      unread_chats: unreadChatCount,
      total_reviews: reviews.length,
      low_star_reviews: lowStarCount,
      unreplied_reviews: unrepliedCount,
      avg_rating: avgRating,
    },
    conversations,
    reviews,
    tiktok_cs_scope_missing: tiktokCsScopeMissing,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_toko', 'admin_cs'], 'crm');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'send_chat' | 'reply_review';
    store_id?: string;
    to_id?: number;
    comment_id?: number;
    text?: string;
  };

  if (!body.action || !body.store_id || !body.text?.trim()) {
    return NextResponse.json({ ok: false, error: 'Parameter action, store_id, dan text wajib diisi.' }, { status: 400 });
  }

  const { data: rawStore } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('id', body.store_id)
    .eq('channel', 'shopee')
    .maybeSingle();
  if (!rawStore) return NextResponse.json({ ok: false, error: 'Toko tidak ditemukan.' }, { status: 404 });

  const fresh = await ensureFreshShopeeStore(supabase, rawStore as MarketplaceStoreRecord);
  if (!fresh.ok || !fresh.store) {
    return NextResponse.json({ ok: false, error: fresh.error || 'Token Shopee gagal di-refresh.' }, { status: 400 });
  }

  if (body.action === 'send_chat' && body.to_id) {
    const res = await sendShopeeChatMessage({ store: fresh.store, toId: Number(body.to_id), text: body.text.trim() });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    await logActivity(auth.user, {
      module: 'crm',
      action: 'SEND_SHOPEE_CHAT',
      target_id: String(body.to_id),
      summary: `Kirim balasan chat Shopee ke buyer #${body.to_id}`,
    });
    return NextResponse.json({ ok: true, message_id: res.message_id, message: 'Pesan berhasil terkirim ke pembeli Shopee!' });
  }

  if (body.action === 'reply_review' && body.comment_id) {
    const res = await replyShopeeComment({
      store: fresh.store,
      commentId: Number(body.comment_id),
      replyText: body.text.trim(),
    });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    await logActivity(auth.user, {
      module: 'crm',
      action: 'REPLY_SHOPEE_REVIEW',
      target_id: String(body.comment_id),
      summary: `Balas ulasan Shopee #${body.comment_id}`,
    });
    return NextResponse.json({ ok: true, message: 'Balasan ulasan berhasil dipublikasikan di Shopee!' });
  }

  return NextResponse.json({ ok: false, error: 'Aksi CS tidak valid.' }, { status: 400 });
}
