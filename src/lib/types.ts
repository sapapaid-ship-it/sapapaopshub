export type Channel = 'shopee' | 'tiktok' | 'lazada' | 'reseller';
export type ReturnStatus = 'pending' | 'valid_restock' | 'valid_damaged' | 'rejected';
export type ArrivalStatus = 'belum_datang' | 'sudah_datang' | 'tidak_datang_klaim';
export type ReturnKind = 'failed_delivery' | 'customer_return' | 'refund_only' | 'unmatched_scan';
export type ReturnSourceFormat =
  | 'shopee_failed'
  | 'shopee_return'
  | 'tiktok_failed'
  | 'tiktok_return'
  | 'office_daily_scan'
  | 'manual';
export type DeliveryStatus =
  | 'pending_scan'
  | 'shipped'
  | 'delivered'
  | 'returned'
  | 'cancelled';
export type AdPlatform = 'shopee_ads' | 'tiktok_ads' | 'meta_ads' | 'lainnya';
export type UserRole = string;

export interface SessionSubscriptionInfo {
  enforced: boolean;
  status: 'active' | 'expiring_soon' | 'grace_period' | 'expired';
  expires_at: string | null;
  days_left: number | null;
  grace_days: number;
  plan_name: string | null;
  is_write_locked: boolean;
}

export interface SessionUser {
  id: number;
  username: string;
  full_name: string;
  role: UserRole;
  role_label?: string;
  permissions?: string[];
  subscription?: SessionSubscriptionInfo;
  exp: number;
}

export interface AppUserRow {
  id: number;
  username: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
}

export interface DailyReportRow {
  report_date: string;
  channel: Channel;
  total_order: number;
  total_pcs: number;
  omzet_kotor: number;
  potongan_admin: number;
  dana_bersih: number;
  total_hpp: number;
  estimasi_profit: number;
}

export interface LowStockAlertRow {
  variant_id: string;
  product_id: string;
  product_name: string;
  category: string;
  sku: string;
  color: string;
  size: string;
  stock_qty: number;
  min_stock_alert: number;
  hpp: number;
  harga_fix: number;
  harga_reseller: number;
  updated_at?: string;
}

export interface ProductVariantWithProduct {
  id: string;
  product_id: string;
  sku: string;
  color: string;
  size: string;
  hpp: number;
  packing_cost?: number;
  harga_jual_shopee?: number;
  harga_jual_tiktok?: number;
  harga_jual_lazada?: number;
  harga_fix: number;
  harga_reseller: number;
  stock_qty: number;
  min_stock_alert: number;
  rack_location?: string | null;
  product_name: string;
  category: string;
  tiktok_links?: number;
  shopee_links?: number;
  is_active?: boolean;
  is_live_marketplace?: boolean;
  archive_reason?: 'live' | 'habis' | 'tidak_live' | 'arsip_manual';
  tiktok_live_stock?: number | null;
  shopee_live_stock?: number | null;
  image_url?: string | null;
  full_image_url?: string | null;
  image_source?: 'tiktok' | 'shopee' | 'manual' | null;
}

export interface MarketplaceFeeSetting {
  id: string;
  channel: Channel;
  admin_fee_pct: number;
  extra_program_fee_pct: number;
  fixed_fee_per_order: number;
  ops_packing_cost?: number;
  updated_at?: string;
}

export interface AdSpendRow {
  id: string;
  ad_date: string;
  platform: AdPlatform;
  product_id: string | null;
  product_name?: string | null;
  campaign_name: string | null;
  spend_amount: number;
  spend_amount_with_ppn?: number;
  ppn_amount?: number;
  notes: string | null;
  created_at: string;
}

export interface DailyProfitSummary {
  report_date: string;
  omzet_kotor: number;
  biaya_marketplace: number;
  biaya_afiliasi?: number;
  beban_pesanan_minus?: number;
  beban_ongkir_pengembalian?: number;
  pesanan_minus_count?: number;
  kompensasi_marketplace?: number;
  kompensasi_marketplace_count?: number;
  total_hpp: number;
  biaya_ops_packing?: number;
  total_pcs?: number;
  total_ads: number;
  total_ads_before_ppn?: number;
  ads_ppn_amount?: number;
  biaya_host: number;
  profit_bersih_real: number;
  roas: number;
}

export interface InventoryMovementRow {
  id: string;
  variant_id: string;
  sku?: string;
  product_name?: string;
  movement_type: 'in' | 'out' | 'return_restock' | 'adjustment';
  qty_change: number;
  reference_type: string | null;
  reference_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}

export interface ShipmentOrderItem {
  sku: string;
  product_name: string;
  qty: number;
}

