'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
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

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });
}

export default function ChatUlasanPage() {
  const [data, setData] = useState<CsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'chat' | 'reviews'>('chat');
  const [convSearch, setConvSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<'all' | 'shopee' | 'tiktok'>('all');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [starFilter, setStarFilter] = useState<'all' | 'low' | 'unreplied'>('all');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [msgLoading, setMsgLoading] = useState(false);
  const [chatText, setChatText] = useState('');
  const [sending, setSending] = useState(false);
  const convReqSeqRef = useRef(0);
  const msgEndRef = useRef<HTMLDivElement | null>(null);

  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<number | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const res = await fetch('/api/chat-ulasan', { cache: 'no-store' });
      const json = (await res.json()) as CsPayload;
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal memuat inbox & ulasan.' });
      } else {
        setData(json);
        if (!selectedConv && json.conversations?.length > 0) {
          const firstUnread = json.conversations.find((c) => c.unread_count > 0) || json.conversations[0];
          void openConversation(firstUnread);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  async function openConversation(conv: ConversationItem) {
    const reqId = ++convReqSeqRef.current;
    setSelectedConv(conv);
    setMessages([]);
    setMsgLoading(true);
    try {
      const res = await fetch(
        `/api/chat-ulasan?conversation_id=${encodeURIComponent(conv.conversation_id)}&store_id=${encodeURIComponent(conv.store_id)}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as { ok: boolean; messages?: ChatMessage[]; error?: string };
      if (convReqSeqRef.current === reqId) {
        if (!res.ok || !json.ok) {
          setToast({ type: 'err', text: json.error || 'Gagal memuat riwayat pesan.' });
        }
        setMessages(json.messages ?? []);
      }
    } finally {
      if (convReqSeqRef.current === reqId) {
        setMsgLoading(false);
      }
    }
  }

  useEffect(() => {
    msgEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSendChat() {
    if (sending || !selectedConv || !chatText.trim()) return;
    setSending(true);
    setToast(null);
    try {
      const res = await fetch('/api/chat-ulasan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_chat',
          store_id: selectedConv.store_id,
          channel: selectedConv.channel,
          conversation_id: selectedConv.conversation_id,
          to_id: selectedConv.to_id,
          text: chatText.trim(),
        }),
      });
      const json = (await res.json()) as { ok: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal mengirim pesan.' });
      } else {
        setChatText('');
        setToast({ type: 'ok', text: json.message || 'Pesan terkirim!' });
        void openConversation(selectedConv);
        void loadAll();
      }
    } finally {
      setSending(false);
    }
  }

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
        void loadAll();
      }
    } finally {
      setReplyBusyId(null);
    }
  }

  const filteredConversations = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    return (data?.conversations ?? []).filter((c) => {
      if (channelFilter !== 'all' && c.channel !== channelFilter) return false;
      if (onlyUnread && c.unread_count <= 0) return false;
      if (!q) return true;
      return c.buyer_name.toLowerCase().includes(q) || c.last_message_text.toLowerCase().includes(q);
    });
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
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#706B61]">
            Customer Care &amp; Reputasi
          </p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-[#171615]">
            Inbox Chat &amp; Radar Ulasan
          </h1>
          <p className="mt-1 text-sm text-[#706B61]">
            Balas pesan pembeli secara langsung dan tangani ulasan bintang 1–3 dengan cepat dari satu meja kerja.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-white p-1 shadow-xs">
            <button
              onClick={() => setTab('chat')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                tab === 'chat' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
              }`}
            >
              Inbox Chat ({data?.conversations.length ?? 0})
            </button>
            <button
              onClick={() => setTab('reviews')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                tab === 'reviews' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
              }`}
            >
              Ulasan &amp; Rating ({data?.reviews.length ?? 0})
            </button>
          </div>
          <button
            onClick={() => loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#171615] hover:bg-[#F8F6F2] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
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
          <button onClick={() => setToast(null)} className="text-[#706B61]"><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Architectural Metric Strip */}
      <div className="grid grid-cols-2 divide-y divide-[#EAE6DD] overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">Chat Belum Dibaca</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">{loading ? '—' : s?.unread_chats ?? 0}</div>
          <div className="mt-1 text-xs text-[#706B61]">Dari {s?.total_conversations ?? 0} percakapan</div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">Rata-Rata Rating</div>
          <div className="mt-1.5 flex items-center gap-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">
            <Star className="h-5 w-5 fill-amber-400 text-amber-400" />
            {loading ? '—' : s?.avg_rating ?? 0}
          </div>
          <div className="mt-1 text-xs text-[#706B61]">Sampel {s?.total_reviews ?? 0} ulasan terbaru</div>
        </div>
        <button
          type="button"
          onClick={() => {
            setTab('reviews');
            setStarFilter(starFilter === 'low' ? 'all' : 'low');
          }}
          className="p-4 text-left transition hover:bg-[#FAF9F6] sm:p-5"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-rose-700">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-600" />
            Radar Bintang 1–3
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-rose-700">{loading ? '—' : s?.low_star_reviews ?? 0}</div>
          <div className="mt-1 text-xs text-[#706B61]">Klik untuk tinjau prioritas</div>
        </button>
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">Belum Dibalas</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">{loading ? '—' : s?.unreplied_reviews ?? 0}</div>
          <div className="mt-1 text-xs text-[#706B61]">Ulasan siap respon 1-klik</div>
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
        <div className="flex items-center gap-2.5 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-4 py-2.5 text-xs text-[#524F48]">
          <Info className="h-4 w-4 shrink-0 text-[#706B61]" />
          <span>
            <strong className="text-[#171615]">Shopee Chat &amp; Ulasan 100% Live.</strong> TikTok Shop CS menunggu scope{' '}
            <code className="rounded bg-[#EFECE6] px-1.5 py-0.5 font-mono text-[11px]">Customer Service</code> di Partner Center.
          </span>
        </div>
      )}

      {tab === 'chat' ? (
        /* Unified Split-Pane Support Desk */
        <div className="grid h-[620px] overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs lg:grid-cols-12">
          {/* Left Rail */}
          <div className="flex flex-col border-b border-[#EFECE6] lg:col-span-4 lg:border-b-0 lg:border-r">
            <div className="space-y-2 border-b border-[#EFECE6] bg-[#FAF9F6] p-3">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
                  <input
                    value={convSearch}
                    onChange={(e) => setConvSearch(e.target.value)}
                    placeholder="Cari pembeli..."
                    className="w-full rounded-lg border border-[#E5E1D8] bg-white py-1.5 pl-8 pr-2.5 text-xs text-[#171615] focus:border-[#1C1B19] focus:outline-none"
                  />
                </div>
                <button
                  onClick={() => setOnlyUnread((v) => !v)}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    onlyUnread ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'border border-[#E5E1D8] bg-white text-[#524F48]'
                  }`}
                >
                  Unread{s?.unread_chats ? ` (${s.unread_chats})` : ''}
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ['all', `Semua (${data?.conversations.length ?? 0})`],
                    ['shopee', `Shopee (${(data?.conversations ?? []).filter((c) => c.channel === 'shopee').length})`],
                    ['tiktok', `TikTok (${(data?.conversations ?? []).filter((c) => c.channel === 'tiktok').length})`],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setChannelFilter(k)}
                    className={`rounded-md px-2 py-1 text-[10px] font-semibold transition ${
                      channelFilter === k
                        ? 'bg-[#1C1B19] text-[#FAF9F6]'
                        : 'border border-[#E5E1D8] bg-white text-[#524F48] hover:text-[#171615]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 divide-y divide-[#F3F0EA] overflow-y-auto">
              {loading ? (
                <div className="space-y-3 p-4">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="h-12 animate-pulse rounded-xl bg-[#F8F6F2]" />
                  ))}
                </div>
              ) : filteredConversations.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#918B80]">Tidak ada percakapan.</div>
              ) : (
                filteredConversations.map((c) => {
                  const active = selectedConv?.conversation_id === c.conversation_id;
                  return (
                    <button
                      key={c.conversation_id}
                      onClick={() => void openConversation(c)}
                      className={`flex w-full items-start gap-3 px-4 py-3 text-left transition ${
                        active ? 'bg-[#F3F0EA] border-l-[3px] border-l-[#1C1B19]' : 'hover:bg-[#FAF9F6]'
                      }`}
                    >
                      {c.buyer_avatar ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={c.buyer_avatar} alt="" className="h-9 w-9 shrink-0 rounded-full border border-[#E5E1D8] object-cover" />
                      ) : (
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#EFECE6] text-[#706B61]">
                          <User className="h-4 w-4" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                                c.channel === 'tiktok'
                                  ? 'bg-[#1C1B19] text-[#FAF9F6]'
                                  : 'bg-orange-100 text-orange-800'
                              }`}
                            >
                              {c.channel === 'tiktok' ? 'TT' : 'SHP'}
                            </span>
                            <span className="truncate text-xs font-bold text-[#171615]">{c.buyer_name}</span>
                          </div>
                          {c.unread_count > 0 && (
                            <span className="rounded-full bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                              {c.unread_count}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[#706B61]">{c.last_message_text}</div>
                        <div className="mt-1 text-[10px] text-[#918B80]">{fmtTime(c.last_message_at)}</div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Thread Workspace */}
          <div className="flex flex-col bg-[#FAF9F6]/60 lg:col-span-8">
            {selectedConv ? (
              <>
                <div className="flex items-center justify-between border-b border-[#EFECE6] bg-white px-5 py-3.5">
                  <div className="flex items-center gap-3">
                    {selectedConv.buyer_avatar ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={selectedConv.buyer_avatar} alt="" className="h-8 w-8 rounded-full border border-[#E5E1D8] object-cover" />
                    ) : (
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#F3F0EA] text-[#706B61]">
                        <User className="h-4 w-4" />
                      </div>
                    )}
                    <div>
                      <div className="text-sm font-bold text-[#171615]">{selectedConv.buyer_name}</div>
                      <div className="text-[11px] text-[#706B61]">
                        {selectedConv.channel === 'tiktok' ? 'TikTok Shop' : 'Shopee'} · {selectedConv.store_name} ·{' '}
                        <span className="font-mono">
                          #{selectedConv.channel === 'tiktok' ? selectedConv.conversation_id : selectedConv.to_id}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
                  {msgLoading ? (
                    <div className="py-10 text-center text-xs text-[#918B80]">Memuat riwayat pesan...</div>
                  ) : messages.length === 0 ? (
                    <div className="py-10 text-center text-xs text-[#918B80]">Belum ada pesan teks di percakapan ini.</div>
                  ) : (
                    messages.map((m) => (
                      <div key={m.message_id} className={`flex ${m.is_seller ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[78%] rounded-2xl px-4 py-2.5 text-xs leading-relaxed shadow-2xs ${
                            m.is_seller
                              ? 'rounded-br-sm bg-[#1C1B19] text-[#FAF9F6]'
                              : 'rounded-bl-sm border border-[#E5E1D8] bg-white text-[#171615]'
                          }`}
                        >
                          {m.image_url ? (
                            <a href={m.image_url} target="_blank" rel="noreferrer" className="block">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={m.image_url}
                                alt={m.text}
                                className="mb-1 max-h-48 rounded-lg object-contain"
                              />
                            </a>
                          ) : m.link_url ? (
                            <a
                              href={m.link_url}
                              target="_blank"
                              rel="noreferrer"
                              className={`underline underline-offset-2 ${m.is_seller ? 'text-amber-200' : 'text-blue-700'}`}
                            >
                              {m.text}
                            </a>
                          ) : (
                            <div className="whitespace-pre-wrap break-words">{m.text}</div>
                          )}
                          <div className={`mt-1 text-[10px] ${m.is_seller ? 'text-[#918B80]' : 'text-[#918B80]'}`}>
                            {fmtTime(m.created_at)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                  <div ref={msgEndRef} />
                </div>

                {data?.can_act ? (
                  <div className="border-t border-[#EFECE6] bg-white p-3.5">
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {QUICK_REPLIES.map((tpl) => (
                        <button
                          key={tpl.label}
                          type="button"
                          onClick={() => setChatText(tpl.text)}
                          className="rounded-full border border-[#E5E1D8] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-medium text-[#524F48] transition hover:border-[#1C1B19] hover:text-[#171615]"
                        >
                          {tpl.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={chatText}
                        onChange={(e) => setChatText(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleSendChat()}
                        placeholder={`Ketik balasan ke pembeli ${selectedConv.channel === 'tiktok' ? 'TikTok Shop' : 'Shopee'}...`}
                        className="flex-1 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3.5 py-2 text-xs text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none"
                      />
                      <button
                        onClick={handleSendChat}
                        disabled={sending || !chatText.trim()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-40"
                      >
                        <Send className="h-3.5 w-3.5" /> Kirim
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="border-t border-[#EFECE6] bg-white p-3 text-center text-xs text-[#706B61]">
                    Mode Baca (Read-Only) — balas chat tersedia untuk Owner, Admin CS &amp; Admin Toko.
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center text-center text-xs text-[#918B80]">
                <MessageSquare className="h-8 w-8 text-[#D4CFC4]" />
                <p className="mt-2 font-medium text-[#524F48]">Pilih percakapan di sisi kiri</p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Reviews Radar */
        <div className="space-y-4">
          {/* Rating Distribution + Filter Strip */}
          <div className="flex flex-col gap-4 rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-4">
              {[5, 4, 3, 2, 1].map((st) => {
                const cnt = starDist[st];
                const total = data?.reviews.length || 1;
                const pct = Math.round((cnt / total) * 100);
                return (
                  <div key={st} className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-[#524F48]">{st}★</span>
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[#EFECE6]">
                      <div
                        className={`h-full rounded-full ${st <= 3 ? 'bg-rose-500' : 'bg-[#1C1B19]'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="font-mono text-[11px] text-[#706B61]">{cnt}</span>
                  </div>
                );
              })}
            </div>

            <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-[#F3F0EA] p-0.5">
              {(
                [
                  ['all', 'Semua'],
                  ['low', 'Bintang 1–3'],
                  ['unreplied', 'Belum Dibalas'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setStarFilter(k)}
                  className={`rounded-[10px] px-3 py-1 text-xs font-semibold transition ${
                    starFilter === k ? 'bg-white text-[#171615] shadow-xs' : 'text-[#706B61] hover:text-[#171615]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
            <div className="divide-y divide-[#EFECE6]">
              {filteredReviews.map((rev) => (
                <div
                  key={rev.comment_id}
                  className={`p-5 ${rev.rating_star <= 3 ? 'border-l-[3px] border-l-rose-600 bg-rose-50/20' : ''}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex items-center gap-0.5">
                        {Array.from({ length: 5 }).map((_, i) => (
                          <Star
                            key={i}
                            className={`h-3.5 w-3.5 ${
                              i < rev.rating_star ? 'fill-amber-400 text-amber-400' : 'text-[#E5E1D8]'
                            }`}
                          />
                        ))}
                      </div>
                      <span className="text-xs font-bold text-[#171615]">{rev.buyer_username}</span>
                      <span className="font-mono text-[11px] text-[#706B61]">{rev.order_sn}</span>
                    </div>
                    <span className="text-[11px] text-[#918B80]">{fmtTime(rev.create_time)} WIB</span>
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-[#171615]">
                    {rev.comment || <span className="italic text-[#918B80]">(Pembeli memberi rating tanpa catatan teks)</span>}
                  </p>

                  {rev.reply_text ? (
                    <div className="mt-3 flex items-start gap-2 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3.5 py-2.5 text-xs text-[#524F48]">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <div>
                        <strong className="text-[#171615]">Balasan Toko:</strong> {rev.reply_text}
                      </div>
                    </div>
                  ) : data?.can_act ? (
                    <div className="mt-3 space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_REVIEW_REPLIES.map((tpl) => (
                          <button
                            key={tpl.label}
                            type="button"
                            onClick={() => setReplyDrafts((prev) => ({ ...prev, [rev.comment_id]: tpl.text }))}
                            className="rounded-full border border-[#E5E1D8] bg-[#FAF9F6] px-2.5 py-0.5 text-[11px] font-medium text-[#524F48] hover:border-[#1C1B19] hover:text-[#171615]"
                          >
                            {tpl.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <input
                          value={replyDrafts[rev.comment_id] || ''}
                          onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [rev.comment_id]: e.target.value }))}
                          placeholder="Tulis balasan resmi toko ke Shopee..."
                          className="flex-1 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3.5 py-2 text-xs text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none"
                        />
                        <button
                          onClick={() => handleReplyReview(rev)}
                          disabled={replyBusyId === rev.comment_id || !(replyDrafts[rev.comment_id] || '').trim()}
                          className="rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-40"
                        >
                          {replyBusyId === rev.comment_id ? 'Mengirim...' : 'Balas'}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
