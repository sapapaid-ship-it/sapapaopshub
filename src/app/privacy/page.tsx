import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { TENANT_CONFIG } from '@/lib/tenant-config';

export const metadata: Metadata = {
  title: TENANT_CONFIG.isCommercial
    ? `Privacy Policy — ${TENANT_CONFIG.appName}`
    : 'Privacy Policy — SAPAPA.ID & SAPAOPSHUB',
  description: TENANT_CONFIG.isCommercial
    ? `Official Privacy Policy of ${TENANT_CONFIG.appName} detailing how seller order, inventory, and analytics data is isolated and secured.`
    : 'Official Privacy Policy of SAPAPA.ID detailing how internal order, inventory, and advertising analytics data is handled securely.',
};

export default function PrivacyPolicyPage() {
  if (TENANT_CONFIG.isCommercial) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-[#FAF9F6] to-[#F2EEE6] text-[#171615] py-10 px-4 sm:px-6">
        <div className="max-w-3xl mx-auto bg-white rounded-3xl border border-[#E5E1D8] p-7 sm:p-10 space-y-6 shadow-xs">
          <div className="flex items-center justify-between gap-3 border-b border-[#EFECE4] pb-5">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-6 h-6 text-[#1C1B19]" />
              <div>
                <h1 className="text-xl sm:text-2xl font-bold text-[#141413]">Privacy Policy</h1>
                <p className="text-xs text-[#6B675E]">
                  {TENANT_CONFIG.appName} ({TENANT_CONFIG.tenantName}) · Dedicated Seller Workspace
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
              <h2 className="text-base font-bold text-[#141413]">1. Isolasi Data Dedicated</h2>
              <p>
                Workspace <strong>{TENANT_CONFIG.appName}</strong> untuk{' '}
                <strong>{TENANT_CONFIG.tenantName}</strong> berjalan pada database dan server
                terpisah (<em>single-tenant dedicated</em>). Data pesanan, HPP, stok, pelanggan,
                dan kredensial marketplace Anda tidak pernah dicampur atau dibagikan ke seller lain.
              </p>
            </section>
            <section className="space-y-1.5">
              <h2 className="text-base font-bold text-[#141413]">2. Penggunaan Data API Marketplace</h2>
              <p>
                Saat Anda menghubungkan akun TikTok Shop atau Shopee Open Platform, aplikasi hanya
                mengakses data operasional toko Anda (pesanan, resi, stok SKU, retur, settlement,
                dan iklan) murni untuk kebutuhan operasional gudang, sinkronisasi stok, dan laporan
                internal toko Anda.
              </p>
            </section>
            <section className="space-y-1.5">
              <h2 className="text-base font-bold text-[#141413]">3. Keamanan &amp; Kontrol Akses</h2>
              <p>
                Seluruh komunikasi terenkripsi HTTPS/TLS, webhook diverifikasi HMAC-SHA256, sesi
                menggunakan HTTP-only signed cookie, serta kontrol akses berbasis role (RBAC).
                Token OAuth disimpan di sisi server dan tidak pernah terekspos ke browser publik.
              </p>
            </section>
            <section className="space-y-1.5">
              <h2 className="text-base font-bold text-[#141413]">4. Kontak Dukungan</h2>
              <p>
                Pertanyaan mengenai privasi atau permintaan penghapusan data dapat dikirim ke{' '}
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
            <ShieldCheck className="w-6 h-6 text-[#1C1B19]" />
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-[#141413]">Privacy Policy</h1>
              <p className="text-xs text-[#6B675E]">
                SAPAPA.ID &amp; SAPAOPSHUB · Last Updated: December 23, 2026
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
            <h2 className="text-base font-bold text-[#141413]">1. Scope &amp; Purpose</h2>
            <p>
              SAPAOPSHUB (<strong>https://ops.sapapa.id</strong>) is a private, in-house
              operations and analytics application owned and operated solely by{' '}
              <strong>SAPAPA.ID</strong> (Gilfan Fawaz Rasidin, NIB 1412260106516, Soreang,
              Bandung, Indonesia). We do not sell, rent, or redistribute data to third parties.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-bold text-[#141413]">
              2. Marketplace &amp; Advertising API Data Usage
            </h2>
            <p>
              When authorized by our own business accounts on TikTok Shop, TikTok For Business /
              Marketing API, and Shopee Open Platform, SAPAOPSHUB accesses only store-owned
              operational data — including order identifiers, shipment tracking numbers, SKU
              inventory levels, settlement fee breakdowns, and campaign advertising spend/ROAS
              metrics — strictly for internal warehouse fulfillment, stock synchronization, and
              financial accounting.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-bold text-[#141413]">3. Data Security &amp; Access Control</h2>
            <p>
              All endpoints enforce HTTPS/TLS encryption, HMAC-SHA256 webhook signature verification,
              HTTP-only signed session cookies, and role-based access control (RBAC) restricted to
              authorized SAPAPA.ID personnel. OAuth tokens are stored server-side and never exposed
              to public browsers.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-base font-bold text-[#141413]">4. Data Retention &amp; Contact</h2>
            <p>
              Operational records are retained only as long as required for fulfillment auditing,
              tax compliance, and store reconciliation. For privacy or data deletion requests,
              contact our team at{' '}
              <a href="mailto:admin@sapapa.id" className="font-semibold text-[#141413] underline">
                admin@sapapa.id
              </a>{' '}
              or +62 898-8489-877 (Kp. Sindang Mulya RT 003/RW 019, Desa Karamat Mulya, Kec.
              Soreang, Kab. Bandung, Jawa Barat 40914, Indonesia).
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
