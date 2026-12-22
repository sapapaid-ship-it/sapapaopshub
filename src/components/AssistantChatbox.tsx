'use client';

import { useEffect, useRef, useState } from 'react';
import {
  MessageSquare,
  X,
  Send,
  Bot,
  Trash2,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { UserRole } from '@/lib/types';

interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  time: string;
}

const QUICK_PROMPTS_BY_ROLE: Record<string, string[]> = {
  owner: [
    'Ringkasan hari ini',
    'Cek hutang konveksi',
    'Cek selisih retur',
    'Cek pesanan minus',
    'Produk terlaris',
  ],
  admin_gudang: [
    'Cek selisih retur',
    'Cek stok menipis',
    'Cara scan resi & bulk paste',
    'Cara tangani retur barang datang',
  ],
  admin_cs: [
    'Cek selisih retur',
    'Produk terlaris',
    'Cara isi catatan pesanan per resi',
    'Cara absen selfie',
  ],
  admin_keuangan: [
    'Ringkasan hari ini',
    'Cek hutang konveksi',
    'Cek pesanan minus',
    'Produk terlaris',
  ],
};

const DEFAULT_QUICK_PROMPTS = [
  'Ringkasan hari ini',
  'Cek stok menipis',
  'Cek selisih retur',
  'Produk terlaris',
];

function renderFormattedText(text: string) {
  return text.split('\n').map((line, i) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return (
      <p key={i} className={i > 0 ? 'mt-1' : ''}>
        {parts.map((part, j) => {
          if (part.startsWith('**') && part.endsWith('**')) {
            return (
              <strong key={j} className="font-semibold text-[#111214]">
                {part.slice(2, -2)}
              </strong>
            );
          }
          if (part.startsWith('`') && part.endsWith('`')) {
            return (
              <code
                key={j}
                className="px-1 py-0.5 rounded bg-neutral-200/80 font-mono text-[11px] text-[#111214]"
              >
                {part.slice(1, -1)}
              </code>
            );
          }
          return <span key={j}>{part}</span>;
        })}
      </p>
    );
  });
}

export default function AssistantChatbox({
  userName,
  role,
  hideFloatingButton = false,
  initialOpen = false,
}: {
  userName?: string;
  role?: UserRole;
  hideFloatingButton?: boolean;
  initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener('sapapa:open-assistant', onOpen);
    return () => window.removeEventListener('sapapa:open-assistant', onOpen);
  }, []);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: `Halo${userName ? ` **${userName}**` : ''}! Bingung cara pakai fitur atau mau cek stok & resi cepat? Tanya langsung di sini ya.`,
      time: '',
    },
  ]);

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const initTime = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    });
    setMessages((prev) =>
      prev.map((m) => (m.id === 'welcome' && !m.time ? { ...m, time: initTime } : m))
    );
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open]);

  async function sendMessage(textRaw: string) {
    const text = textRaw.trim();
    if (!text || sending) return;

    const nowTime = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    });

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text,
      time: nowTime,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    try {
      const res = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text }),
      });
      const json = await res.json();
      const replyText = json.ok
        ? json.reply
        : json.error || 'Maaf, asisten sedang sibuk. Coba ulangi sebentar lagi.';

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: replyText,
          time: new Date().toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: 'Koneksi terputus. Pastikan internet aktif lalu coba kirim lagi.',
          time: nowTime,
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    sendMessage(input);
  }

  function handleReset() {
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        sender: 'assistant',
        text: 'Obrolan dibersihkan. Silakan tanya panduan kerja, cek stok, atau cek resi kapan saja!',
        time: new Date().toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
        }),
      },
    ]);
  }

  const quickPrompts =
    (role && QUICK_PROMPTS_BY_ROLE[role]) || DEFAULT_QUICK_PROMPTS;

  return (
    <div className="fixed bottom-20 md:bottom-6 right-4 md:right-6 z-40 print:hidden">
      {open ? (
        <div
          role="dialog"
          aria-label="Asisten SAPAPA"
          className="w-[calc(100vw-2rem)] sm:w-[380px] h-[520px] max-h-[78vh] bg-white rounded-2xl border border-[#E6E3DC] shadow-2xl flex flex-col overflow-hidden"
        >
          {/* Header Hitam Seller Center */}
          <div className="bg-[#121211] text-white px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-[#FAF9F7] text-[#121211] flex items-center justify-center">
                <Bot className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-xs font-bold leading-tight">
                  Asisten SAPAPA
                </h3>
                <p className="text-[11px] text-neutral-400 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" aria-hidden="true" />
                  Bantuan Tim &amp; Cek Data Live
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleReset}
                title="Bersihkan chat"
                aria-label="Bersihkan riwayat obrolan"
                className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors duration-150"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                title="Tutup"
                aria-label="Tutup jendela Asisten SAPAPA"
                className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors duration-150"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Messages */}
          <div
            ref={scrollRef}
            aria-live="polite"
            className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3 bg-[#FAF9F7]"
          >
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${
                  m.sender === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`max-w-[86%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                    m.sender === 'user'
                      ? 'bg-[#141413] text-white rounded-br-sm'
                      : 'bg-white text-slate-700 border border-[#E6E3DC] rounded-bl-sm'
                  }`}
                >
                  {m.sender === 'user' ? m.text : renderFormattedText(m.text)}
                </div>
                {m.time && (
                  <span className="text-[10px] text-slate-400 mt-1 px-1 tabular-nums">
                    {m.time}
                  </span>
                )}
              </div>
            ))}

            {sending && (
              <div className="flex items-start">
                <div className="bg-white border border-[#E6E3DC] rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-slate-500 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Asisten sedang mengecek…</span>
                </div>
              </div>
            )}
          </div>

          {/* Quick Prompt Chips */}
          <div className="px-3 py-2 bg-white border-t border-slate-100 flex gap-1.5 overflow-x-auto">
            {quickPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={sending}
                onClick={() => sendMessage(prompt)}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F4F2ED] hover:bg-[#EAE6DD] text-[11px] font-medium text-slate-700 transition-colors duration-150"
              >
                <Sparkles className="w-3 h-3 text-slate-500" aria-hidden="true" />
                {prompt}
              </button>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={handleSubmit}
            className="p-3 bg-white border-t border-[#E6E3DC] flex items-center gap-2"
          >
            <input
              name="assistant_prompt"
              autoComplete="off"
              aria-label="Ketik pertanyaan untuk Asisten SAPAPA"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Tanya cara kerja, cek stok, atau cek resi…"
              className="flex-1 px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              aria-label="Kirim pesan"
              className="p-2 rounded-xl bg-[#141413] text-white hover:bg-neutral-800 disabled:opacity-40 transition-colors duration-150 shrink-0"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      ) : hideFloatingButton ? null : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Buka Asisten SAPAPA"
          className="inline-flex items-center gap-2 px-4 py-3 rounded-full bg-[#141413] text-white hover:bg-neutral-800 shadow-lg border border-white/10 text-xs font-semibold transition-transform transition-colors duration-150 hover:scale-[1.02]"
        >
          <MessageSquare className="w-4 h-4" aria-hidden="true" />
          <span>Tanya Asisten</span>
        </button>
      )}
    </div>
  );
}
