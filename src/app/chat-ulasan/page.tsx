'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Star,
  RefreshCw,
  Send,
  CheckCircle2,
  Info,
  User,
  Search,
  X,
  AlertCircle,
  MessageSquare,
} from 'lucide-react';
import { TENANT_CONFIG } from '@/lib/tenant-config';
import { getClientCache, setClientCache } from '@/lib/client-cache';

interface ConversationItem {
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
}

interface ChatMessage {
  message_id: string;
  is_seller: boolean;
  message_type: string;
  text: string;
  image_url?: string | null;
  link_url?: string | null;
  created_at: string;
}

interface ReviewItem {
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
}

interface CsPayload {
  ok: boolean;
  can_act: boolean;
  summary: {
    total_conversations: number;
    unread_chats: number;
    total_reviews: number;
    low_star_reviews: number;
    unreplied_reviews: number;
    avg_rating: number;
  };
  conversations: ConversationItem[];
  reviews: ReviewItem[];
  warnings?: string[];
  tiktok_cs_scope_missing: boolean;
  error?: string;
}

const QUICK_REPLIES = [
  { label: 'Sapa Pembeli', text: `Halo Kak! Terima kasih sudah menghubungi ${TENANT_CONFIG.tenantName}. Ada yang bisa kami bantu?` },
  { label: 'Stok Ready', text: 'Halo Kak, stok masih ready ya! Silakan langsung diorder sebelum kehabisan.' },
  { label: 'Info Pengemasan', text: 'Halo Kak, pesanan sedang kami proses pengemasan hari ini ya. Mohon ditunggu update resinya.' },
  { label: 'Minta Unboxing', text: 'Mohon maaf atas ketidaknyamanannya ya Kak. Boleh kirimkan video unboxing agar segera kami bantu proses?' },
];

const QUICK_REVIEW_REPLIES = [
  { label: 'Apresiasi 5★', text: `Terima kasih banyak atas ulasan positifnya Kak! Semoga produknya awet dan nyaman dipakai. Ditunggu orderan berikutnya di ${TENANT_CONFIG.tenantName} ya!` },
  { label: 'Solusi Komplain', text: 'Mohon maaf atas kendala yang dialami Kak. Silakan hubungi kami via chat agar segera kami bantu solusinya dengan maksimal.' },
];

// Singleton Intl.DateTimeFormat — 100x lebih cepat dibanding `Date.toLocaleString({ timeZone })` di dalam loop!
const WIB_FMT = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Jakarta',
});

function fmtTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return WIB_FMT.format(d);
}

