'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquare,
  Star,
  RefreshCw,
  Send,
  AlertTriangle,
  CheckCircle2,
  Info,
  User,
} from 'lucide-react';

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
  tiktok_cs_scope_missing: boolean;
}

const QUICK_REPLIES = [
  'Halo Kak! Terima kasih sudah menghubungi SAPAPA. Ada yang bisa kami bantu?',
  'Halo Kak, stok masih ready ya! Silakan langsung diorder sebelum kehabisan.',
  'Halo Kak, pesanan sedang kami proses pengemasan hari ini ya. Mohon ditunggu update resinya.',
  'Mohon maaf atas ketidaknyamanannya ya Kak. Boleh kirimkan video unboxing agar segera kami bantu proses?',
];

const QUICK_REVIEW_REPLIES = [
  'Terima kasih banyak atas ulasan positifnya Kak! Semoga produknya awet dan nyaman dipakai. Ditunggu orderan berikutnya di SAPAPA ya!',
  'Mohon maaf atas kendala yang dialami Kak. Silakan hubungi kami via chat agar segera kami bantu solusinya dengan maksimal.',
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
  const [starFilter, setStarFilter] = useState<'all' | 'low' | 'unreplied'>('all');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Chat state
  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [msgLoading, setMsgLoading] = useState(false);
  const [chatText, setChatText] = useState('');
  const [sending, setSending] = useState(false);
  const convReqSeqRef = useRef(0);

  // Review reply state
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<number | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const res = await fetch('/api/chat-ulasan', { cache: 'no-store' });
      const json = (await res.json()) as CsPayload;
      setData(json);
      if (!selectedConv && json.conversations?.length > 0) {
        void openConversation(json.conversations[0]);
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
      const json = (await res.json()) as { ok: boolean; messages?: ChatMessage[] };
      if (convReqSeqRef.current === reqId) {
        setMessages(json.messages ?? []);
      }
    } finally {
      if (convReqSeqRef.current === reqId) {
        setMsgLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSendChat() {
    if (!selectedConv || !chatText.trim()) return;
    setSending(true);
    setToast(null);
    try {
      const res = await fetch('/api/chat-ulasan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_chat',
          store_id: selectedConv.store_id,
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
        setToast({ type: 'ok', text: json.message || 'Balasan ulasan berhasil dipublikasikan!' });
        void loadAll();
      }
    } finally {
      setReplyBusyId(null);
    }
  }

  const filteredReviews = useMemo(() => {
    return (data?.reviews ?? []).filter((r) => {
      if (starFilter === 'low') return r.rating_star <= 3;
      if (starFilter === 'unreplied') return !r.reply_text;
      return true;
    });
  }, [data, starFilter]);

  const s = data?.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-500">
              <MessageSquare className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Inbox Chat &amp; Radar Ulasan Pembeli
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Balas chat pembeli &amp; pantau ulasan bintang 1–3 secara live dari satu layar dengan template balasan cepat.
          </p>
        </div>

        <button
          onClick={() => loadAll()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Live
        </button>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} className="text-xs underline">
            Tutup
          </button>
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500">Chat Belum Dibaca</div>
          <div className="mt-2 text-2xl font-bold text-indigo-600 dark:text-indigo-400">{s?.unread_chats ?? 0}</div>
          <div className="mt-1 text-xs text-slate-500">Dari {s?.total_conversations ?? 0} percakapan terbaru</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500">Rata-Rata Rating</div>
          <div className="mt-2 flex items-center gap-1.5 text-2xl font-bold text-amber-500">
            <Star className="h-5 w-5 fill-amber-400" />
            {s?.avg_rating ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">Dari {s?.total_reviews ?? 0} ulasan terbaru</div>
        </div>
        <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-4 dark:border-rose-900/40 dark:bg-rose-950/20">
          <div className="flex items-center justify-between text-xs text-rose-600 dark:text-rose-400">
            <span>Radar Bintang 1–3</span>
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-bold text-rose-700 dark:text-rose-300">{s?.low_star_reviews ?? 0}</div>
          <div className="mt-1 text-xs text-rose-600/80">Prioritas tindak lanjut CS</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500">Ulasan Belum Dibalas</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{s?.unreplied_reviews ?? 0}</div>
          <div className="mt-1 text-xs text-slate-500">Siap balas 1-klik</div>
        </div>
      </div>

      {data?.tiktok_cs_scope_missing && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <Info className="h-4 w-4 shrink-0" />
          <span>
            <strong>Shopee Chat &amp; Ulasan 100% LIVE.</strong> Untuk TikTok Shop CS Chat, scope <code>Customer Service</code> belum aktif di Partner Center (siap otomatis bergabung begitu scope ditambahkan).
          </span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
        <button
          onClick={() => setTab('chat')}
          className={`rounded-lg px-4 py-2 text-xs font-bold ${
            tab === 'chat' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          Inbox Chat Pembeli ({data?.conversations.length ?? 0})
        </button>
        <button
          onClick={() => setTab('reviews')}
          className={`rounded-lg px-4 py-2 text-xs font-bold ${
            tab === 'reviews' ? 'bg-amber-500 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          Radar Ulasan &amp; Rating ({data?.reviews.length ?? 0})
        </button>
      </div>

      {tab === 'chat' ? (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Conversation list */}
          <div className="max-h-[600px] overflow-y-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
            {(data?.conversations ?? []).map((c) => {
              const active = selectedConv?.conversation_id === c.conversation_id;
              return (
                <button
                  key={c.conversation_id}
                  onClick={() => void openConversation(c)}
                  className={`flex w-full items-start gap-3 border-b border-slate-100 p-3.5 text-left transition dark:border-slate-800 ${
                    active ? 'bg-indigo-50/70 dark:bg-indigo-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  {c.buyer_avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.buyer_avatar} alt={c.buyer_name} className="h-9 w-9 shrink-0 rounded-full object-cover" />
                  ) : (
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-bold text-slate-900 dark:text-white">{c.buyer_name}</span>
                      {c.unread_count > 0 && (
                        <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {c.unread_count}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-500">{c.last_message_text}</div>
                    <div className="mt-1 text-[10px] text-slate-400">{fmtTime(c.last_message_at)}</div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Chat Thread */}
          <div className="flex h-[600px] flex-col rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-8">
            {selectedConv ? (
              <>
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
                  <div>
                    <div className="text-sm font-bold text-slate-900 dark:text-white">{selectedConv.buyer_name}</div>
                    <div className="text-[11px] text-slate-500">
                      Shopee · {selectedConv.store_name} · ID #{selectedConv.to_id}
                    </div>
                  </div>
                </div>

                <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
                  {msgLoading ? (
                    <div className="text-center text-xs text-slate-400">Memuat pesan...</div>
                  ) : (
                    messages.map((m) => (
                      <div key={m.message_id} className={`flex ${m.is_seller ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-xs ${
                            m.is_seller
                              ? 'bg-indigo-600 text-white'
                              : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100'
                          }`}
                        >
                          <div className="whitespace-pre-wrap break-words">{m.text}</div>
                          <div className={`mt-1 text-[10px] ${m.is_seller ? 'text-indigo-200' : 'text-slate-400'}`}>
                            {fmtTime(m.created_at)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {data?.can_act ? (
                  <div className="border-t border-slate-100 p-3 dark:border-slate-800">
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {QUICK_REPLIES.map((tpl, i) => (
                        <button
                          key={i}
                          onClick={() => setChatText(tpl)}
                          className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] text-slate-600 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        >
                          Template #{i + 1}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={chatText}
                        onChange={(e) => setChatText(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleSendChat()}
                        placeholder="Ketik balasan ke pembeli Shopee..."
                        className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                      <button
                        onClick={handleSendChat}
                        disabled={sending || !chatText.trim()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" /> Kirim
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="border-t border-slate-100 p-3 text-center text-xs text-slate-400 dark:border-slate-800">
                    Mode Baca (Viewer) — balas chat hanya tersedia untuk Owner &amp; Admin Toko.
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
                Pilih percakapan di sebelah kiri untuk membaca &amp; membalas pesan.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex gap-2">
            {(
              [
                ['all', 'Semua Ulasan'],
                ['low', 'Bintang 1–3 (Prioritas)'],
                ['unreplied', 'Belum Dibalas'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setStarFilter(k)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  starFilter === k ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {filteredReviews.map((rev) => (
            <div
              key={rev.comment_id}
              className={`rounded-2xl border p-4 shadow-sm ${
                rev.rating_star <= 3
                  ? 'border-rose-200 bg-rose-50/30 dark:border-rose-900/50 dark:bg-rose-950/20'
                  : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-0.5 text-amber-400">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Star
                        key={i}
                        className={`h-3.5 w-3.5 ${i < rev.rating_star ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`}
                      />
                    ))}
                  </div>
                  <span className="text-xs font-bold text-slate-900 dark:text-white">{rev.buyer_username}</span>
                  <span className="font-mono text-[11px] text-slate-500">Order {rev.order_sn}</span>
                </div>
                <span className="text-[11px] text-slate-400">{fmtTime(rev.create_time)} WIB</span>
              </div>

              <p className="mt-2 text-xs text-slate-700 dark:text-slate-200">
                {rev.comment || <span className="italic text-slate-400">(Pembeli memberi bintang tanpa komentar teks)</span>}
              </p>

              {rev.reply_text ? (
                <div className="mt-2.5 flex items-start gap-2 rounded-xl bg-emerald-50/70 p-2.5 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div>
                    <strong>Balasan Toko:</strong> {rev.reply_text}
                  </div>
                </div>
              ) : data?.can_act ? (
                <div className="mt-3 space-y-1.5">
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_REVIEW_REPLIES.map((tpl, i) => (
                      <button
                        key={i}
                        onClick={() => setReplyDrafts((prev) => ({ ...prev, [rev.comment_id]: tpl }))}
                        className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[10px] text-slate-600 hover:bg-amber-50 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        {i === 0 ? 'Template Apresiasi' : 'Template Solusi Komplain'}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={replyDrafts[rev.comment_id] || ''}
                      onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [rev.comment_id]: e.target.value }))}
                      placeholder="Tulis balasan ulasan ke Shopee..."
                      className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <button
                      onClick={() => handleReplyReview(rev)}
                      disabled={replyBusyId === rev.comment_id || !(replyDrafts[rev.comment_id] || '').trim()}
                      className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-50"
                    >
                      {replyBusyId === rev.comment_id ? 'Mengirim...' : 'Balas'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
