'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Store,
  Lock,
  User,
  AlertCircle,
  ShieldCheck,
  Eye,
  EyeOff,
  Loader2,
} from 'lucide-react';
import { UserRole } from '@/lib/types';

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function doLogin(payload: {
    username?: string;
    password?: string;
    demo_role?: UserRole;
  }) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || 'Login gagal. Periksa kembali username dan password Anda.');
      } else {
        router.push('/');
        router.refresh();
      }
    } catch {
      setError('Terjadi kesalahan jaringan. Periksa koneksi internet lalu coba lagi.');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    doLogin({ username, password });
  }

  return (
    <main className="min-h-screen bg-[#FAF9F7] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-white rounded-2xl p-7 sm:p-8 border border-[#E6E3DC] space-y-6">
        <div className="text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-[#121211] text-[#FAF9F7] flex items-center justify-center mx-auto">
            <Store className="w-6 h-6" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#141413]" translate="no">
            SAPAPA Seller Center
          </h1>
          <p className="text-sm text-slate-500">
            Masuk untuk mengelola operasional toko fashion multi-channel
          </p>
        </div>

        {error && (
          <div
            role="alert"
            aria-live="polite"
            className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="login-username"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Username
            </label>
            <div className="relative">
              <User
                className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="login-username"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Masukkan username (mis. owner)…"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-[#E6E3DC] bg-[#FAF9F7]/40 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413] transition-colors duration-150"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Password
            </label>
            <div className="relative">
              <Lock
                className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                spellCheck={false}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan password…"
                className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-[#E6E3DC] bg-[#FAF9F7]/40 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413] transition-colors duration-150"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors duration-150"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Eye className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-xl text-sm font-semibold bg-[#141413] text-white hover:bg-[#292826] disabled:opacity-60 inline-flex items-center justify-center gap-2 transition-colors duration-150"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            <span>{loading ? 'Memproses…' : 'Masuk ke Seller Center'}</span>
          </button>
        </form>

        {/* Quick Demo Login */}
        <div className="pt-4 border-t border-slate-200 space-y-2.5">
          <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-slate-500">
            <ShieldCheck className="w-4 h-4 text-slate-600" aria-hidden="true" />
            <span>Login Cepat Mode Demo (Tanpa Supabase)</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => doLogin({ demo_role: 'owner' })}
              className="py-2 px-2 rounded-xl text-xs font-semibold bg-[#F4F2ED] text-[#141413] hover:bg-[#EAE6DD] border border-[#E6E3DC] transition-colors duration-150"
            >
              Owner
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => doLogin({ demo_role: 'admin_gudang' })}
              className="py-2 px-2 rounded-xl text-xs font-semibold bg-amber-50 text-amber-900 hover:bg-amber-100 border border-amber-200 transition-colors duration-150"
            >
              Admin Gudang
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => doLogin({ demo_role: 'admin_cs' })}
              className="py-2 px-2 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200 transition-colors duration-150"
            >
              Admin CS
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
