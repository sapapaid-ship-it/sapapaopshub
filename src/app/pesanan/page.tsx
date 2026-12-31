'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ShoppingBag,
  ScanBarcode,
  AlertTriangle,
  PackageCheck,
} from 'lucide-react';
import { fetchSessionMe } from '@/lib/client-cache';
import DaftarPesananSellerCenter from '@/components/orders/DaftarPesananSellerCenter';

interface WorkflowBadgeCounts {
  outbound_today: number;
  late_cancel_count: number;
  red_validation_count: number;
  green_today_count: number;
}

let cachedWorkflowBadges: { data: WorkflowBadgeCounts; expiresAt: number } | null = null;

export default function PesananPage() {
  const router = useRouter();
  const [canWrite, setCanWrite] = useState(true);
  const [isOwner, setIsOwner] = useState(false);
  const [badges, setBadges] = useState<WorkflowBadgeCounts | null>(
    () => (cachedWorkflowBadges && cachedWorkflowBadges.expiresAt > Date.now() ? cachedWorkflowBadges.data : null)
  );

  useEffect(() => {
    fetchSessionMe().then((u) => {
      if (!u) return;
      if (u.role === 'owner') {
        setIsOwner(true);
        setCanWrite(true);
      } else if (u.role === 'viewer') {
        setIsOwner(true);
        setCanWrite(false);
      } else {
        setIsOwner(false);
        setCanWrite(u.permissions?.includes('resi') ?? false);
      }
    });

    if (cachedWorkflowBadges && cachedWorkflowBadges.expiresAt > Date.now()) {
      return;
    }

    // Beri ruang penuh pada request utama Daftar Pesanan terlebih dahulu agar DB tidak berebut CPU
    const timer = setTimeout(() => {
      fetch('/api/resi/workflow?summary_only=1', { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => {
          if (j?.ok && j.summary) {
            const next: WorkflowBadgeCounts = {
              outbound_today: Number(j.summary.outbound_today ?? 0),
              late_cancel_count: Number(j.summary.late_cancel_count ?? 0),
              red_validation_count: Number(j.summary.red_validation_count ?? 0),
              green_today_count: Number(j.summary.green_today_count ?? 0),
            };
            cachedWorkflowBadges = { data: next, expiresAt: Date.now() + 90_000 };
            setBadges(next);
          }
        })
        .catch(() => {});
    }, 900);

    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="space-y-5">
      {/* Header Terpisah namun 100% Terintegrasi dengan Stasiun Scanner Gudang */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-bold mb-1.5">
            <ShoppingBag className="w-3.5 h-3.5" />
            Seller Center · Tahap 1 Alur Gudang
          </div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Daftar Pesanan &amp; Cetak Resi Otomatis
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {isOwner
              ? 'Pantau pesanan live, rincian biaya marketplace, margin riil, dan cetak resi resmi terurut per barang/warna/SKU — terintegrasi langsung ke Scanner Gudang.'
              : 'Pantau pesanan live, status cetak label, dan cetak resi resmi terurut per barang/warna/SKU — terintegrasi langsung ke Scanner Gudang.'}
          </p>
        </div>

        {/* Shortcut Cepat Terintegrasi ke /resi */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Link
            href="/resi?tab=outbound"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#33312D] hover:to-[#1E1D1B] text-[#FAF9F6] text-xs font-semibold shadow-xs transition-colors"
          >
            <ScanBarcode className="w-4 h-4 text-stone-300" />
            <span>Scan Resi Terkirim</span>
            {badges && (
              <span className="ml-0.5 px-1.5 py-0.5 rounded-md bg-white/15 text-[10px] tabular-nums">
                {badges.outbound_today}
              </span>
            )}
          </Link>

          <Link
            href="/resi?tab=batal_telat"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border bg-white hover:bg-[#F3F0EA] border-[#E2DDD3] text-slate-800 text-xs font-semibold transition-colors"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-slate-500" />
            <span>Cek Batal Telat</span>
            {badges && badges.late_cancel_count > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-600 text-white text-[10px] tabular-nums">
                {badges.late_cancel_count}
              </span>
            )}
          </Link>

          <Link
            href="/resi?tab=validasi"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border bg-white hover:bg-[#F3F0EA] border-[#E2DDD3] text-slate-800 text-xs font-semibold transition-colors"
          >
            <PackageCheck className="w-3.5 h-3.5 text-slate-500" />
            <span>Validasi Retur &amp; Batal</span>
            {badges && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                  badges.red_validation_count > 0
                    ? 'bg-rose-600/90 text-white'
                    : 'bg-emerald-600/90 text-white'
                }`}
              >
                {badges.red_validation_count > 0
                  ? `${badges.red_validation_count} Merah`
                  : 'Semua Hijau'}
              </span>
            )}
          </Link>
        </div>
      </div>

      {/* Daftar Pesanan Seller Center */}
      <DaftarPesananSellerCenter
        canWrite={canWrite}
        onOpenScanner={() => router.push('/resi?tab=outbound')}
        onOpenReturns={() => router.push('/resi?tab=validasi')}
      />
    </div>
  );
}