// Memoized Conversation Row — tidak ikut re-render saat user mengetik di kotak chat!
const ConversationRow = memo(function ConversationRow({
  conv,
  active,
  onSelect,
}: {
  conv: ConversationItem;
  active: boolean;
  onSelect: (c: ConversationItem) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(conv)}
      className={`cv-row flex w-full items-start gap-3 px-4 py-3 text-left transition-colors ${
        active
          ? 'bg-indigo-50/80 border-l-[3px] border-l-indigo-600'
          : 'hover:bg-slate-50 border-l-[3px] border-l-transparent'
      }`}
    >
      {conv.buyer_avatar ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={conv.buyer_avatar}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-9 w-9 shrink-0 rounded-full border border-slate-200 object-cover"
        />
      ) : (
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500">
          <User className="h-4 w-4" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                conv.channel === 'tiktok'
                  ? 'bg-slate-900 text-white'
                  : 'bg-orange-100 text-orange-800'
              }`}
            >
              {conv.channel === 'tiktok' ? 'TT' : 'SHP'}
            </span>
            <span className="truncate text-xs font-bold text-slate-900">{conv.buyer_name}</span>
          </div>
          {conv.unread_count > 0 && (
            <span className="rounded-full bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
              {conv.unread_count}
            </span>
          )}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-slate-500">{conv.last_message_text}</div>
        <div className="mt-1 text-[10px] text-slate-400">{fmtTime(conv.last_message_at)}</div>
      </div>
    </button>
  );
});

// Memoized Message Bubble List — terisolasi total dari state input teks sehingga mengetik 0ms lag!
const MessageBubbleList = memo(function MessageBubbleList({
  messages,
  msgLoading,
  scrollTrigger,
  smoothScroll,
}: {
  messages: ChatMessage[];
  msgLoading: boolean;
  scrollTrigger: number;
  smoothScroll: boolean;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: smoothScroll ? 'smooth' : 'auto' });
  }, [scrollTrigger, smoothScroll]);

  return (
    <div className="flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
      {msgLoading && messages.length === 0 ? (
        <div className="space-y-3 py-4">
          <div className="h-10 w-56 animate-pulse rounded-2xl bg-slate-200/70" />
          <div className="ml-auto h-10 w-64 animate-pulse rounded-2xl bg-indigo-100/80" />
          <div className="h-10 w-48 animate-pulse rounded-2xl bg-slate-200/70" />
        </div>
      ) : messages.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400">
          Belum ada pesan teks di percakapan ini.
        </div>
      ) : (
        messages.map((m) => (
          <div key={m.message_id} className={`flex ${m.is_seller ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[78%] rounded-2xl px-4 py-2.5 text-xs leading-relaxed shadow-2xs ${
                m.is_seller
                  ? 'rounded-br-sm bg-indigo-600 text-white'
                  : 'rounded-bl-sm border border-slate-200 bg-white text-slate-900'
              }`}
            >
              {m.image_url ? (
                <a href={m.image_url} target="_blank" rel="noreferrer" className="block">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={m.image_url}
                    alt={m.text}
                    loading="lazy"
                    decoding="async"
                    className="mb-1 max-h-48 rounded-lg object-contain"
                  />
                </a>
              ) : m.link_url ? (
                <a
                  href={m.link_url}
                  target="_blank"
                  rel="noreferrer"
                  className={`underline underline-offset-2 ${m.is_seller ? 'text-sky-100' : 'text-sky-700'}`}
                >
                  {m.text}
                </a>
              ) : (
                <div className="whitespace-pre-wrap break-words">{m.text}</div>
              )}
              <div className={`mt-1 text-[10px] ${m.is_seller ? 'text-white/75' : 'text-slate-400'}`}>
                {fmtTime(m.created_at)}
              </div>
            </div>
          </div>
        ))
      )}
      <div ref={endRef} />
    </div>
  );
});

// Isolated Chat Composer — mengetik huruf HANYA me-render input ini (0 re-render untuk 100+ item lain!)
const ChatComposer = memo(function ChatComposer({
  channel,
  sending,
  onSend,
}: {
  channel: 'shopee' | 'tiktok';
  sending: boolean;
  onSend: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  async function submit() {
    const trimmed = text.trim();
    if (sending || !trimmed) return;
    setText('');
    const ok = await onSend(trimmed);
    if (!ok) {
      setText(trimmed);
    }
    inputRef.current?.focus();
  }

  return (
    <div className="border-t border-slate-200 bg-white p-3.5">
      <div className="mb-2 flex flex-wrap gap-1.5">
        {QUICK_REPLIES.map((tpl) => (
          <button
            key={tpl.label}
            type="button"
            onClick={() => {
              setText(tpl.text);
              inputRef.current?.focus();
            }}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:border-indigo-400 hover:bg-indigo-50 hover:text-indigo-700"
          >
            {tpl.label}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder={`Ketik balasan ke pembeli ${channel === 'tiktok' ? 'TikTok Shop' : 'Shopee'}...`}
          className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={sending || !text.trim()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" /> {sending ? 'Mengirim…' : 'Kirim'}
        </button>
      </div>
    </div>
  );
});

const INBOX_CACHE_KEY = 'chat-ulasan:inbox:v1';

export default function ChatUlasanPage() {
  const [data, setData] = useState<CsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<'chat' | 'reviews'>('chat');
  const [convSearch, setConvSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<'all' | 'shopee' | 'tiktok'>('all');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [starFilter, setStarFilter] = useState<'all' | 'low' | 'unreplied'>('all');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [msgLoading, setMsgLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [scrollMeta, setScrollMeta] = useState({ seq: 0, smooth: false });

  const convReqSeqRef = useRef(0);
  const selectedConvRef = useRef<ConversationItem | null>(null);
  const threadCacheRef = useRef<Map<string, ChatMessage[]>>(new Map());
  const abortMsgRef = useRef<AbortController | null>(null);

  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<number | null>(null);

  useEffect(() => {
    selectedConvRef.current = selectedConv;
  }, [selectedConv]);

  const openConversation = useCallback(async (conv: ConversationItem, opts?: { force?: boolean; silent?: boolean }) => {
    const reqId = ++convReqSeqRef.current;
    const cacheKey = `${conv.store_id}:${conv.conversation_id}`;
    setSelectedConv(conv);

    // Tampilkan instan dari cache lokal jika pernah dibuka — 0ms zero flicker!
    const cachedMsgs = threadCacheRef.current.get(cacheKey);
    if (cachedMsgs) {
      setMessages(cachedMsgs);
      setScrollMeta((prev) => ({ seq: prev.seq + 1, smooth: false }));
      setMsgLoading(false);
    } else if (!opts?.silent) {
      setMessages([]);
      setMsgLoading(true);
    }

    abortMsgRef.current?.abort();
    const ctrl = new AbortController();
    abortMsgRef.current = ctrl;

    try {
      const qs = new URLSearchParams({
        conversation_id: conv.conversation_id,
        store_id: conv.store_id,
        ...(opts?.force ? { refresh: '1' } : {}),
      });
      const res = await fetch(`/api/chat-ulasan?${qs.toString()}`, {
        cache: 'no-store',
        signal: ctrl.signal,
      });
      const json = (await res.json()) as { ok: boolean; messages?: ChatMessage[]; error?: string };
      if (convReqSeqRef.current === reqId) {
        if (!res.ok || !json.ok) {
          if (!opts?.silent) {
            setToast({ type: 'err', text: json.error || 'Gagal memuat riwayat pesan.' });
          }
        } else {
          const freshMsgs = json.messages ?? [];
          threadCacheRef.current.set(cacheKey, freshMsgs);
          setMessages(freshMsgs);
          setScrollMeta((prev) => ({ seq: prev.seq + 1, smooth: Boolean(opts?.silent) }));
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    } finally {
      if (convReqSeqRef.current === reqId) {
        setMsgLoading(false);
      }
    }
  }, []);

  const loadAll = useCallback(async (force = false) => {
    if (!force) {
      const cached = getClientCache<CsPayload>(INBOX_CACHE_KEY, 90_000);
      if (cached && cached.ok) {
        setData(cached);
        setLoading(false);
        if (!selectedConvRef.current && cached.conversations?.length > 0) {
          const first = cached.conversations.find((c) => c.unread_count > 0) || cached.conversations[0];
          void openConversation(first);
        }
      } else {
        setLoading(true);
      }
    } else {
      setRefreshing(true);
    }

    try {
      const res = await fetch(force ? '/api/chat-ulasan?refresh=1' : '/api/chat-ulasan', { cache: 'no-store' });
      const json = (await res.json()) as CsPayload;
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal memuat inbox & ulasan.' });
      } else {
        setData(json);
        setClientCache(INBOX_CACHE_KEY, json);
        if (!selectedConvRef.current && json.conversations?.length > 0) {
          const firstUnread = json.conversations.find((c) => c.unread_count > 0) || json.conversations[0];
          void openConversation(firstUnread);
        }
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [openConversation]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  // Optimistic Send: 0ms tampil di bubble & preview kiri tanpa mereset layar!
  const handleSendChat = useCallback(async (trimmedText: string): Promise<boolean> => {
    const conv = selectedConvRef.current;
    if (!conv || !trimmedText) return false;
    setSending(true);
    setToast(null);

    const nowIso = new Date().toISOString();
    const optimisticId = `opt-${Date.now()}`;
    const optimisticMsg: ChatMessage = {
      message_id: optimisticId,
      is_seller: true,
      message_type: 'text',
      text: trimmedText,
      created_at: nowIso,
    };
    const cacheKey = `${conv.store_id}:${conv.conversation_id}`;

    setMessages((prev) => {
      const next = [...prev, optimisticMsg];
      threadCacheRef.current.set(cacheKey, next);
      return next;
    });
    setScrollMeta((prev) => ({ seq: prev.seq + 1, smooth: true }));

    // Update preview percakapan kiri secara instan tanpa full reload
    setData((prev) => {
      if (!prev) return prev;
      const updatedConvs = prev.conversations.map((c) =>
        c.conversation_id === conv.conversation_id
          ? { ...c, last_message_text: trimmedText, last_message_at: nowIso, unread_count: 0 }
          : c
      );
      updatedConvs.sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at));
      const nextData = {
        ...prev,
        conversations: updatedConvs,
        summary: {
          ...prev.summary,
          unread_chats: updatedConvs.reduce((s, c) => s + c.unread_count, 0),
        },
      };
      setClientCache(INBOX_CACHE_KEY, nextData);
      return nextData;
    });

    try {
      const res = await fetch('/api/chat-ulasan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_chat',
          store_id: conv.store_id,
          channel: conv.channel,
          conversation_id: conv.conversation_id,
          to_id: conv.to_id,
          text: trimmedText,
        }),
      });
      const json = (await res.json()) as { ok: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        // Rollback optimistic message jika gagal
        setMessages((prev) => {
          const next = prev.filter((m) => m.message_id !== optimisticId);
          threadCacheRef.current.set(cacheKey, next);
          return next;
        });
        setToast({ type: 'err', text: json.error || 'Gagal mengirim pesan.' });
        return false;
      }
      // Refresh senyap hanya thread aktif (tanpa reload seluruh inbox & ulasan!)
      void openConversation(conv, { force: true, silent: true });
      return true;
    } finally {
      setSending(false);
    }
  }, [openConversation]);

  async function handleReplyReview(rev: ReviewItem) {
    const text = (replyDrafts[rev.comment_id] || '').trim();
    if (!text) return;
    setReplyBusyId(rev.comment_id);
    setToast(null);
    try {
      const res = await fetch('/api/chat-ulasan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reply_review',
          store_id: rev.store_id,
          comment_id: rev.comment_id,
          text,
        }),
      });
      const json = (await res.json()) as { ok: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal membalas ulasan.' });
      } else {
        setToast({ type: 'ok', text: json.message || 'Balasan ulasan dipublikasikan!' });
        setData((prev) => {
          if (!prev) return prev;
          const nextReviews = prev.reviews.map((r) =>
            r.comment_id === rev.comment_id ? { ...r, reply_text: text } : r
          );
          const nextData = {
            ...prev,
            reviews: nextReviews,
            summary: {
              ...prev.summary,
              unreplied_reviews: nextReviews.filter((r) => !r.reply_text).length,
            },
          };
          setClientCache(INBOX_CACHE_KEY, nextData);
          return nextData;
        });
      }
    } finally {
      setReplyBusyId(null);
    }
  }

  const { shopeeCount, tiktokCount, filteredConversations } = useMemo(() => {
    const all = data?.conversations ?? [];
    let shp = 0;
    let tt = 0;
    for (const c of all) {
      if (c.channel === 'shopee') shp += 1;
      else if (c.channel === 'tiktok') tt += 1;
    }
    const q = convSearch.trim().toLowerCase();
    const list = all.filter((c) => {
      if (channelFilter !== 'all' && c.channel !== channelFilter) return false;
      if (onlyUnread && c.unread_count <= 0) return false;
      if (!q) return true;
      return c.buyer_name.toLowerCase().includes(q) || c.last_message_text.toLowerCase().includes(q);
    });
    return { shopeeCount: shp, tiktokCount: tt, filteredConversations: list };
  }, [data, convSearch, channelFilter, onlyUnread]);

  const filteredReviews = useMemo(() => {
    return (data?.reviews ?? []).filter((r) => {
      if (starFilter === 'low') return r.rating_star <= 3;
      if (starFilter === 'unreplied') return !r.reply_text;
      return true;
    });
  }, [data, starFilter]);

  const starDist = useMemo(() => {
    const counts = [0, 0, 0, 0, 0, 0];
    for (const r of data?.reviews ?? []) {
      const st = Math.min(5, Math.max(1, Math.round(r.rating_star || 5)));
      counts[st] += 1;
    }
    return counts;
  }, [data]);

  const s = data?.summary;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">
            Customer Care &amp; Reputasi
          </p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
            Inbox Chat &amp; Radar Ulasan
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Balas pesan pembeli secara langsung dan tangani ulasan bintang 1–3 dengan cepat dari satu meja kerja.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
            <button
              type="button"
              onClick={() => setTab('chat')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                tab === 'chat' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Inbox Chat ({data?.conversations.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab('reviews')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                tab === 'reviews' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Ulasan &amp; Rating ({data?.reviews.length ?? 0})
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadAll(true)}
            disabled={loading || refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
              : 'border-rose-200 bg-rose-50/70 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'ok' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <AlertCircle className="h-4 w-4 text-rose-600" />}
            <span>{toast.text}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="text-slate-500">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Architectural Metric Strip */}
      <div className="grid grid-cols-2 divide-y divide-slate-200/80 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Chat Belum Dibaca</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900">{loading && !data ? '—' : s?.unread_chats ?? 0}</div>
          <div className="mt-1 text-xs text-slate-500">Dari {s?.total_conversations ?? 0} percakapan</div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Rata-Rata Rating</div>
          <div className="mt-1.5 flex items-center gap-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900">
            <Star className="h-5 w-5 fill-amber-400 text-amber-400" />
            {loading && !data ? '—' : s?.avg_rating ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">Sampel {s?.total_reviews ?? 0} ulasan terbaru</div>
        </div>
        <button
          type="button"
          onClick={() => {
            setTab('reviews');
            setStarFilter(starFilter === 'low' ? 'all' : 'low');
          }}
          className="p-4 text-left transition hover:bg-slate-50 sm:p-5"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-rose-700">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-600" />
            Radar Bintang 1–3
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-rose-700">{loading && !data ? '—' : s?.low_star_reviews ?? 0}</div>
          <div className="mt-1 text-xs text-slate-500">Klik untuk tinjau prioritas</div>
        </button>
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Belum Dibalas</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900">{loading && !data ? '—' : s?.unreplied_reviews ?? 0}</div>
          <div className="mt-1 text-xs text-slate-500">Ulasan siap respon 1-klik</div>
        </div>
      </div>

      {data?.warnings && data.warnings.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div className="space-y-0.5">
            {data.warnings.map((w, idx) => (
              <div key={idx}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {data?.tiktok_cs_scope_missing && (
        <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
          <Info className="h-4 w-4 shrink-0 text-slate-500" />
          <span>
            <strong className="text-slate-900">Shopee Chat &amp; Ulasan 100% Live.</strong> TikTok Shop CS menunggu scope{' '}
            <code className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[11px]">Customer Service</code> di Partner Center.
          </span>
        </div>
      )}

      {tab === 'chat' ? (
        /* Unified Split-Pane Support Desk */
        <div className="grid h-[620px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs lg:grid-cols-12">
          {/* Left Rail */}
          <div className="flex min-h-0 flex-col border-b border-slate-200 lg:col-span-4 lg:border-b-0 lg:border-r">
            <div className="space-y-2 border-b border-slate-200 bg-slate-50/80 p-3">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    value={convSearch}
                    onChange={(e) => setConvSearch(e.target.value)}
                    placeholder="Cari pembeli..."
                    className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setOnlyUnread((v) => !v)}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    onlyUnread ? 'bg-indigo-600 text-white' : 'border border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Unread{s?.unread_chats ? ` (${s.unread_chats})` : ''}
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ['all', `Semua (${data?.conversations.length ?? 0})`],
                    ['shopee', `Shopee (${shopeeCount})`],
                    ['tiktok', `TikTok (${tiktokCount})`],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setChannelFilter(k)}
                    className={`rounded-md px-2 py-1 text-[10px] font-semibold transition ${
                      channelFilter === k
                        ? 'bg-indigo-600 text-white'
                        : 'border border-slate-200 bg-white text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto overscroll-contain">
              {loading && !data ? (
                <div className="space-y-3 p-4">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="h-12 animate-pulse rounded-xl bg-slate-100" />
                  ))}
                </div>
              ) : filteredConversations.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">Tidak ada percakapan.</div>
              ) : (
                filteredConversations.map((c) => (
                  <ConversationRow
                    key={`${c.store_id}:${c.conversation_id}`}
                    conv={c}
                    active={selectedConv?.conversation_id === c.conversation_id}
                    onSelect={openConversation}
                  />
                ))
              )}
            </div>
          </div>

          {/* Right Thread Workspace */}
          <div className="flex min-h-0 flex-col bg-slate-50/50 lg:col-span-8">
            {selectedConv ? (
              <>
                <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    {selectedConv.buyer_avatar ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={selectedConv.buyer_avatar}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-8 w-8 rounded-full border border-slate-200 object-cover shrink-0"
                      />
                    ) : (
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-slate-500 shrink-0">
                        <User className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-slate-900">{selectedConv.buyer_name}</div>
                      <div className="truncate text-[11px] text-slate-500">
                        {selectedConv.channel === 'tiktok' ? 'TikTok Shop' : 'Shopee'} · {selectedConv.store_name} ·{' '}
                        <span className="font-mono">
                          #{selectedConv.channel === 'tiktok' ? selectedConv.conversation_id : selectedConv.to_id}
                        </span>
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openConversation(selectedConv, { force: true, silent: true })}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    title="Muat ulang pesan di chat ini"
                  >
                    <RefreshCw className={`h-3 w-3 ${msgLoading ? 'animate-spin' : ''}`} />
                    Sync
                  </button>
                </div>

                <MessageBubbleList
                  messages={messages}
                  msgLoading={msgLoading}
                  scrollTrigger={scrollMeta.seq}
                  smoothScroll={scrollMeta.smooth}
                />

                {data?.can_act ? (
                  <ChatComposer
                    channel={selectedConv.channel}
                    sending={sending}
                    onSend={handleSendChat}
                  />
                ) : (
                  <div className="border-t border-slate-200 bg-white p-3 text-center text-xs text-slate-500">
                    Mode Baca (Read-Only) — balas chat tersedia untuk Owner, Admin CS, Admin Gudang &amp; Admin Toko.
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center text-center text-xs text-slate-400">
                <MessageSquare className="h-8 w-8 text-slate-300" />
                <p className="mt-2 font-medium text-slate-500">Pilih percakapan di sisi kiri</p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Reviews Radar */
        <div className="space-y-4">
          <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-4">
              {[5, 4, 3, 2, 1].map((st) => {
                const cnt = starDist[st];
                const total = data?.reviews.length || 1;
                const pct = Math.round((cnt / total) * 100);
                return (
                  <div key={st} className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-600">{st}★</span>
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full ${st <= 3 ? 'bg-rose-500' : 'bg-indigo-600'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="font-mono text-[11px] text-slate-500">{cnt}</span>
                  </div>
                );
              })}
            </div>

            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5">
              {(
                [
                  ['all', 'Semua'],
                  ['low', 'Bintang 1–3'],
                  ['unreplied', 'Belum Dibalas'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStarFilter(k)}
                  className={`rounded-[10px] px-3 py-1 text-xs font-semibold transition ${
                    starFilter === k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="divide-y divide-slate-100">
              {filteredReviews.map((rev) => (
                <div key={rev.comment_id} className="cv-row space-y-2.5 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-900">{rev.buyer_username}</span>
                      <span className="inline-flex items-center gap-0.5 text-amber-500">
                        {Array.from({ length: 5 }).map((_, i) => (
                          <Star
                            key={i}
                            className={`h-3.5 w-3.5 ${i < rev.rating_star ? 'fill-amber-400 text-amber-400' : 'text-slate-200'}`}
                          />
                        ))}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
                        {rev.order_sn}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400">{fmtTime(rev.create_time)}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-700">{rev.comment || '(Tanpa komentar tertulis)'}</p>
                  {rev.reply_text ? (
                    <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 px-3.5 py-2.5 text-xs text-emerald-900">
                      <div className="mb-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                        Balasan Toko
                      </div>
                      {rev.reply_text}
                    </div>
                  ) : data?.can_act ? (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_REVIEW_REPLIES.map((tpl) => (
                          <button
                            key={tpl.label}
                            type="button"
                            onClick={() =>
                              setReplyDrafts((prev) => ({ ...prev, [rev.comment_id]: tpl.text }))
                            }
                            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[10.5px] font-medium text-slate-600 hover:border-indigo-400 hover:text-indigo-700"
                          >
                            {tpl.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <input
                          value={replyDrafts[rev.comment_id] || ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [rev.comment_id]: e.target.value }))
                          }
                          placeholder="Tulis balasan ulasan pembeli..."
                          className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={replyBusyId === rev.comment_id || !(replyDrafts[rev.comment_id] || '').trim()}
                          onClick={() => void handleReplyReview(rev)}
                          className="inline-flex items-center gap-1 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                        >
                          <Send className="h-3 w-3" />
                          {replyBusyId === rev.comment_id ? 'Mengirim…' : 'Balas'}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}
              {filteredReviews.length === 0 && (
                <div className="py-12 text-center text-xs text-slate-400">
                  Tidak ada ulasan pada filter ini.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
