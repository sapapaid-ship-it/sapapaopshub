import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Globe,
  Layers,
  Mail,
  MapPin,
  Package,
  Phone,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Truck,
} from 'lucide-react';

export const metadata: Metadata = {
  title: 'SAPAPA.ID — Contemporary Indonesian Fashion & Apparel Brand | Bandung',
  description:
    'SAPAPA.ID is a registered Indonesian fashion and outerwear brand based in Bandung (NIB 1412260106516), delivering contemporary daily wear, sherpa outerwear, and direct-to-consumer retail across TikTok Shop, Shopee, and nationwide resellers.',
};

const PRODUCT_COLLECTIONS = [
  {
    code: 'SRP-01',
    name: 'Zipper Crop Sherpa Series',
    category: 'Signature Outerwear',
    sizes: 'S/M · L/XL',
    colors: 'Bone White, Cream, Charcoal, Espresso',
    description:
      'Plush double-faced sherpa crop jacket tailored for daily layering with heavy-duty metal zip hardware and breathable cotton inner lining.',
    priceRange: 'Rp 129.000 – Rp 149.000',
  },
  {
    code: 'CTZ-02',
    name: 'Coat Saku Zipper Utility',
    category: 'Structured Outerwear',
    sizes: 'M · L · XL',
    colors: 'Black, Khaki, Army, Dark Grey',
    description:
      'Clean-silhouette utility coat featuring deep zip pockets, structured collar construction, and reinforced stitching produced in our Bandung garment line.',
    priceRange: 'Rp 119.000 – Rp 145.000',
  },
  {
    code: 'FIT-33',
    name: '33 Fit Everyday Collection',
    category: 'Core Daily Wear',
    sizes: 'M · L · XL · XXL',
    colors: 'Maroon, Black, Broken White, Sage',
    description:
      'Our highest-volume relaxed everyday essentials designed for tropical comfort, durable colorfast knit fabrics, and consistent sizing across batches.',
    priceRange: 'Rp 65.000 – Rp 89.000',
  },
  {
    code: 'BRT-04',
    name: 'Barton & Streetwear Capsule',
    category: 'Casual Streetwear',
    sizes: 'S/M · L/XL · Kids',
    colors: 'Cream, Black, Navy, Light Grey',
    description:
      'Versatile unisex tops and outerwear crafted for retail customers on TikTok Shop & Shopee as well as wholesale reseller partners across Indonesia.',
    priceRange: 'Rp 79.000 – Rp 119.000',
  },
];

const OPS_CAPABILITIES = [
  {
    icon: ShoppingBag,
    title: 'Omnichannel Order Management',
    desc: 'Centralized order processing for SAPAPA.ID official stores across TikTok Shop Indonesia, Shopee Indonesia, and wholesale reseller invoices.',
  },
  {
    icon: Truck,
    title: 'Warehouse Fulfillment & Shipping Labels',
    desc: 'SKU-sorted A6 thermal shipping label generation, barcode outbound scanning, courier handover manifests, and physical return QC verification.',
  },
  {
    icon: Layers,
    title: 'Real-Time Multi-Channel Stock Sync',
    desc: 'Single warehouse master inventory automatically synchronized across connected marketplace storefronts with safety buffers to prevent overselling.',
  },
  {
    icon: ShieldCheck,
    title: 'Direct Advertiser Performance Analytics',
    desc: 'In-house advertising analytics consolidating TikTok Ads Manager and GMV Max spend, ROAS, and unit-level net profit margins strictly for SAPAPA.ID.',
  },
];

