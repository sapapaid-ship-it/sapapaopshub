import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import {
  fetchShopeeComments,
  fetchShopeeConversations,
  fetchShopeeMessages,
  fetchTikTokConversations,
  fetchTikTokMessages,
  markShopeeConversationRead,
  MarketplaceStoreRecord,
  replyShopeeComment,
  sendShopeeChatMessage,
  sendTikTokChatMessage,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';
import { logActivity } from '@/lib/activity-logger';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function toIso(secOrNano: unknown): string {
  const n = Number(secOrNano || 0);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  if (n > 1e15) return new Date(Math.floor(n / 1e6)).toISOString();
  if (n > 1e12) return new Date(n).toISOString();
  return new Date(n * 1000).toISOString();
}

function canReplyChat(role: string): boolean {
  if (role === 'owner' || role === 'admin_toko' || role === 'admin_cs' || role === 'admin_gudang') {
    return true;
  }
  // Role custom buatan owner yang sudah lolos requirePermission('crm') tetap boleh balas chat,
  // sedangkan role bawaan non-operasional (viewer, admin_keuangan, staff_packing) tetap Read-Only.
  return !['viewer', 'admin_keuangan', 'staff_packing'].includes(role);
}

function formatShopeePreviewLabel(messageType: string, contentObj: Record<string, unknown>): string {
  if (typeof contentObj.text === 'string' && contentObj.text.trim()) {
    return contentObj.text.trim();
  }
  const t = (messageType || '').toLowerCase();
  if (t === 'image' || t === 'image_with_text') return '📷 [Foto / Gambar]';
  if (t === 'video') return '🎬 [Video]';
  if (t === 'sticker') return '😊 [Stiker]';
  if (t === 'product' || t === 'item') {
    return contentObj.item_id ? `📦 [Tanya Produk #${String(contentObj.item_id)}]` : '📦 [Tanya Produk]';
  }
  if (t === 'order') {
    return contentObj.order_sn ? `🧾 [Pesanan #${String(contentObj.order_sn)}]` : '🧾 [Info Pesanan]';
  }
  if (t === 'voucher') {
    return contentObj.voucher_code ? `🎟️ [Voucher ${String(contentObj.voucher_code)}]` : '🎟️ [Voucher Toko]';
  }
  if (t === 'extended_markdown' || t === 'notification') return '🔔 [Notifikasi / Pesan Otomatis]';
  if (t === 'faq_liveagent_prompt') return '🤖 [FAQ / Minta Hubungkan CS]';
  if (t === 'bundle_message') return '💬 [Rangkaian Pesan]';
  if (t === 'offer') return '🏷️ [Penawaran Harga]';
  return t ? `[${t}]` : '(Pesan)';
}

function parseTikTokMessageContent(rawContent: unknown, fallbackType?: unknown): { text: string; imageUrl: string | null } {
  const raw = String(rawContent || '');
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const img =
      typeof parsed.url === 'string' && String(fallbackType || '').toUpperCase().includes('IMAGE')
        ? parsed.url
        : typeof parsed.image_url === 'string'
          ? parsed.image_url
          : null;
    const text = String(parsed.content || parsed.text || parsed.url || raw || `[${String(fallbackType || 'pesan')}]`);
    return { text, imageUrl: img };
  } catch {
    return { text: raw || `[${String(fallbackType || 'pesan')}]`, imageUrl: null };
  }
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('crm');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      can_act: canReplyChat(auth.user.role),
      shopee_store_id: null,
      conversations: [],
      reviews: [],
      warnings: [],
      tiktok_cs_scope_missing: false,
    });
  }

  const sp = req.nextUrl.searchParams;
  const conversationId = sp.get('conversation_id')?.trim() || '';
  const storeIdParam = sp.get('store_id')?.trim() || '';
  const forceRefresh = sp.get('refresh') === '1';

  // Load messages for a single conversation (Shopee or TikTok) — cached 12s agar pindah-pindah chat instan!
  if (conversationId && storeIdParam) {
    const msgCacheKey = `chat-ulasan:msg:${storeIdParam}:${conversationId}`;
    if (forceRefresh) invalidateServerCache(msgCacheKey);

    const msgResult = await getOrComputeCached(msgCacheKey, 12_000, async () => {
      const { data: rawStore } = await supabase
        .from('marketplace_stores')
        .select('*')
        .eq('id', storeIdParam)
        .in('channel', ['shopee', 'tiktok'])
        .maybeSingle();
      if (!rawStore) return { status: 404, body: { ok: false, error: 'Toko tidak ditemukan.' } };

      const storeRec = rawStore as MarketplaceStoreRecord;
      if (storeRec.channel === 'tiktok') {
        const fresh = await ensureFreshTikTokStore(supabase, storeRec);
        if (!fresh.ok || !fresh.store) {
          return { status: 400, body: { ok: false, error: fresh.error || 'Token TikTok gagal refresh.' } };
        }
        // Gunakan pageSize 10 (1 single round-trip TikTok CS API <400ms, bebas latency pagination serial!)
        const mRes = await fetchTikTokMessages({ store: fresh.store, conversationId, pageSize: 10 });
        if (!mRes.ok) return { status: 400, body: { ok: false, error: mRes.error } };
        const messages = mRes.messages
          .map((m) => {
            const sender = (m.sender as Record<string, unknown> | undefined) || {};
            const roleUp = String(sender.role || '').toUpperCase();
            const parsed = parseTikTokMessageContent(m.content, m.type);
            return {
              message_id: String(m.id || ''),
              from_shop_id: 0,
              from_id: 0,
              is_seller:
                roleUp === 'SHOP' ||
                roleUp === 'SELLER' ||
                roleUp === 'CUSTOMER_SERVICE' ||
                roleUp === 'ROBOT',
              message_type: String(m.type || 'text').toLowerCase(),
              text: parsed.text,
              image_url: parsed.imageUrl,
              link_url: null as string | null,
              created_at: toIso(m.create_time),
            };
          })
          .reverse();
        return { status: 200, body: { ok: true, conversation_id: conversationId, messages } };
      }

      const fresh = await ensureFreshShopeeStore(supabase, storeRec);
      if (!fresh.ok || !fresh.store) {
        return { status: 400, body: { ok: false, error: fresh.error || 'Token gagal refresh.' } };
      }
      const mRes = await fetchShopeeMessages({ store: fresh.store, conversationId, pageSize: 25 });
      if (!mRes.ok) return { status: 400, body: { ok: false, error: mRes.error } };
      const messages = mRes.messages
        .map((m) => {
          const contentObj = (m.content as Record<string, unknown> | undefined) || {};
          const msgType = String(m.message_type || 'text').toLowerCase();
          const isImageType = msgType === 'image' || msgType === 'image_with_text' || msgType === 'sticker';
          const rawUrl =
            typeof contentObj.image_url === 'string' && contentObj.image_url.trim()
              ? contentObj.image_url.trim()
              : typeof contentObj.url === 'string' && contentObj.url.trim()
                ? contentObj.url.trim()
                : typeof contentObj.thumb_url === 'string' && contentObj.thumb_url.trim()
                  ? contentObj.thumb_url.trim()
                  : null;
          const imgUrl =
            rawUrl && (isImageType || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(rawUrl))
              ? rawUrl
              : null;
          const linkUrl =
            (msgType === 'item' || msgType === 'product') && contentObj.item_id
              ? `https://shopee.co.id/product/${String(contentObj.shop_id || fresh.store!.shop_id)}/${String(contentObj.item_id)}`
              : !imgUrl && rawUrl && /^https?:\/\//i.test(rawUrl)
                ? rawUrl
                : null;
          const text = formatShopeePreviewLabel(msgType, contentObj);
          return {
            message_id: String(m.message_id || ''),
            from_shop_id: Number(m.from_shop_id || 0),
            from_id: Number(m.from_id || 0),
            is_seller: String(m.from_shop_id || '') === String(fresh.store!.shop_id),
            message_type: msgType,
            text,
            image_url: imgUrl,
            link_url: linkUrl,
            created_at: toIso(m.created_timestamp),
          };
        })
        .reverse();
      return { status: 200, body: { ok: true, conversation_id: conversationId, messages } };
    });

    return NextResponse.json(msgResult.body, {
      status: msgResult.status,
      headers: { 'Cache-Control': 'private, max-age=5, stale-while-revalidate=15' },
    });
  }

  if (forceRefresh) invalidateServerCache('chat-ulasan:inbox');

  const inboxData = await getOrComputeCached('chat-ulasan:inbox:v1', 25_000, async () => {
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
    const warnings: string[] = [];

    await Promise.all(
      stores.map(async (rawStore) => {
        try {
          if (rawStore.channel === 'shopee') {
            const fresh = await ensureFreshShopeeStore(supabase, rawStore);
            if (!fresh.ok || !fresh.store) {
              warnings.push(`Shopee (${rawStore.store_name}): ${fresh.error || 'Token gagal di-refresh.'}`);
              return;
            }
            const store = fresh.store;
            if (!shopeeStoreId) shopeeStoreId = store.id;
            const [convAllRes, convUnreadRes, revRes] = await Promise.all([
              fetchShopeeConversations({ store, type: 'all', direction: 'older', pageSize: 40 }),
              fetchShopeeConversations({ store, type: 'unread', direction: 'older', pageSize: 30 }),
              fetchShopeeComments({ store, pageSize: 60 }),
            ]);
            if (!convAllRes.ok && !convUnreadRes.ok) {
              warnings.push(`Chat Shopee (${store.store_name}): ${convAllRes.error || convUnreadRes.error || 'Gagal memuat inbox.'}`);
            }
            const seenConvIds = new Set<string>();
            const mergedShopeeConvs = [...convUnreadRes.conversations, ...convAllRes.conversations];
            for (const c of mergedShopeeConvs) {
              const cid = String(c.conversation_id || '');
              if (!cid || seenConvIds.has(cid)) continue;
              seenConvIds.add(cid);
              const latestContent = (c.latest_message_content as Record<string, unknown> | undefined) || {};
              conversations.push({
                channel: 'shopee',
                store_id: store.id,
                store_name: store.store_name,
                conversation_id: cid,
                to_id: Number(c.to_id || 0),
                buyer_name: String(c.to_name || 'Pembeli Shopee'),
                buyer_avatar: c.to_avatar ? String(c.to_avatar) : null,
                unread_count: Number(c.unread_count || 0),
                last_message_text: formatShopeePreviewLabel(String(c.latest_message_type || ''), latestContent),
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
            // 1 request (20 percakapan terbaru) agar inbox super cepat <500ms tanpa 2-3x roundtrip serial!
            const ttConv = await fetchTikTokConversations({ store: fresh.store, pageSize: 20 });
            if (ttConv.scope_missing) {
              tiktokCsScopeMissing = true;
            } else if (ttConv.ok) {
              for (const tc of ttConv.conversations) {
                const latestMsg = tc.latest_message as { content?: string; type?: string; create_time?: number } | undefined;
                const parsedLatest = parseTikTokMessageContent(latestMsg?.content, latestMsg?.type);
                const participants = Array.isArray(tc.participants)
                  ? (tc.participants as Array<{ nickname?: string; role?: string; avatar?: string }>)
                  : [];
                const buyerPart =
                  participants.find((p) => String(p.role || '').toUpperCase() === 'BUYER') ||
                  participants.find((p) => String(p.role || '').toUpperCase() !== 'SHOP') ||
                  participants[0];
                conversations.push({
                  channel: 'tiktok',
                  store_id: rawStore.id,
                  store_name: rawStore.store_name,
                  conversation_id: String(tc.id || ''),
                  to_id: 0,
                  buyer_name: String(buyerPart?.nickname || 'Pembeli TikTok'),
                  buyer_avatar: buyerPart?.avatar ? String(buyerPart.avatar) : null,
                  unread_count: Number(tc.unread_count || 0),
                  last_message_text: parsedLatest.text || '(Pesan TikTok)',
                  last_message_at: toIso(latestMsg?.create_time || tc.create_time),
                });
              }
            } else if (ttConv.error) {
              warnings.push(`Chat TikTok (${rawStore.store_name}): ${ttConv.error}`);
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

    return {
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
      warnings,
      tiktok_cs_scope_missing: tiktokCsScopeMissing,
    };
  });

  return NextResponse.json(
    {
      ok: true,
      can_act: canReplyChat(auth.user.role),
      ...inboxData,
    },
    { headers: { 'Cache-Control': 'private, max-age=10, stale-while-revalidate=30' } }
  );
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_toko', 'admin_cs', 'admin_gudang'], 'crm');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'send_chat' | 'reply_review';
    store_id?: string;
    channel?: 'shopee' | 'tiktok';
    conversation_id?: string;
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
    .in('channel', ['shopee', 'tiktok'])
    .maybeSingle();
  if (!rawStore) return NextResponse.json({ ok: false, error: 'Toko tidak ditemukan.' }, { status: 404 });

  const storeRec = rawStore as MarketplaceStoreRecord;

  if (body.action === 'send_chat' && storeRec.channel === 'tiktok') {
    if (!body.conversation_id) {
      return NextResponse.json({ ok: false, error: 'Parameter conversation_id TikTok wajib diisi.' }, { status: 400 });
    }
    const freshTt = await ensureFreshTikTokStore(supabase, storeRec);
    if (!freshTt.ok || !freshTt.store) {
      return NextResponse.json({ ok: false, error: freshTt.error || 'Token TikTok gagal di-refresh.' }, { status: 400 });
    }
    const res = await sendTikTokChatMessage({
      store: freshTt.store,
      conversationId: body.conversation_id,
      text: body.text.trim(),
    });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    invalidateServerCache('chat-ulasan:');
    await logActivity(auth.user, {
      module: 'crm',
      action: 'SEND_TIKTOK_CHAT',
      target_id: body.conversation_id,
      summary: `Kirim balasan chat TikTok pada percakapan #${body.conversation_id}`,
    });
    return NextResponse.json({ ok: true, message_id: res.message_id, message: 'Pesan berhasil terkirim ke pembeli TikTok Shop!' });
  }

  const fresh = await ensureFreshShopeeStore(supabase, storeRec);
  if (!fresh.ok || !fresh.store) {
    return NextResponse.json({ ok: false, error: fresh.error || 'Token Shopee gagal di-refresh.' }, { status: 400 });
  }

  if (body.action === 'send_chat' && body.to_id) {
    const res = await sendShopeeChatMessage({ store: fresh.store, toId: Number(body.to_id), text: body.text.trim() });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    invalidateServerCache('chat-ulasan:');
    if (body.conversation_id && res.message_id) {
      await markShopeeConversationRead({
        store: fresh.store,
        conversationId: body.conversation_id,
        lastReadMessageId: res.message_id,
      });
    }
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
