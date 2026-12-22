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

export default function PesananPage() {
  const router = useRouter();
  const [canWrite, setCanWrite] = useState(true);
  const [badges, setBadges] = useState<WorkflowBadgeCounts | null>(null);

  useEffect(() => {
    fetchSessionMe().then((u) => {
      if (!u) return;
      if (u.role === 'owner') {
        setCanWrite(true);
      } else {
        setCanWrite(u.permissions?.includes('resi') ?? false);
      }
    });

    fetch('/api/resi/workflow?summary_only=1', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (j?.ok && j.summary) {
          setBadges({
            outbound_today: Number(j.summary.outbound_today ?? 0),
            late_cancel_count: Number(j.summary.late_cancel_count ?? 0),
            red_validation_count: Number(j.summary.red_validation_count ?? 0),
            green_today_count: Number(j.summary.green_today_count ?? 0),
          });
        }
      })
      .catch(() => {});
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
            Pantau pesanan live, rincian biaya marketplace, margin riil, dan cetak resi resmi terurut per barang/warna/SKU — terintegrasi langsung ke Scanner Gudang.
          </p>
        </div>

        {/* Shortcut Cepat Terintegrasi ke /resi */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Link
            href="/resi?tab=outbound"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-xs transition-colors"
          >
            <ScanBarcode className="w-4 h-4 text-emerald-400" />
            <span>Scan Resi Terkirim</span>
            {badges && (
              <span className="ml-0.5 px-1.5 py-0.5 rounded-md bg-white/15 text-[10px] tabular-nums">
                {badges.outbound_today}
              </span>
            )}
          </Link>

          <Link
            href="/resi?tab=batal_telat"
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition-colors ${
              (badges?.late_cancel_count ?? 0) > 0
                ? 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-900'
                : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
            <span>Cek Batal Telat</span>
            {badges && badges.late_cancel_count > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-600 text-white text-[10px] tabular-nums">
                {badges.late_cancel_count}
              </span>
            )}
          </Link>

          <Link
            href="/resi?tab=validasi"
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition-colors ${
              (badges?.red_validation_count ?? 0) > 0
                ? 'bg-rose-50 hover:bg-rose-100 border-rose-300 text-rose-800'
                : 'bg-emerald-50 hover:bg-emerald-100 border-emerald-200 text-emerald-800'
            }`}
          >
            <PackageCheck className="w-3.5 h-3.5" />
            <span>Validasi Retur &amp; Batal</span>
            {badges && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                  badges.red_validation_count > 0
                    ? 'bg-rose-600 text-white'
                    : 'bg-emerald-600 text-white'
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
