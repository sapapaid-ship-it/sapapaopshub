export type PermissionKey =
  | 'dashboard'
  | 'resi'
  | 'fulfillment'
  | 'upload'
  | 'integrasi'
  | 'produk'
  | 'stok'
  | 'konveksi'
  | 'operasional'
  | 'crm'
  | 'absensi'
  | 'rekonsiliasi'
  | 'biaya'
  | 'keuangan'
  | 'users';

export interface PermissionDefinition {
  key: PermissionKey;
  label: string;
  description: string;
  section: string;
  href: string;
  owner_only?: boolean;
}

export const OWNER_ONLY_PERMISSIONS: PermissionKey[] = [
  'keuangan',
  'biaya',
  'users',
];

export const OWNER_ONLY_PERMISSION_SET = new Set<PermissionKey>(OWNER_ONLY_PERMISSIONS);

export interface RoleDefinition {
  slug: string;
  label: string;
  description: string;
  permissions: PermissionKey[];
  is_system: boolean;
}

export const PERMISSION_CATALOG: PermissionDefinition[] = [
  {
    key: 'dashboard',
    label: 'Beranda Seller',
    description: 'Ringkasan KPI harian, omzet, paket & filter per toko',
    section: 'Utama',
    href: '/',
  },
  {
    key: 'resi',
    label: 'Pesanan, Resi & Scanner Gudang',
    description: 'Daftar pesanan Seller Center, cetak resi urut SKU, scan keluar, cek batal telat & validasi fisik retur',
    section: 'Pesanan & Pengiriman',
    href: '/resi',
  },
  {
    key: 'fulfillment',
    label: 'Gudang WMS (Picklist & Video Pack)',
    description: 'Batch picklist per rak, scan-to-pack + rekam video bukti & manifest kurir',
    section: 'Pesanan & Pengiriman',
    href: '/fulfillment',
  },
  {
    key: 'upload',
    label: 'Upload Data (Excel / PDF Label)',
    description: 'Upload pesanan marketplace, PDF label resi & foto nota',
    section: 'Pesanan & Pengiriman',
    href: '/upload',
  },
  {
    key: 'integrasi',
    label: 'Omnichannel & Sync API',
    description: 'Koneksi toko Shopee/TikTok, SKU mapping, bundling & sinkronisasi stok',
    section: 'Omnichannel',
    href: '/integrasi',
  },
  {
    key: 'produk',
    label: 'Master Produk & Katalog',
    description: 'Master produk live & arsip, foto produk, SKU/varian & harga jual (HPP, Kalkulator Margin & Analisa Profit tetap khusus Owner)',
    section: 'Katalog & Gudang',
    href: '/produk',
  },
  {
    key: 'stok',
    label: 'Stok & Harga',
    description: 'Cek stok gudang, tambah barang masuk & riwayat mutasi stok',
    section: 'Katalog & Gudang',
    href: '/stok',
  },
  {
    key: 'konveksi',
    label: 'Pembelian Konveksi',
    description: 'Upload PDF nota konveksi, tambah stok & pelunasan hutang',
    section: 'Katalog & Gudang',
    href: '/konveksi',
  },
  {
    key: 'operasional',
    label: 'POS Kasir, Reseller & Kas',
    description: 'POS kasir thermal, order reseller, komisi host live/affiliate & arus kas',
    section: 'Operasional & Tim',
    href: '/operasional',
  },
  {
    key: 'crm',
    label: 'CRM Pelanggan & Pusat CS',
    description: 'Repeat buyer, VIP, blacklist COD, template balas cepat & tiket komplain',
    section: 'Operasional & Tim',
    href: '/crm',
  },
  {
    key: 'absensi',
    label: 'Absensi Selfie',
    description: 'Check-in / check-out foto selfie & rekap kehadiran',
    section: 'Operasional & Tim',
    href: '/absensi',
  },
  {
    key: 'rekonsiliasi',
    label: 'Rekonsiliasi Mingguan',
    description: 'Upload penghasilan Shopee/TikTok, audit pesanan minus & push Ads',
    section: 'Keuangan & Admin',
    href: '/rekonsiliasi',
  },
  {
    key: 'biaya',
    label: 'Biaya & Iklan Ads',
    description: 'Pengaturan fee marketplace, pengeluaran iklan Ads & margin bersih (Khusus Owner)',
    section: 'Keuangan & Admin',
    href: '/biaya',
    owner_only: true,
  },
  {
    key: 'keuangan',
    label: 'Laba Rugi & Neraca',
    description: 'Laporan Laba Rugi bulanan, net margin per toko, valuasi stok & neraca (Khusus Owner)',
    section: 'Keuangan & Admin',
    href: '/keuangan',
    owner_only: true,
  },
  {
    key: 'users',
    label: 'Kelola Tim & Hak Akses Role',
    description: 'Tambah/edit akun tim & atur izin akses per role (Khusus Owner)',
    section: 'Keuangan & Admin',
    href: '/users',
    owner_only: true,
  },
];

export const ALL_PERMISSIONS: PermissionKey[] = PERMISSION_CATALOG.map(
  (p) => p.key
);

export function getPermissionKeyForPath(pathname: string): PermissionKey | null {
  if (pathname === '/') return 'dashboard';
  if (pathname === '/pesanan' || pathname.startsWith('/pesanan/')) return 'resi';
  if (pathname === '/retur' || pathname.startsWith('/retur/')) return 'resi';
  if (pathname === '/laporan-harian' || pathname.startsWith('/laporan-harian/')) return 'resi';
  if (pathname === '/ads' || pathname.startsWith('/ads/')) return 'biaya';
  if (pathname === '/settlement' || pathname.startsWith('/settlement/')) return 'rekonsiliasi';
  if (pathname === '/promo' || pathname.startsWith('/promo/')) return 'produk';
  if (pathname === '/produk-bulk' || pathname.startsWith('/produk-bulk/')) return 'produk';
  if (pathname === '/chat-ulasan' || pathname.startsWith('/chat-ulasan/')) return 'crm';
  if (pathname === '/performa-toko' || pathname.startsWith('/performa-toko/')) return 'dashboard';
  for (const item of PERMISSION_CATALOG) {
    if (
      item.href !== '/' &&
      (pathname === item.href || pathname.startsWith(`${item.href}/`))
    ) {
      return item.key;
    }
  }
  return null;
}
