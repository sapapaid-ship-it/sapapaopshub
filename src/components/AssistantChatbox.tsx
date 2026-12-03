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
}: {
  userName?: string;
  role?: UserRole;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: `Halo${userName ? ` **${userName}**` : ''}! Bingung cara pakai fitur atau mau cek stok & resi cepat? Tanya langsung di sini ya.`,
      time: new Date().toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
      }),
    },
  ]);

  const scrollRef = useRef<HTMLDivElement>(null);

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
        <div className="w-[calc(100vw-2rem)] sm:w-[380px] h-[520px] max-h-[78vh] bg-white rounded-2xl border border-neutral-200 shadow-2xl flex flex-col overflow-hidden">
          {/* Header Hitam Seller Center */}
          <div className="bg-[#111214] text-white px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-white text-[#111214] flex items-center justify-center">
                <Bot className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-xs font-bold leading-tight">
                  Asisten SAPAPA
                </h3>
                <p className="text-[11px] text-neutral-400 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />
                  Bantuan Tim &amp; Cek Data Live
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleReset}
                title="Bersihkan chat"
                className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                title="Tutup"
                className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Messages */}
          <div
            ref={scrollRef}
            className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#f7f7f8]"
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
                      ? 'bg-[#111214] text-white rounded-br-sm'
                      : 'bg-white text-neutral-700 border border-neutral-200/90 rounded-bl-sm shadow-2xs'
                  }`}
                >
                  {m.sender === 'user' ? m.text : renderFormattedText(m.text)}
                </div>
                <span className="text-[10px] text-neutral-400 mt-1 px-1">
                  {m.time}
                </span>
              </div>
            ))}

            {sending && (
              <div className="flex items-start">
                <div className="bg-white border border-neutral-200 rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-neutral-500 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Asisten sedang mengecek...</span>
                </div>
              </div>
            )}
          </div>

          {/* Quick Prompt Chips */}
          <div className="px-3 py-2 bg-white border-t border-neutral-100 flex gap-1.5 overflow-x-auto">
            {quickPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={sending}
                onClick={() => sendMessage(prompt)}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-neutral-100 hover:bg-neutral-200 text-[11px] font-medium text-neutral-700 transition-colors"
              >
                <Sparkles className="w-3 h-3 text-neutral-500" />
                {prompt}
              </button>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={handleSubmit}
            className="p-3 bg-white border-t border-neutral-200 flex items-center gap-2"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Tanya cara kerja, cek stok, atau cek resi..."
              className="flex-1 px-3 py-2 rounded-xl border border-neutral-200 text-xs focus:outline-none focus:ring-2 focus:ring-neutral-900"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="p-2 rounded-xl bg-[#111214] text-white hover:bg-neutral-800 disabled:opacity-40 transition-colors shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-3 rounded-full bg-[#111214] text-white hover:bg-neutral-800 shadow-lg border border-white/10 text-xs font-semibold transition-all hover:scale-[1.02]"
        >
          <MessageSquare className="w-4 h-4" />
          <span>Tanya Asisten</span>
        </button>
      )}
    </div>
  );
}
