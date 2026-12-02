import type { Metadata } from 'next';
import './globals.css';
import AppShell from '@/components/AppShell';

export const metadata: Metadata = {
  title: 'SAPAPA Ops Hub — Operasional Toko Fashion',
  description:
    'Dashboard operasional toko fashion multi-channel (Shopee, TikTok Shop, Lazada, Reseller) tanpa API key marketplace.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id">
      <body className="antialiased bg-slate-50 text-slate-900">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