export default function PublicCompanyPage() {
  return (
    <div className="min-h-screen bg-gradient-to-b from-[#FAF9F6] via-[#F7F4EE] to-[#F2EEE6] text-[#171615]">
      {/* Top Public Navigation */}
      <header className="sticky top-0 z-30 bg-[#FAF9F6]/90 backdrop-blur-md border-b border-[#E5E1D8]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link href="/company" className="flex items-center gap-2.5">
            <img
              src="/icon-512.png"
              alt="SAPAPA.ID Logo"
              className="w-9 h-9 rounded-xl border border-[#E5E1D8] bg-[#171615] object-contain p-0.5"
            />
            <div>
              <span className="block text-sm font-bold tracking-tight text-[#141413] leading-none">
                SAPAPA.ID
              </span>
              <span className="block text-[10px] font-medium text-[#6B675E] mt-0.5">
                Fashion Apparel &amp; Retail · Bandung
              </span>
            </div>
          </Link>

          <nav
            aria-label="Public navigation"
            className="hidden md:flex items-center gap-6 text-xs font-semibold text-[#524F48]"
          >
            <a href="#about" className="hover:text-[#141413] transition-colors">
              About Us
            </a>
            <a href="#products" className="hover:text-[#141413] transition-colors">
              Products
            </a>
            <a href="#platform" className="hover:text-[#141413] transition-colors">
              Ops Platform
            </a>
            <a href="#contact" className="hover:text-[#141413] transition-colors">
              Company &amp; Contact
            </a>
            <Link href="/privacy" className="hover:text-[#141413] transition-colors">
              Privacy Policy
            </Link>
          </nav>

          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1C1B19] hover:bg-[#2F2D29] text-[#FAF9F6] text-xs font-semibold transition-colors shadow-xs"
          >
            <span>Staff Portal Login</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-12 pb-14 sm:pt-16 sm:pb-20">
          <div className="rounded-3xl bg-gradient-to-br from-[#1D1C1A] via-[#262420] to-[#151412] text-[#FAF9F6] p-7 sm:p-12 border border-[#2F2D29] shadow-lg overflow-hidden relative">
            <div className="max-w-3xl space-y-5 relative z-10">
              <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full bg-white/10 border border-white/15 text-[11px] font-semibold text-[#E8E2D6]">
                <Sparkles className="w-3.5 h-3.5 text-[#E6C78A]" />
                <span>Registered Indonesian Apparel Brand · NIB 1412260106516</span>
              </div>

              <h1 className="text-3xl sm:text-5xl font-bold tracking-tight leading-[1.12] text-[#FAF9F6]">
                Contemporary Outerwear &amp; Daily Fashion Crafted in Bandung, Indonesia.
              </h1>

              <p className="text-sm sm:text-base text-[#CFCAC0] leading-relaxed max-w-2xl">
                <strong className="text-white">SAPAPA.ID</strong> designs, produces, and distributes
                everyday apparel, sherpa jackets, utility coats, and streetwear directly to
                customers across Indonesia through our official{' '}
                <strong className="text-white">TikTok Shop</strong> and{' '}
                <strong className="text-white">Shopee</strong> storefronts as well as authorized
                reseller partners. This domain also hosts{' '}
                <strong className="text-white">SAPAPA Ops Hub</strong>, our proprietary in-house
                fulfillment, inventory, and advertising analytics system.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <a
                  href="#products"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#FAF9F6] hover:bg-white text-[#171615] text-xs sm:text-sm font-bold transition-colors"
                >
                  <ShoppingBag className="w-4 h-4" />
                  Explore Our Products
                </a>
                <a
                  href="#contact"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-[#FAF9F6] text-xs sm:text-sm font-semibold transition-colors"
                >
                  <Building2 className="w-4 h-4" />
                  Company &amp; Legal Info
                </a>
              </div>
            </div>

            {/* Key Facts Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-10 pt-7 border-t border-white/10">
              <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-4">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#B8B2A7]">
                  Business Type
                </p>
                <p className="mt-1 text-sm sm:text-base font-bold text-white">
                  Direct Retail &amp; Apparel Brand
                </p>
                <p className="text-[11px] text-[#ACA69B] mt-0.5">eCommerce &amp; Wholesale</p>
              </div>
              <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-4">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#B8B2A7]">
                  Production Hub
                </p>
                <p className="mt-1 text-sm sm:text-base font-bold text-white">
                  Bandung, West Java
                </p>
                <p className="text-[11px] text-[#ACA69B] mt-0.5">Indonesia (40914)</p>
              </div>
              <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-4">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#B8B2A7]">
                  Official Sales Channels
                </p>
                <p className="mt-1 text-sm sm:text-base font-bold text-white">
                  TikTok Shop &amp; Shopee
                </p>
                <p className="text-[11px] text-[#ACA69B] mt-0.5">+ Reseller Distribution</p>
              </div>
              <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-4">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[#B8B2A7]">
                  Business Registration
                </p>
                <p className="mt-1 text-sm sm:text-base font-bold font-mono text-white">
                  NIB 1412260106516
                </p>
                <p className="text-[11px] text-[#ACA69B] mt-0.5">OSS Republic of Indonesia</p>
              </div>
            </div>
          </div>
        </section>

        {/* About SAPAPA.ID */}
        <section id="about" className="max-w-6xl mx-auto px-4 sm:px-6 pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 space-y-3">
              <p className="text-[11px] font-bold uppercase tracking-widest text-[#6B675E]">
                About SAPAPA.ID
              </p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#141413]">
                From Local Garment Workshop to Nationwide Omnichannel Brand.
              </h2>
            </div>
            <div className="lg:col-span-7 bg-white rounded-2xl border border-[#E5E1D8] p-6 sm:p-7 space-y-4 text-sm text-[#4A4740] leading-relaxed shadow-2xs">
              <p>
                Founded and operated in Soreang, Kabupaten Bandung — Indonesia&apos;s textile and
                apparel manufacturing center — <strong className="text-[#141413]">SAPAPA.ID</strong>{' '}
                focuses on accessible, high-repeat-purchase outerwear, everyday knitwear, and
                casual fashion tailored for Indonesian consumers.
              </p>
              <p>
                We manage end-to-end apparel operations in-house: partnering directly with Bandung
                garment ateliers, performing multi-stage quality control at our Soreang fulfillment
                warehouse, livestreaming daily product showcases on TikTok Shop, and fulfilling
                hundreds of direct-to-consumer and reseller orders every day via J&amp;T Express,
                GoTo Logistics (GTL), and SiCepat.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                {[
                  '100% Owned Brand & Direct Inventory',
                  'Daily Live Commerce & GMV Max Campaigns',
                  'Same-Day Warehouse QC & Dispatch',
                ].map((point) => (
                  <div
                    key={point}
                    className="flex items-start gap-2 rounded-xl bg-[#FAF9F6] border border-[#EFECE4] p-3 text-xs font-semibold text-[#1C1B19]"
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <span>{point}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Product Collections */}
        <section id="products" className="max-w-6xl mx-auto px-4 sm:px-6 pb-16">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-widest text-[#6B675E]">
                Product Catalog
              </p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#141413] mt-1">
                Our Signature Apparel Collections
              </h2>
            </div>
            <p className="text-xs text-[#6B675E] max-w-md">
              Available for retail purchase on our official TikTok Shop &amp; Shopee stores, and in
              wholesale bundles for verified Indonesian resellers.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {PRODUCT_COLLECTIONS.map((item) => (
              <article
                key={item.code}
                className="bg-white rounded-2xl border border-[#E5E1D8] p-6 flex flex-col justify-between gap-4 hover:border-[#CFC9BC] transition-colors shadow-2xs"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-[#F4F1EA] border border-[#E5E1D8] text-[10.5px] font-bold text-[#3F3C37]">
                      {item.category}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-[#7D786E]">
                      LINE {item.code}
                    </span>
                  </div>

                  <div>
                    <h3 className="text-lg font-bold text-[#141413]">{item.name}</h3>
                    <p className="text-xs sm:text-sm text-[#524F48] mt-1.5 leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                </div>

                <div className="pt-4 border-t border-[#EFECE4] grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <span className="block text-[#858076] font-medium">Available Sizes</span>
                    <span className="font-semibold text-[#1C1B19]">{item.sizes}</span>
                  </div>
                  <div>
                    <span className="block text-[#858076] font-medium">Colorways</span>
                    <span className="font-semibold text-[#1C1B19]">{item.colors}</span>
                  </div>
                  <div className="sm:text-right">
                    <span className="block text-[#858076] font-medium">Retail Range</span>
                    <span className="font-bold text-[#1C1B19] tabular-nums">
                      {item.priceRange}
                    </span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* SAPAPA Ops Hub Platform Overview */}
        <section id="platform" className="max-w-6xl mx-auto px-4 sm:px-6 pb-16">
          <div className="bg-white rounded-3xl border border-[#E5E1D8] p-6 sm:p-9 space-y-6 shadow-2xs">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-2xl space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-widest text-[#6B675E]">
                  Internal Technology · SAPAPA Ops Hub
                </p>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#141413]">
                  Proprietary In-House Seller ERP &amp; Advertising Analytics
                </h2>
                <p className="text-xs sm:text-sm text-[#524F48] leading-relaxed">
                  <strong>SAPAPA Ops Hub</strong> (`ops.sapapa.id`) is a private, single-tenant
                  operational web application built exclusively for SAPAPA.ID&apos;s internal
                  warehouse, finance, and marketing team. Authenticated staff access operational
                  dashboards via secure role-based login, while marketplace API integrations
                  synchronize only our own authorized store data.
                </p>
              </div>
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#1C1B19] hover:bg-[#2F2D29] text-[#FAF9F6] text-xs font-semibold shrink-0"
              >
                <Package className="w-3.5 h-3.5" />
                Authorized Staff Login
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {OPS_CAPABILITIES.map((cap) => {
                const Icon = cap.icon;
                return (
                  <div
                    key={cap.title}
                    className="rounded-2xl bg-[#FAF9F6] border border-[#EFECE4] p-5 flex items-start gap-3.5"
                  >
                    <div className="w-10 h-10 rounded-xl bg-[#1C1B19] text-[#FAF9F6] flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-[#141413]">{cap.title}</h3>
                      <p className="text-xs text-[#524F48] mt-1 leading-relaxed">{cap.desc}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Official Company & Contact Section */}
        <section id="contact" className="max-w-6xl mx-auto px-4 sm:px-6 pb-16">
          <div className="rounded-3xl bg-gradient-to-br from-[#F4F1EA] to-[#EAE5DB] border border-[#DDD7CB] p-6 sm:p-9">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 space-y-3">
                <p className="text-[11px] font-bold uppercase tracking-widest text-[#6B675E]">
                  Company &amp; Contact Information
                </p>
                <h2 className="text-2xl font-bold tracking-tight text-[#141413]">
                  Verified Business Identity — SAPAPA.ID
                </h2>
                <p className="text-xs sm:text-sm text-[#524F48] leading-relaxed">
                  For wholesale reseller partnerships, garment supplier inquiries, marketplace API
                  verification, or customer support, reach our official office team directly.
                </p>
              </div>

              <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
                <div className="bg-white rounded-2xl border border-[#E5E1D8] p-4 space-y-1">
                  <div className="flex items-center gap-1.5 text-[#6B675E] font-semibold">
                    <Building2 className="w-3.5 h-3.5" />
                    <span>Legal Entity &amp; NIB</span>
                  </div>
                  <p className="font-bold text-[#141413] text-sm">SAPAPA.ID</p>
                  <p className="text-[#524F48]">Owner: Gilfan Fawaz Rasidin</p>
                  <p className="font-mono text-[11px] text-[#524F48]">NIB: 1412260106516</p>
                </div>

                <div className="bg-white rounded-2xl border border-[#E5E1D8] p-4 space-y-1">
                  <div className="flex items-center gap-1.5 text-[#6B675E] font-semibold">
                    <Mail className="w-3.5 h-3.5" />
                    <span>Official Business Email</span>
                  </div>
                  <a
                    href="mailto:admin@sapapa.id"
                    className="block font-bold text-[#141413] text-sm hover:underline"
                  >
                    admin@sapapa.id
                  </a>
                  <p className="text-[#524F48]">Operational &amp; API Support</p>
                </div>

                <div className="bg-white rounded-2xl border border-[#E5E1D8] p-4 space-y-1">
                  <div className="flex items-center gap-1.5 text-[#6B675E] font-semibold">
                    <Phone className="w-3.5 h-3.5" />
                    <span>Phone &amp; WhatsApp Business</span>
                  </div>
                  <p className="font-bold text-[#141413] text-sm">+62 898-8489-877</p>
                  <p className="text-[#524F48]">Mon – Sat, 08:00 – 17:00 WIB</p>
                </div>

                <div className="bg-white rounded-2xl border border-[#E5E1D8] p-4 space-y-1">
                  <div className="flex items-center gap-1.5 text-[#6B675E] font-semibold">
                    <Store className="w-3.5 h-3.5" />
                    <span>Official Channels &amp; Website</span>
                  </div>
                  <p className="font-bold text-[#141413] text-sm">TikTok Shop &amp; Shopee</p>
                  <p className="inline-flex items-center gap-1 text-[#524F48]">
                    <Globe className="w-3 h-3" />
                    https://ops.sapapa.id
                  </p>
                </div>

                <div className="sm:col-span-2 bg-white rounded-2xl border border-[#E5E1D8] p-4 space-y-1">
                  <div className="flex items-center gap-1.5 text-[#6B675E] font-semibold">
                    <MapPin className="w-3.5 h-3.5" />
                    <span>Headquarters &amp; Fulfillment Warehouse Address</span>
                  </div>
                  <p className="font-semibold text-[#141413]">
                    Kp. Sindang Mulya RT 003 / RW 019, Desa Karamat Mulya, Kec. Soreang, Kabupaten
                    Bandung, Jawa Barat 40914, Indonesia
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-[#E5E1D8] bg-[#FAF9F6]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-7 flex flex-wrap items-center justify-between gap-4 text-xs text-[#6B675E]">
          <div>
            <span className="font-bold text-[#141413]">SAPAPA.ID</span> · Registered Business
            Seller (NIB 1412260106516) · Bandung, Indonesia
          </div>
          <div className="flex flex-wrap items-center gap-5 font-semibold">
            <Link href="/privacy" className="hover:text-[#141413]">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-[#141413]">
              Terms of Service
            </Link>
            <a href="mailto:admin@sapapa.id" className="hover:text-[#141413]">
              admin@sapapa.id
            </a>
            <Link href="/login" className="text-[#141413] hover:underline">
              Staff Portal →
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
