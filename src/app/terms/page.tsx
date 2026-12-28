import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, FileText } from 'lucide-react';
import { TENANT_CONFIG } from '@/lib/tenant-config';

export const metadata: Metadata = {
  title: TENANT_CONFIG.isCommercial
    ? `Terms of Service — ${TENANT_CONFIG.appName}`
    : 'Terms of Service — SAPAPA.ID & SAPAOPSHUB',
  description: TENANT_CONFIG.isCommercial
    ? `Terms of Service for ${TENANT_CONFIG.appName} omnichannel seller operations platform.`
    : 'Terms of Service for SAPAPA.ID official website and in-house operations portal.',
};

export default function TermsPage() {
  if (TENANT_CONFIG.isCommercial) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-[#FAF9F6] to-[#F2EEE6] text-[#171615] py-10 px-4 sm:px-6">
        <div className="max-w-3xl mx-auto bg-white rounded-3xl border border-[#E5E1D8] p-7 sm:p-10 space-y-6 shadow-xs">
          <div className="flex items-center justify-between gap-3 border-b border-[#EFECE4] pb-5">
            <div className="flex items-center gap-2.5">
              <FileText className="w-6 h-6 text-[#1C1B19]" />
              <div>
                <h1 className="text-xl sm:text-2xl font-bold text-[#141413]">Terms of Service</h1>
                <p className="text-xs text-[#6B675E]">
                  {TENANT_CONFIG.appName} ({TENANT_CONFIG.tenantName})
                </p>
              </div>
            </div>
            <Link
              href="/login"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#524F48] hover:text-[#141413]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Kembali ke Login
            </Link>
          </div>

          <div className="space-y-4 text-sm text-[#4A4740] leading-relaxed">
            <section className="space-y-1.5">
              <h2 className="text-base font-bold text-[#141413]">1. Ruang Lingkup Layanan</h2>
              <p>
                <strong>{TENANT_CONFIG.appName}</strong> menyediakan workspace operasional omnichannel
                dedicated bagi <strong>{TENANT_CONFIG.tenantName}</strong> untuk manajemen pesanan,
                cetak resi, scanner gudang, validasi retur, sinkronisasi stok, dan laporan harian.
              </p>
            </section>
            <section className="space-y-1.5">
              <h2 className="text-base font-bold text-[#141413]">2. Kepemilikan Data</h2>
              <p>
                Seluruh data bisnis yang tersimpan di workspace ini sepenuhnya milik{' '}
                <strong>{TENANT_CONFIG.tenantName}</strong> dan dapat diexport kapan saja oleh akun
                Owner.
              </p>
            </section>
            <section className="space-y-1.5">
              <h2 className="text-base font-bold text-[#141413]">3. Kontak</h2>
              <p>
                Pertanyaan mengenai layanan atau perpanjangan langganan dapat dikirim ke{' '}
                <a
                  href={`mailto:${TENANT_CONFIG.supportEmail}`}
                  className="font-semibold text-[#141413] underline"
                >
                  {TENANT_CONFIG.supportEmail}
                </a>
                .
              </p>
            </section>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-[#FAF9F6] to-[#F2EEE6] text-[#171615] py-10 px-4 sm:px-6">
      <div className="max-w-3xl mx-auto bg-white rounded-3xl border border-[#E5E1D8] p-7 sm:p-10 space-y-6 shadow-xs">
        <div className="flex items-center justify-between gap-3 border-b border-[#EFECE4] pb-5">
          <div className="flex items-center gap-2.5">
            <FileText className="w-6 h-6 text-[#1C1B19]" />
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-[#141413]">Terms of Service</h1>
              <p className="text-xs text-[#6B675E]">
                SAPAPA.ID &amp; SAPAOPSHUB · Effective December 23, 2026
              </p>
            </div>
          </div>
          <Link
            href="/company"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#524F48] hover:text-[#141413]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to SAPAPA.ID
          </Link>
        </div>

        <div className="space-y-4 text-sm text-[#4A4740] leading-relaxed">
          <section className="space-y-1.5">
            <h2 className="text-base font-bold text-[#141413]">1. Official Brand Website &amp; Portal</h2>
            <p>
              Public pages on <strong>https://ops.sapapa.id</strong> present company profile,
              apparel product collections, and contact information for <strong>SAPAPA.ID</strong>{' '}
              (NIB 1412260106516). The authenticated staff portal is restricted strictly to
              authorized employees and management of SAPAPA.ID.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-bold text-[#141413]">2. Purchases &amp; Wholesale Orders</h2>
            <p>
              Retail purchases of SAPAPA.ID products are governed by the respective official
              marketplace terms (TikTok Shop Indonesia and Shopee Indonesia). Wholesale and reseller
              orders placed directly with our Bandung office are confirmed via official SAPAPA.ID
              invoices.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-bold text-[#141413]">3. Contact</h2>
            <p>
              Questions regarding these terms may be sent to{' '}
              <a href="mailto:admin@sapapa.id" className="font-semibold text-[#141413] underline">
                admin@sapapa.id
              </a>
              .
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
