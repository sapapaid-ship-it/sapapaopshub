'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Megaphone,
  RefreshCw,
  Save,
  ShieldCheck,
  Unplug,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';

interface TikTokAdsStatus {
  app_id: string;
  has_secret: boolean;
  connected: boolean;
  advertiser_id: string;
  advertiser_name: string;
  gmv_store_id: string;
  connected_at: string | null;
  last_sync_at: string | null;
  last_sync_note: string | null;
  last_today_spend: number;
}

export default function TikTokMarketingAdsCard({
  onSynced,
}: {
  onSynced?: () => void;
}) {
  const [status, setStatus] = useState<TikTokAdsStatus | null>(null);
  const [redirectUrl, setRedirectUrl] = useState(
    'https://sapapaopshub.vercel.app/api/integrations/tiktok-ads/callback'
  );
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [manualAdvId, setManualAdvId] = useState('');
  const [manualStoreId, setManualStoreId] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/integrations/tiktok-ads', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok && json.config) {
        setStatus(json.config);
        setAppId(json.config.app_id || '');
        setManualAdvId(json.config.advertiser_id || '');
        setManualStoreId(json.config.gmv_store_id || '');
        if (json.redirect_url) setRedirectUrl(json.redirect_url);
      }
    } catch {
      // Abaikan jika gagal memuat sementara
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/integrations/tiktok-ads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_config',
          app_id: appId,
          app_secret: appSecret || undefined,
          advertiser_id: manualAdvId || undefined,
          gmv_store_id: manualStoreId || undefined,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setAppSecret('');
        setStatus(json.config);
        setMsg({ type: 'success', text: json.message });
      } else {
        setMsg({ type: 'error', text: json.error || 'Gagal menyimpan kredensial TikTok Ads.' });
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleStartOAuth() {
    setConnecting(true);
    setMsg(null);
    try {
      const res = await fetch('/api/integrations/tiktok-ads/auth', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok && json.auth_url) {
        window.open(json.auth_url, '_blank', 'noopener,noreferrer');
      } else {
        setMsg({
          type: 'error',
          text: json.error || 'Simpan App ID & Secret terlebih dahulu sebelum OAuth.',
        });
      }
    } finally {
      setConnecting(false);
    }
  }

  async function handleSyncRealtime() {
    setSyncing(true);
    setMsg(null);
    try {
      const res = await fetch('/api/integrations/tiktok-ads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_realtime', days_back: 7 }),
      });
      const json = await res.json();
      if (json.ok) {
        setStatus(json.config);
        setMsg({ type: 'success', text: json.message });
        onSynced?.();
      } else {
        setMsg({ type: 'error', text: json.error || 'Gagal menarik spend real-time.' });
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleDisconnect() {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/integrations/tiktok-ads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disconnect' }),
      });
      const json = await res.json();
      if (json.ok) {
        setStatus(json.config);
        setMsg({ type: 'success', text: json.message });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl border border-fuchsia-200/80 shadow-xs overflow-hidden">
      <div className="px-5 py-4 bg-gradient-to-r from-fuchsia-50 via-white to-indigo-50/50 border-b border-fuchsia-100 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-fuchsia-600 text-white flex items-center justify-center shrink-0 shadow-xs">
            <Megaphone className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                TikTok Marketing API — Biaya Ads Real-Time (GMV Max &amp; Ads Manager)
              </h3>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                  status?.connected
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                <ShieldCheck className="w-3 h-3" />
                {status?.connected ? 'Terhubung Real-Time' : 'Menunggu OAuth Developer Portal'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Tarik <strong>spend iklan hari ini secara near-realtime</strong> (GMV Max Product/Live +
              TikTok Ads Manager) dari <code className="font-mono text-[11px]">business-api.tiktok.com</code>{' '}
              untuk menggantikan preset harian otomatis tanpa double-count.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {status?.connected && (
            <button
              type="button"
              disabled={syncing}
              onClick={handleSyncRealtime}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-fuchsia-700 hover:bg-fuchsia-800 text-white text-xs font-bold shadow-xs disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Menarik Spend...' : 'Sync Ads Real-Time'}
            </button>
          )}
          <button
            type="button"
            disabled={connecting || !status?.app_id || !status?.has_secret}
            onClick={handleStartOAuth}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            {status?.connected ? 'Re-Authorize OAuth' : 'Hubungkan OAuth TikTok Ads'}
          </button>
          {status?.connected && (
            <button
              type="button"
              disabled={saving}
              onClick={handleDisconnect}
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl border border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-semibold"
              title="Putus koneksi TikTok Marketing API"
            >
              <Unplug className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="p-5 space-y-4">
        {msg && (
          <div
            className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold ${
              msg.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {msg.text}
          </div>
        )}

        {status?.connected && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <div className="text-[10px] font-bold uppercase text-slate-400">Advertiser Aktif</div>
              <div className="font-bold text-slate-900 mt-0.5">
                {status.advertiser_name || 'TikTok Ads'}
              </div>
              <div className="font-mono text-[11px] text-slate-500">ID: {status.advertiser_id}</div>
            </div>
            <div className="rounded-xl bg-fuchsia-50/70 border border-fuchsia-200 p-3">
              <div className="text-[10px] font-bold uppercase text-fuchsia-700">
                Spend Real-Time Hari Ini
              </div>
              <div className="text-base font-black text-fuchsia-900 mt-0.5">
                {formatRupiah(status.last_today_spend)}
              </div>
              <div className="text-[10.5px] text-fuchsia-700/80">
                GMV Store ID: {status.gmv_store_id || 'Auto-detect'}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <div className="text-[10px] font-bold uppercase text-slate-400">Sync Terakhir</div>
              <div className="text-[11px] text-slate-700 mt-0.5 line-clamp-2">
                {status.last_sync_note || 'Siap tarik spend real-time'}
              </div>
            </div>
          </div>
        )}

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5">
            <div className="text-[10px] font-bold uppercase text-slate-500">
              Advertiser Redirect URL (Copy ke TikTok for Business Developer Portal → App Settings)
            </div>
            <code className="font-mono text-[11px] text-indigo-700 break-all">{redirectUrl}</code>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(redirectUrl);
              setCopied(true);
              setTimeout(() => setCopied(false), 1800);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Tersalin' : 'Salin URL'}
          </button>
        </div>

        <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              App ID (Marketing API)
            </label>
            <input
              type="text"
              placeholder="Contoh: 7491234567890123456"
              value={appId}
              onChange={(e) => setAppId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              Secret {status?.has_secret ? '(Tersimpan — kosongkan jika tetap)' : ''}
            </label>
            <input
              type="password"
              placeholder={status?.has_secret ? '••••••••••••' : 'Tempel App Secret'}
              value={appSecret}
              onChange={(e) => setAppSecret(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              GMV Store ID (Opsional, auto-detect)
            </label>
            <input
              type="text"
              placeholder="Otomatis terisi pasca OAuth"
              value={manualStoreId}
              onChange={(e) => setManualStoreId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
            />
          </div>
          <div>
            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Menyimpan...' : 'Simpan App ID & Secret'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