export interface ShipmentRow {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: Channel;
  courier: string;
  shipped_at: string;
  scanned_by: string | null;
  delivery_status: DeliveryStatus;
  courier_last_status?: string | null;
  courier_last_location?: string | null;
  courier_last_checked_at?: string | null;
  item_summary?: string | null;
  order_note?: string | null;
  customer_name?: string | null;
  store_name?: string | null;
  items?: ShipmentOrderItem[];
  is_pinned?: boolean;
  issue_tag?: string | null;
  settlement_status?: string | null;
  settled_amount?: number | null;
  settled_at?: string | null;
  settlement_note?: string | null;
  notes: string | null;
  created_at: string;
}

export interface ResiSummary {
  total_resi_hari_ini: number;
  resi_per_kurir: Record<string, number>;
  retur_belum_datang: number;
  retur_sudah_datang_pending: number;
  retur_overdue_7d: number;
  retur_klaim: number;
}

export interface ReturnRow {
  id: string;
  return_no: string;
  order_no: string;
  channel: Channel;
  variant_id: string | null;
  sku: string;
  qty: number;
  reason: string | null;
  status: ReturnStatus;
  refund_amount: number;
  validated_by: string | null;
  validated_at: string | null;
  notes: string | null;
  original_tracking_no?: string | null;
  return_tracking_no?: string | null;
  courier?: string | null;
  arrival_status: ArrivalStatus;
  arrived_at?: string | null;
  received_by?: string | null;
  unboxing_note?: string | null;
  courier_last_status?: string | null;
  courier_last_location?: string | null;
  courier_last_checked_at?: string | null;
  return_kind?: ReturnKind | null;
  marketplace_return_no?: string | null;
  marketplace_status?: string | null;
  marketplace_sub_status?: string | null;
  item_summary?: string | null;
  buyer_username?: string | null;
  compensation_amount?: number | null;
  office_scanned?: boolean | null;
  office_scanned_at?: string | null;
  source_format?: ReturnSourceFormat | null;
  created_at: string;
}

export interface HostAffiliateRow {
  id: string;
  name: string;
  handle: string | null;
  role: 'host_live' | 'affiliate';
  session_date: string;
  session_hours: number;
  content_uploaded_count?: number;
  base_fee: number;
  sales_generated: number;
  commission_rate: number;
  commission_amount: number;
  status: 'unpaid' | 'paid';
  notes: string | null;
  created_at: string;
}

export interface CashflowRow {
  id: string;
  flow_date: string;
  flow_type: 'in' | 'out';
  category: string;
  channel: string;
  amount: number;
  description: string | null;
  reference_id: string | null;
  created_at: string;
}

export type BalanceSheetGroup =
  | 'aset_kas'
  | 'aset_piutang_marketplace'
  | 'aset_tetap'
  | 'kewajiban_utang'
  | 'ekuitas_modal'
  | 'ekuitas_prive';

export interface BalanceSheetItem {
  id: number;
  entry_date: string;
  group_type: BalanceSheetGroup;
  account_name: string;
  amount: number;
  notes: string | null;
  updated_at?: string;
}

export interface InventoryValuation {
  total_inventory_value: number;
  total_stock_pcs: number;
  total_skus: number;
}

export interface IncomeStatementData {
  period_label: string;
  omzet_shopee: number;
  omzet_tiktok: number;
  omzet_lazada: number;
  omzet_reseller: number;
  pendapatan_kotor: number;
  potongan_retur: number;
  beban_pesanan_minus?: number;
  beban_ongkir_pengembalian?: number;
  pesanan_minus_count?: number;
  kompensasi_marketplace?: number;
  kompensasi_marketplace_count?: number;
  biaya_marketplace: number;
  pendapatan_bersih: number;
  total_hpp: number;
  laba_kotor: number;
  biaya_ops_packing?: number;
  total_pcs_sold?: number;
  biaya_ads: number;
  biaya_ads_sebelum_ppn?: number;
  biaya_ads_ppn?: number;
  komisi_host: number;
  biaya_operasional: number;
  laba_bersih: number;
  margin_bersih_pct: number;
}

export interface AttendanceRow {
  id: number;
  user_id: number | null;
  employee_name: string;
  role: string;
  attendance_date: string;
  check_in_at: string;
  check_out_at: string | null;
  shift_status: 'hadir' | 'terlambat' | 'izin' | 'sakit';
  selfie_data_url: string | null;
  location_note: string | null;
  notes: string | null;
  created_at: string;
}

export type UploadDataType =
  | 'barang_keluar_marketplace'
  | 'barang_keluar_reseller'
  | 'barang_masuk';

export interface DocumentUploadRow {
  id: number;
  upload_type: UploadDataType;
  channel: string | null;
  file_name: string;
  file_data_url: string;
  notes: string | null;
  ai_status: 'pending_agent' | 'processed' | 'failed';
  ai_extracted_json: unknown;
  uploaded_by: string | null;
  created_at: string;
}
