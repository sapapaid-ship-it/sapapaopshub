import type { Metadata } from 'next';
import './globals.css';
import AppShell from '@/components/AppShell';

export const metadata: Metadata = {
  title: 'SAPAPA Seller Center — Operasional Toko Fashion',
  description:
    'Seller Center operasional toko fashion multi-channel (Shopee, TikTok Shop, Lazada, Reseller) tanpa API key marketplace.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id">
      <body className="antialiased bg-[#f6f6f7] text-[#141518]">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
