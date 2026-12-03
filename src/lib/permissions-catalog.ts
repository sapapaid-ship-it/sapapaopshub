export type PermissionKey =
  | 'dashboard'
  | 'resi'
  | 'upload'
  | 'produk'
  | 'stok'
  | 'konveksi'
  | 'operasional'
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
}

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
    label: 'Pesanan & Resi',
    description: 'Scan resi keluar, cek retur, validasi batal & tracking',
    section: 'Pesanan & Pengiriman',
    href: '/resi',
  },
  {
    key: 'upload',
    label: 'Upload Data (Excel / PDF Label)',
    description: 'Upload pesanan marketplace, PDF label resi & foto nota',
    section: 'Pesanan & Pengiriman',
    href: '/upload',
  },
  {
    key: 'produk',
    label: 'Produk & Kalkulator Margin',
    description: 'Master produk, HPP, biaya packing & simulasi harga jual',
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
    label: 'Reseller, Host & Kas',
    description: 'Input order reseller, komisi host live/affiliate & arus kas',
    section: 'Operasional & Tim',
    href: '/operasional',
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
    description: 'Pengaturan fee marketplace & pencatatan pengeluaran iklan',
    section: 'Keuangan & Admin',
    href: '/biaya',
  },
  {
    key: 'keuangan',
    label: 'Laba Rugi & Neraca',
    description: 'Laporan Laba Rugi bulanan, valuasi stok & neraca keuangan',
    section: 'Keuangan & Admin',
    href: '/keuangan',
  },
  {
    key: 'users',
    label: 'Kelola Tim & Hak Akses Role',
    description: 'Tambah/edit akun tim & atur izin akses per role',
    section: 'Keuangan & Admin',
    href: '/users',
  },
];

export const ALL_PERMISSIONS: PermissionKey[] = PERMISSION_CATALOG.map(
  (p) => p.key
);

export function getPermissionKeyForPath(pathname: string): PermissionKey | null {
  if (pathname === '/') return 'dashboard';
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
