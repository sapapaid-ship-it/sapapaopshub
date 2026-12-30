import { createHmac, timingSafeEqual } from 'crypto';

export type OmnichannelChannel = 'shopee' | 'tiktok' | 'lazada' | 'tokopedia';

export interface MarketplaceStoreRecord {
  id: string;
  store_name: string;
  channel: OmnichannelChannel;
  shop_id: string | null;
  owner_entity_name: string | null;
  nib_number: string | null;
  mode: 'manual' | 'sandbox' | 'live';
  status: 'connected' | 'disconnected' | 'token_expired';
  partner_id: string | null;
  app_key: string | null;
  app_secret: string | null;
  access_token: string | null;
  refresh_token: string | null;
  token_expires_at: string | null;
  refresh_expires_at: string | null;
  auto_sync_orders: boolean;
  auto_sync_stock: boolean;
  safety_stock_buffer: number;
  stock_allocation_pct: number;
  max_stock_cap: number | null;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_sync_note: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SkuMappingComponent {
  variant_id: string;
  sku: string;
  product_name?: string;
  qty: number;
}

export interface SkuMappingRecord {
  id: string;
  store_id: string | null;
  channel: OmnichannelChannel;
  marketplace_sku: string;
  marketplace_item_id: string | null;
  marketplace_model_id: string | null;
  marketplace_product_name: string | null;
  mapping_type: 'single' | 'bundle';
  components: SkuMappingComponent[];
  safety_stock_override: number | null;
  sync_enabled: boolean;
  last_pushed_stock: number | null;
  last_pushed_at: string | null;
  notes: string | null;
  created_at?: string;
  updated_at?: string;
}

// ============================================================================
// 1. PURE OMNICHANNEL STOCK ALLOCATION & BUNDLE ENGINE (Anti-Oversell)
// ============================================================================

/**
 * Hitung stok tersedia untuk single SKU maupun Paket Bundling/Combo.
 * Untuk bundling: stok = min(floor(stock_komponen / qty_per_paket)).
 */
export function computeBundleAvailableStock(
  components: SkuMappingComponent[],
  variantStockMap: Map<string, number>
): number {
  if (!Array.isArray(components) || components.length === 0) return 0;
  let minBundle = Number.POSITIVE_INFINITY;
  for (const comp of components) {
    const reqQty = Math.max(1, Number(comp.qty || 1));
    const currentStock = Math.max(0, Number(variantStockMap.get(comp.variant_id) ?? 0));
    const possible = Math.floor(currentStock / reqQty);
    if (possible < minBundle) {
      minBundle = possible;
    }
  }
  return Number.isFinite(minBundle) ? Math.max(0, minBundle) : 0;
}

/**
 * Hitung stok efektif yang aman dipublikasikan ke toko marketplace tertentu:
 *   step 1: kurangi safety buffer (tahan stok untuk anti-oversell saat Live)
 *   step 2: kalikan % alokasi toko
 *   step 3: batasi dengan max_stock_cap jika diatur
 */
export function computeEffectiveStockForStore(params: {
  warehouseStock: number;
  safetyBuffer: number;
  allocationPct: number;
  maxCap?: number | null;
}): number {
  const raw = Math.max(0, Math.floor(Number(params.warehouseStock || 0)));
  const buffer = Math.max(0, Math.floor(Number(params.safetyBuffer || 0)));
  const pct = Math.min(100, Math.max(0, Number(params.allocationPct ?? 100)));

  const afterBuffer = Math.max(0, raw - buffer);
  let allocated = Math.floor((afterBuffer * pct) / 100);
  if (params.maxCap != null && Number.isFinite(params.maxCap) && params.maxCap >= 0) {
    allocated = Math.min(allocated, Math.floor(params.maxCap));
  }
  return Math.max(0, allocated);
}

// ============================================================================
// 2. SHOPEE OPEN PLATFORM v2 CONNECTOR (HMAC-SHA256)
// ============================================================================

export function getShopeeApiHost(mode: 'manual' | 'sandbox' | 'live'): string {
  return mode === 'live'
    ? 'https://partner.shopeemobile.com'
    : 'https://partner.test-stable.shopeemobile.com';
}

export function signShopeeRequest(params: {
  partnerId: string;
  partnerKey: string;
  apiPath: string;
  timestamp: number;
  accessToken?: string;
  shopId?: string;
}): string {
  const baseStr =
    `${params.partnerId}${params.apiPath}${params.timestamp}` +
    `${params.accessToken || ''}${params.shopId || ''}`;
  return createHmac('sha256', params.partnerKey).update(baseStr).digest('hex');
}

export function buildShopeeAuthUrl(params: {
  partnerId: string;
  partnerKey: string;
  redirectUrl: string;
  mode: 'manual' | 'sandbox' | 'live';
}): string {
  const host = getShopeeApiHost(params.mode);
  const apiPath = '/api/v2/shop/auth_partner';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: params.partnerId,
    partnerKey: params.partnerKey,
    apiPath,
    timestamp,
  });
  const qs = new URLSearchParams({
    partner_id: params.partnerId,
    timestamp: String(timestamp),
    sign,
    redirect: params.redirectUrl,
  });
  return `${host}${apiPath}?${qs.toString()}`;
}

export function verifyShopeeWebhookSignature(params: {
  webhookUrl: string;
  rawBody: string;
  partnerKey: string;
  receivedSignature: string;
}): boolean {
  if (!params.partnerKey || !params.receivedSignature) return false;
  const expected = createHmac('sha256', params.partnerKey)
    .update(`${params.webhookUrl}|${params.rawBody}`)
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(params.receivedSignature.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Verifikasi HMAC webhook Shopee terhadap beberapa variasi URL proxy/Vercel
 * (mis. exact request URL maupun canonical https://host/pathname tanpa query/port internal).
 */
export function verifyShopeeWebhookSignatureCandidates(params: {
  webhookUrls: string[];
  rawBody: string;
  partnerKey: string;
  receivedSignature: string;
}): boolean {
  const uniqueUrls = Array.from(new Set(params.webhookUrls.map((u) => u.trim()).filter(Boolean)));
  for (const webhookUrl of uniqueUrls) {
    if (
      verifyShopeeWebhookSignature({
        webhookUrl,
        rawBody: params.rawBody,
        partnerKey: params.partnerKey,
        receivedSignature: params.receivedSignature,
      })
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Konversi `expire_in` (detik durasi) dari Shopee v2 menjadi ISO timestamp.
 * Access token Shopee berlaku 4 jam (14400 detik); refresh token berlaku 30 hari.
 */
export function parseShopeeExpireIso(
  rawExpireSec: number | undefined | null,
  fallbackSec = 14400
): string {
  const n = Number(rawExpireSec || 0);
  if (n > 1_000_000_000) {
    return new Date(n * 1000).toISOString();
  }
  const secs = n > 60 ? n : fallbackSec;
  return new Date(Date.now() + secs * 1000).toISOString();
}

export async function exchangeShopeeAuthCode(params: {
  partnerId: string;
  partnerKey: string;
  code: string;
  shopId?: string | null;
  mainAccountId?: string | null;
  mode: 'manual' | 'sandbox' | 'live';
}): Promise<{
  ok: boolean;
  access_token?: string;
  refresh_token?: string;
  expire_in?: number;
  shop_id_list?: string[];
  merchant_id_list?: string[];
  error?: string;
}> {
  const host = getShopeeApiHost(params.mode);
  const apiPath = '/api/v2/auth/token/get';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: params.partnerId,
    partnerKey: params.partnerKey,
    apiPath,
    timestamp,
  });

  const body: Record<string, unknown> = {
    code: params.code,
    partner_id: Number(params.partnerId),
  };
  if (params.shopId && String(params.shopId).trim()) {
    body.shop_id = Number(params.shopId);
  } else if (params.mainAccountId && String(params.mainAccountId).trim()) {
    body.main_account_id = Number(params.mainAccountId);
  } else {
    return { ok: false, error: 'shop_id atau main_account_id wajib tersedia untuk tukar token Shopee.' };
  }

  const url = `${host}${apiPath}?partner_id=${encodeURIComponent(params.partnerId)}&timestamp=${timestamp}&sign=${sign}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.error) {
    return {
      ok: false,
      error: String(data.message || data.error || `HTTP ${res.status}`),
    };
  }
  const shopIdList = Array.isArray(data.shop_id_list)
    ? (data.shop_id_list as unknown[]).map((x) => String(x)).filter(Boolean)
    : params.shopId
      ? [String(params.shopId)]
      : [];
  const merchantIdList = Array.isArray(data.merchant_id_list)
    ? (data.merchant_id_list as unknown[]).map((x) => String(x)).filter(Boolean)
    : [];
  return {
    ok: true,
    access_token: String(data.access_token || ''),
    refresh_token: String(data.refresh_token || ''),
    expire_in: Number(data.expire_in || 14400),
    shop_id_list: shopIdList,
    merchant_id_list: merchantIdList,
  };
}

/**
 * POST /api/v2/auth/access_token/get — rotasi otomatis access_token (berlaku 4 jam) & refresh_token Shopee.
 */
export async function refreshShopeeAccessToken(params: {
  partnerId: string;
  partnerKey: string;
  shopId: string;
  refreshToken: string;
  mode: 'manual' | 'sandbox' | 'live';
}): Promise<{
  ok: boolean;
  access_token?: string;
  refresh_token?: string;
  expire_in?: number;
  error?: string;
}> {
  const host = getShopeeApiHost(params.mode);
  const apiPath = '/api/v2/auth/access_token/get';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: params.partnerId,
    partnerKey: params.partnerKey,
    apiPath,
    timestamp,
  });

  const url = `${host}${apiPath}?partner_id=${encodeURIComponent(params.partnerId)}&timestamp=${timestamp}&sign=${sign}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      refresh_token: params.refreshToken,
      partner_id: Number(params.partnerId),
      shop_id: Number(params.shopId),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.error || !data.access_token) {
    return {
      ok: false,
      error: String(data.message || data.error || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    access_token: String(data.access_token),
    refresh_token: String(data.refresh_token || params.refreshToken),
    expire_in: Number(data.expire_in || 14400),
  };
}

/**
 * GET /api/v2/shop/get_shop_info — ambil nama resmi toko Shopee (membantu pemetaan multi-toko Sub-Account).
 */
export async function fetchShopeeShopInfo(params: {
  partnerId: string;
  partnerKey: string;
  accessToken: string;
  shopId: string;
  mode: 'manual' | 'sandbox' | 'live';
}): Promise<{ ok: boolean; shop_name?: string; region?: string; status?: string; error?: string }> {
  const host = getShopeeApiHost(params.mode);
  const apiPath = '/api/v2/shop/get_shop_info';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: params.partnerId,
    partnerKey: params.partnerKey,
    apiPath,
    timestamp,
    accessToken: params.accessToken,
    shopId: params.shopId,
  });
  const qs = new URLSearchParams({
    partner_id: params.partnerId,
    timestamp: String(timestamp),
    access_token: params.accessToken,
    shop_id: params.shopId,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.error) {
    return { ok: false, error: String(data.message || data.error || `HTTP ${res.status}`) };
  }
  return {
    ok: true,
    shop_name: String(data.shop_name || ''),
    region: String(data.region || 'ID'),
    status: String(data.status || 'NORMAL'),
  };
}

/**
 * GET /api/v2/order/get_order_list — tarik daftar order_sn dalam jendela waktu (maks. 15 hari per request).
 */
export async function fetchShopeeOrderListPage(params: {
  store: MarketplaceStoreRecord;
  timeFrom: number;
  timeTo: number;
  timeRangeField?: 'create_time' | 'update_time';
  orderStatus?:
    | 'UNPAID'
    | 'READY_TO_SHIP'
    | 'PROCESSED'
    | 'RETRY_SHIP'
    | 'SHIPPED'
    | 'TO_CONFIRM_RECEIVE'
    | 'IN_CANCEL'
    | 'CANCELLED'
    | 'TO_RETURN'
    | 'COMPLETED';
  pageSize?: number;
  cursor?: string;
}): Promise<{
  ok: boolean;
  orderSnList: string[];
  more: boolean;
  nextCursor?: string;
  error?: string;
}> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      orderSnList: [],
      more: false,
      error: 'Kredensial OAuth Shopee belum lengkap.',
    };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/order/get_order_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });

  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    time_range_field: params.timeRangeField || 'create_time',
    time_from: String(Math.floor(params.timeFrom)),
    time_to: String(Math.floor(params.timeTo)),
    page_size: String(Math.min(100, Math.max(1, params.pageSize || 100))),
  });
  if (params.orderStatus) {
    qs.set('order_status', params.orderStatus);
  }
  if (params.cursor) {
    qs.set('cursor', params.cursor);
  }

  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      order_list?: Array<{ order_sn?: string }>;
      more?: boolean;
      next_cursor?: string;
    };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      orderSnList: [],
      more: false,
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  const orderSnList = (payload.response?.order_list ?? [])
    .map((o) => String(o.order_sn || '').trim())
    .filter(Boolean);
  return {
    ok: true,
    orderSnList,
    more: Boolean(payload.response?.more),
    nextCursor: payload.response?.next_cursor || undefined,
  };
}

const SHOPEE_ORDER_DETAIL_OPTIONAL_FIELDS = [
  'buyer_username',
  'recipient_address',
  'item_list',
  'package_list',
  'split_up',
  'shipping_carrier',
  'checkout_shipping_carrier',
  'payment_method',
  'total_amount',
  'note',
  'message_to_seller',
  'cancel_by',
  'cancel_reason',
  'cod',
  'pay_time',
  'pickup_done_time',
  'update_time',
].join(',');

/**
 * GET /api/v2/order/get_order_detail — tarik detail lengkap hingga 50 order_sn per panggilan.
 */
export async function fetchShopeeOrderDetails(params: {
  store: MarketplaceStoreRecord;
  orderSnList: string[];
}): Promise<{ ok: boolean; orders: Array<Record<string, unknown>>; error?: string }> {
  const { store } = params;
  const cleanSns = Array.from(
    new Set(params.orderSnList.map((s) => s.trim()).filter(Boolean))
  ).slice(0, 50);
  if (cleanSns.length === 0) return { ok: true, orders: [] };
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, orders: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }

  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/order/get_order_detail';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });

  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    order_sn_list: cleanSns.join(','),
    response_optional_fields: SHOPEE_ORDER_DETAIL_OPTIONAL_FIELDS,
  });

  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { order_list?: Array<Record<string, unknown>> };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      orders: [],
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return { ok: true, orders: payload.response?.order_list ?? [] };
}

/**
 * GET /api/v2/logistics/get_tracking_number — ambil nomor resi (AWB) aktual dari kurir Shopee.
 */
export async function fetchShopeeTrackingNumber(params: {
  store: MarketplaceStoreRecord;
  orderSn: string;
  packageNumber?: string | null;
}): Promise<{ ok: boolean; tracking_number: string; error?: string }> {
  const { store, orderSn, packageNumber } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, tracking_number: '', error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/logistics/get_tracking_number';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });

  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    order_sn: orderSn.trim(),
  });
  if (packageNumber && packageNumber.trim()) {
    qs.set('package_number', packageNumber.trim());
  }

  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { tracking_number?: string };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      tracking_number: '',
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    tracking_number: String(payload.response?.tracking_number || '').trim(),
  };
}

export async function pushShopeeStockUpdate(params: {
  store: MarketplaceStoreRecord;
  itemId: string;
  modelId?: string | null;
  stock: number;
}): Promise<{ ok: boolean; message: string }> {
  const { store, itemId, modelId, stock } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      message: 'Kredensial OAuth Shopee belum lengkap (mode Manual/Simulasi).',
    };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/update_stock';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });

  const url = `${host}${apiPath}?partner_id=${encodeURIComponent(store.partner_id)}&timestamp=${timestamp}&access_token=${encodeURIComponent(store.access_token)}&shop_id=${encodeURIComponent(store.shop_id)}&sign=${sign}`;
  const callUpdateStock = async (locationId?: string) => {
    const body = {
      item_id: Number(itemId),
      stock_list: [
        {
          model_id: modelId ? Number(modelId) : 0,
          seller_stock: [
            locationId
              ? { location_id: locationId, stock: Math.max(0, Math.floor(stock)) }
              : { stock: Math.max(0, Math.floor(stock)) },
          ],
        },
      ],
    };
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { res: r, data: d };
  };

  let { res, data } = await callUpdateStock();
  if ((!res.ok || data.error) && String(data.message || data.error || '').toLowerCase().includes('location')) {
    const retry = await callUpdateStock('IDZ');
    res = retry.res;
    data = retry.data;
  }
  const failList = (data.response as { failure_list?: Array<{ failed_reason?: string }> } | undefined)?.failure_list;
  const firstFail = Array.isArray(failList) && failList.length > 0 ? failList[0] : null;
  if (!res.ok || data.error || firstFail) {
    return {
      ok: false,
      message: String(firstFail?.failed_reason || data.message || data.error || `HTTP ${res.status}`),
    };
  }
  return { ok: true, message: `Shopee item ${itemId} updated -> ${stock} pcs` };
}

/**
 * GET /api/v2/payment/get_escrow_detail — rincian pendapatan & potongan AKTUAL per pesanan Shopee
 * (Komisi Admin, Biaya Layanan XTRA, Komisi Afiliasi AMS, Biaya Proses Rp 1.250, PPh 22, Voucher Penjual, Dana Cair).
 */
export async function fetchShopeeEscrowDetail(params: {
  store: MarketplaceStoreRecord;
  orderSn: string;
}): Promise<{
  ok: boolean;
  order_income?: Record<string, unknown>;
  error?: string;
}> {
  const { store, orderSn } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/payment/get_escrow_detail';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    order_sn: orderSn.trim(),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { order_income?: Record<string, unknown> };
  };
  if (!res.ok || payload.error || !payload.response?.order_income) {
    return { ok: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, order_income: payload.response.order_income };
}

/**
 * GET /api/v2/product/get_item_list — daftar item_id aktif di toko Shopee.
 */
export async function fetchShopeeItemListPage(params: {
  store: MarketplaceStoreRecord;
  offset?: number;
  pageSize?: number;
  itemStatus?: 'NORMAL' | 'BANNED' | 'DELETED' | 'UNLIST';
}): Promise<{
  ok: boolean;
  itemIds: number[];
  hasNextPage: boolean;
  nextOffset: number;
  totalCount: number;
  error?: string;
}> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, itemIds: [], hasNextPage: false, nextOffset: 0, totalCount: 0, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/get_item_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    offset: String(Math.max(0, Math.floor(params.offset || 0))),
    page_size: String(Math.min(100, Math.max(10, params.pageSize || 100))),
    item_status: params.itemStatus || 'NORMAL',
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      item?: Array<{ item_id?: number }>;
      has_next_page?: boolean;
      next_offset?: number;
      total_count?: number;
    };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      itemIds: [],
      hasNextPage: false,
      nextOffset: 0,
      totalCount: 0,
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  const itemIds = (payload.response?.item ?? [])
    .map((it) => Number(it.item_id || 0))
    .filter((id) => id > 0);
  return {
    ok: true,
    itemIds,
    hasNextPage: Boolean(payload.response?.has_next_page),
    nextOffset: Number(payload.response?.next_offset || 0),
    totalCount: Number(payload.response?.total_count || 0),
  };
}

/**
 * GET /api/v2/product/get_item_base_info — info dasar hingga 50 item Shopee per request.
 */
export async function fetchShopeeItemBaseInfo(params: {
  store: MarketplaceStoreRecord;
  itemIdList: number[];
}): Promise<{ ok: boolean; items: Array<Record<string, unknown>>; error?: string }> {
  const { store } = params;
  const ids = params.itemIdList.filter((n) => n > 0).slice(0, 50);
  if (ids.length === 0) return { ok: true, items: [] };
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, items: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/get_item_base_info';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    item_id_list: ids.join(','),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { item_list?: Array<Record<string, unknown>> };
  };
  if (!res.ok || payload.error) {
    return { ok: false, items: [], error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, items: payload.response?.item_list ?? [] };
}

/**
 * GET /api/v2/product/get_model_list — daftar variasi (model_id, model_name, model_sku, harga & stok) untuk 1 item Shopee.
 */
export async function fetchShopeeModelList(params: {
  store: MarketplaceStoreRecord;
  itemId: number;
}): Promise<{
  ok: boolean;
  models: Array<Record<string, unknown>>;
  tier_variation: Array<Record<string, unknown>>;
  error?: string;
}> {
  const { store, itemId } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, models: [], tier_variation: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/get_model_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    item_id: String(itemId),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      model?: Array<Record<string, unknown>>;
      tier_variation?: Array<Record<string, unknown>>;
    };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      models: [],
      tier_variation: [],
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    models: payload.response?.model ?? [],
    tier_variation: payload.response?.tier_variation ?? [],
  };
}

/**
 * GET /api/v2/returns/get_return_list — daftar pengajuan retur & refund Shopee.
 */
export async function fetchShopeeReturnListPage(params: {
  store: MarketplaceStoreRecord;
  createTimeFrom: number;
  createTimeTo: number;
  pageNo?: number;
  pageSize?: number;
}): Promise<{
  ok: boolean;
  returns: Array<Record<string, unknown>>;
  more: boolean;
  error?: string;
}> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, returns: [], more: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/returns/get_return_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    page_no: String(Math.max(0, Math.floor(params.pageNo || 0))),
    page_size: String(Math.min(100, Math.max(10, params.pageSize || 50))),
    create_time_from: String(Math.floor(params.createTimeFrom)),
    create_time_to: String(Math.floor(params.createTimeTo)),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      return?: Array<Record<string, unknown>>;
      more?: boolean;
    };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      returns: [],
      more: false,
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    returns: payload.response?.return ?? [],
    more: Boolean(payload.response?.more),
  };
}

/**
 * GET /api/v2/logistics/get_shipping_parameter — cek opsi Pickup (alamat + slot waktu) / Drop-Off untuk 1 order Shopee.
 */
export async function fetchShopeeShippingParameter(params: {
  store: MarketplaceStoreRecord;
  orderSn: string;
  packageNumber?: string | null;
  isSplitOrder?: boolean;
}): Promise<{
  ok: boolean;
  can_pickup: boolean;
  can_dropoff: boolean;
  pickup_address_id?: number;
  pickup_time_id?: string;
  dropoff_branch_id?: number;
  error?: string;
}> {
  const { store, orderSn, packageNumber, isSplitOrder } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, can_pickup: false, can_dropoff: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/logistics/get_shipping_parameter';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    order_sn: orderSn.trim(),
  });
  if (isSplitOrder && packageNumber && packageNumber.trim()) {
    qs.set('package_number', packageNumber.trim());
  }
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      info_needed?: { pickup?: string[]; dropoff?: string[] };
      pickup?: {
        address_list?: Array<{
          address_id?: number;
          address_flag?: string[];
          time_slot_list?: Array<{ pickup_time_id?: string; flags?: string[] }>;
        }>;
      };
      dropoff?: {
        branch_list?: Array<{ branch_id?: number }>;
      };
    };
  };
  if (!res.ok || payload.error || !payload.response) {
    return {
      ok: false,
      can_pickup: false,
      can_dropoff: false,
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  const infoNeeded = payload.response.info_needed ?? {};
  const pickupFields = Array.isArray(infoNeeded.pickup) ? infoNeeded.pickup : null;
  const needsPickupTime = Boolean(pickupFields && pickupFields.includes('pickup_time_id'));
  const addrList = payload.response.pickup?.address_list ?? [];
  const hasSlot = (a: { time_slot_list?: Array<{ pickup_time_id?: string }> }) =>
    Array.isArray(a.time_slot_list) && a.time_slot_list.some((s) => Boolean(s?.pickup_time_id));
  const preferredAddr =
    (needsPickupTime
      ? addrList.find((a) => Array.isArray(a.address_flag) && a.address_flag.includes('pickup_address') && hasSlot(a)) ||
        addrList.find((a) => Array.isArray(a.address_flag) && a.address_flag.includes('default_address') && hasSlot(a)) ||
        addrList.find((a) => hasSlot(a))
      : null) ||
    addrList.find((a) => Array.isArray(a.address_flag) && a.address_flag.includes('pickup_address')) ||
    addrList.find((a) => Array.isArray(a.address_flag) && a.address_flag.includes('default_address')) ||
    addrList[0];
  const slots = preferredAddr?.time_slot_list ?? [];
  const preferredSlot =
    slots.find((s) => Array.isArray(s.flags) && s.flags.includes('recommended')) || slots[0];
  const canPickup =
    Boolean(pickupFields) &&
    Boolean(preferredAddr?.address_id) &&
    (!needsPickupTime || Boolean(preferredSlot?.pickup_time_id));
  const canDropoff = Array.isArray(infoNeeded.dropoff);
  return {
    ok: true,
    can_pickup: canPickup,
    can_dropoff: canDropoff,
    pickup_address_id: preferredAddr?.address_id,
    pickup_time_id: needsPickupTime ? preferredSlot?.pickup_time_id : undefined,
    dropoff_branch_id: payload.response.dropoff?.branch_list?.[0]?.branch_id,
  };
}

/**
 * POST /api/v2/logistics/ship_order — Atur Pengiriman (Request Pickup / Drop-Off) untuk 1 order Shopee.
 * Catatan penting Shopee API v2: `package_number` HANYA boleh dikirim jika pesanan adalah split order (`split_up === true`),
 * jika dikirim pada unsplit order Shopee akan menolak dengan `logistics.ship_order_not_need_pacakge_number`.
 */
export async function shipShopeeOrder(params: {
  store: MarketplaceStoreRecord;
  orderSn: string;
  packageNumber?: string | null;
  isSplitOrder?: boolean;
  handoverMethod: 'PICKUP' | 'DROP_OFF';
  pickupAddressId?: number;
  pickupTimeId?: string;
  dropoffBranchId?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, orderSn, packageNumber, isSplitOrder, handoverMethod } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/logistics/ship_order';

  const invokeShip = async (includePackageNumber: boolean): Promise<{ ok: boolean; error?: string; errorCode?: string }> => {
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = signShopeeRequest({
      partnerId: store.partner_id!,
      partnerKey: store.app_secret!,
      apiPath,
      timestamp,
      accessToken: store.access_token!,
      shopId: store.shop_id!,
    });
    const bodyObj: Record<string, unknown> = { order_sn: orderSn.trim() };
    if (includePackageNumber && packageNumber && packageNumber.trim()) {
      bodyObj.package_number = packageNumber.trim();
    }
    if (handoverMethod === 'PICKUP' && params.pickupAddressId) {
      bodyObj.pickup = {
        address_id: params.pickupAddressId,
        ...(params.pickupTimeId ? { pickup_time_id: params.pickupTimeId } : {}),
      };
    } else {
      bodyObj.dropoff = params.dropoffBranchId ? { branch_id: params.dropoffBranchId } : {};
    }
    const qs = new URLSearchParams({
      partner_id: store.partner_id!,
      timestamp: String(timestamp),
      access_token: store.access_token!,
      shop_id: store.shop_id!,
      sign,
    });
    const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj),
    });
    const payload = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok || payload.error) {
      return {
        ok: false,
        errorCode: String(payload.error || ''),
        error: String(payload.message || payload.error || `HTTP ${res.status}`),
      };
    }
    return { ok: true };
  };

  // Default: hanya kirim package_number bila benar-benar split order
  const firstWithPkg = Boolean(isSplitOrder && packageNumber && packageNumber.trim());
  const firstRes = await invokeShip(firstWithPkg);
  if (firstRes.ok) return { ok: true };

  const errLower = `${firstRes.errorCode || ''} ${firstRes.error || ''}`.toLowerCase();
  // Auto-retry safety net: jika Shopee bilang jangan kirim package_number pada unsplit order
  if (
    firstWithPkg &&
    (errLower.includes('pacakge_number') ||
      errLower.includes('package_number') ||
      errLower.includes('unsplit'))
  ) {
    const retryNoPkg = await invokeShip(false);
    return retryNoPkg.ok ? { ok: true } : { ok: false, error: retryNoPkg.error };
  }
  // Auto-retry safety net: jika pesanan ternyata split order dan Shopee meminta package_number
  if (
    !firstWithPkg &&
    packageNumber &&
    packageNumber.trim() &&
    (errLower.includes('package_number') || errLower.includes('split'))
  ) {
    const retryWithPkg = await invokeShip(true);
    return retryWithPkg.ok ? { ok: true } : { ok: false, error: retryWithPkg.error };
  }

  return { ok: false, error: firstRes.error };
}

/**
 * POST /api/v2/logistics/create_shipping_document — buat dokumen AWB Thermal A6 Shopee (batch maks 50).
 */
export async function createShopeeShippingDocument(params: {
  store: MarketplaceStoreRecord;
  orderList: Array<{ order_sn: string; package_number?: string; tracking_number?: string }>;
  documentType?: 'THERMAL_AIR_WAYBILL' | 'NORMAL_AIR_WAYBILL';
}): Promise<{
  ok: boolean;
  results: Array<{ order_sn: string; package_number?: string; fail_error?: string; fail_message?: string }>;
  error?: string;
}> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, results: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const docType = params.documentType || 'THERMAL_AIR_WAYBILL';
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/logistics/create_shipping_document';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const bodyObj = {
    order_list: params.orderList.slice(0, 50).map((o) => ({
      order_sn: o.order_sn,
      ...(o.package_number ? { package_number: o.package_number } : {}),
      ...(o.tracking_number ? { tracking_number: o.tracking_number } : {}),
      shipping_document_type: docType,
    })),
  };
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      result_list?: Array<{ order_sn: string; package_number?: string; fail_error?: string; fail_message?: string }>;
    };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      results: [],
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return { ok: true, results: payload.response?.result_list ?? [] };
}

/**
 * POST /api/v2/logistics/get_shipping_document_result — cek kesiapan PDF AWB Thermal Shopee.
 */
export async function getShopeeShippingDocumentResult(params: {
  store: MarketplaceStoreRecord;
  orderList: Array<{ order_sn: string; package_number?: string }>;
  documentType?: 'THERMAL_AIR_WAYBILL' | 'NORMAL_AIR_WAYBILL';
}): Promise<{
  ok: boolean;
  results: Array<{ order_sn: string; package_number?: string; status: string; fail_error?: string; fail_message?: string }>;
  error?: string;
}> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, results: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const docType = params.documentType || 'THERMAL_AIR_WAYBILL';
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/logistics/get_shipping_document_result';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const bodyObj = {
    order_list: params.orderList.slice(0, 50).map((o) => ({
      order_sn: o.order_sn,
      ...(o.package_number ? { package_number: o.package_number } : {}),
      shipping_document_type: docType,
    })),
  };
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      result_list?: Array<{
        order_sn: string;
        package_number?: string;
        status: string;
        fail_error?: string;
        fail_message?: string;
      }>;
    };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      results: [],
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return { ok: true, results: payload.response?.result_list ?? [] };
}

/**
 * POST /api/v2/logistics/download_shipping_document — unduh file binary PDF AWB Thermal A6 Shopee.
 */
export async function downloadShopeeShippingDocument(params: {
  store: MarketplaceStoreRecord;
  orderList: Array<{ order_sn: string; package_number?: string }>;
  documentType?: 'THERMAL_AIR_WAYBILL' | 'NORMAL_AIR_WAYBILL';
}): Promise<{ ok: boolean; pdfBytes?: Uint8Array; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const docType = params.documentType || 'THERMAL_AIR_WAYBILL';
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/logistics/download_shipping_document';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const bodyObj = {
    shipping_document_type: docType,
    order_list: params.orderList.slice(0, 50).map((o) => ({
      order_sn: o.order_sn,
      ...(o.package_number ? { package_number: o.package_number } : {}),
    })),
  };
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj),
  });
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok || ct.includes('application/json')) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    return { ok: false, error: String(errJson.message || errJson.error || `HTTP ${res.status}`) };
  }
  const ab = await res.arrayBuffer();
  const bytes = new Uint8Array(ab);
  if (bytes.length < 100) {
    return { ok: false, error: 'Dokumen PDF dari Shopee kosong / belum siap.' };
  }
  return { ok: true, pdfBytes: bytes };
}

/**
 * GET /api/v2/ads/get_total_balance — saldo iklan Shopee real-time (Rp).
 */
export async function fetchShopeeAdsTotalBalance(params: {
  store: MarketplaceStoreRecord;
}): Promise<{ ok: boolean; total_balance: number; data_timestamp?: number; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, total_balance: 0, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/ads/get_total_balance';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { total_balance?: number; data_timestamp?: number };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      total_balance: 0,
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    total_balance: Math.round(Number(payload.response?.total_balance || 0)),
    data_timestamp: Number(payload.response?.data_timestamp || 0),
  };
}

export interface ShopeeAdsDailyRow {
  date: string; // DD-MM-YYYY dari Shopee
  iso_date: string; // YYYY-MM-DD
  impression: number;
  clicks: number;
  ctr: number;
  direct_order: number;
  broad_order: number;
  direct_gmv: number;
  broad_gmv: number;
  expense: number;
  direct_roas: number;
  broad_roas: number;
}

/**
 * GET /api/v2/ads/get_all_cpc_ads_daily_performance — performa & biaya iklan Shopee CPC harian real-time.
 * Format tanggal Shopee: DD-MM-YYYY (rentang maks ~31 hari per panggilan).
 */
export async function fetchShopeeAdsDailyPerformance(params: {
  store: MarketplaceStoreRecord;
  startDateDmy: string;
  endDateDmy: string;
}): Promise<{ ok: boolean; rows: ShopeeAdsDailyRow[]; error?: string }> {
  const { store, startDateDmy, endDateDmy } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, rows: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/ads/get_all_cpc_ads_daily_performance';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    start_date: startDateDmy,
    end_date: endDateDmy,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: Array<Record<string, unknown>>;
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      rows: [],
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  const rows: ShopeeAdsDailyRow[] = (Array.isArray(payload.response) ? payload.response : [])
    .map((r) => {
      const rawDate = String(r.date || '').trim();
      const parts = rawDate.split('-');
      const isoDate =
        parts.length === 3 && parts[2].length === 4
          ? `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`
          : rawDate;
      return {
        date: rawDate,
        iso_date: isoDate,
        impression: Math.round(Number(r.impression || 0)),
        clicks: Math.round(Number(r.clicks || 0)),
        ctr: Number(r.ctr || 0),
        direct_order: Math.round(Number(r.direct_order || 0)),
        broad_order: Math.round(Number(r.broad_order || 0)),
        direct_gmv: Math.round(Number(r.direct_gmv || 0)),
        broad_gmv: Math.round(Number(r.broad_gmv || 0)),
        expense: Math.round(Number(r.expense || 0)),
        direct_roas: Number(r.direct_roas || 0),
        broad_roas: Number(r.broad_roas || 0),
      };
    })
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.iso_date));
  return { ok: true, rows };
}

// ============================================================================
// 3. TIKTOK SHOP OPEN API (v202309 Global/ROW Indonesia — HMAC-SHA256)
// ============================================================================

export function getTikTokApiHost(mode: 'manual' | 'sandbox' | 'live'): string {
  return mode === 'live'
    ? 'https://open-api.tiktokglobalshop.com'
    : 'https://open-api-sandbox.tiktokglobalshop.com';
}

export function buildTikTokAuthUrl(params: {
  serviceId?: string | null;
  appKey?: string | null;
  state: string;
}): string {
  const qs = new URLSearchParams();
  if (params.serviceId && params.serviceId.trim()) {
    qs.set('service_id', params.serviceId.trim());
  } else if (params.appKey && params.appKey.trim()) {
    qs.set('app_key', params.appKey.trim());
  }
  qs.set('state', params.state);
  return `https://services.tiktokshop.com/open/authorize?${qs.toString()}`;
}

/**
 * TikTok Shop Open API v202309 HMAC-SHA256 request signing:
 *   sign = HMAC_SHA256(appSecret, appSecret + path + sortedQueryPairs + rawBody + appSecret)
 */
export function signTikTokRequest(params: {
  appSecret: string;
  apiPath: string;
  queryParams: Record<string, string>;
  rawBody?: string;
}): string {
  const sortedKeys = Object.keys(params.queryParams)
    .filter((k) => k !== 'sign' && k !== 'access_token')
    .sort();
  const paramStr = sortedKeys.map((k) => `${k}${params.queryParams[k]}`).join('');
  const payload = `${params.appSecret}${params.apiPath}${paramStr}${params.rawBody || ''}${params.appSecret}`;
  return createHmac('sha256', params.appSecret).update(payload).digest('hex');
}

export function verifyTikTokWebhookSignature(params: {
  appKey: string;
  appSecret: string;
  rawBody: string;
  receivedSignature: string;
}): boolean {
  if (!params.appKey || !params.appSecret || !params.receivedSignature) return false;
  const expected = createHmac('sha256', params.appSecret)
    .update(`${params.appKey}${params.rawBody}`)
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(params.receivedSignature.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function exchangeTikTokAuthCode(params: {
  appKey: string;
  appSecret: string;
  authCode: string;
}): Promise<{
  ok: boolean;
  access_token?: string;
  refresh_token?: string;
  access_token_expire_in?: number;
  refresh_token_expire_in?: number;
  seller_name?: string;
  error?: string;
}> {
  const qs = new URLSearchParams({
    app_key: params.appKey,
    app_secret: params.appSecret,
    auth_code: params.authCode,
    grant_type: 'authorized_code',
  });
  const res = await fetch(
    `https://auth.tiktok-shops.com/api/v2/token/get?${qs.toString()}`,
    { method: 'GET' }
  );
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: Record<string, unknown>;
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0) || !payload.data) {
    return {
      ok: false,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    access_token: String(payload.data.access_token || ''),
    refresh_token: String(payload.data.refresh_token || ''),
    access_token_expire_in: Number(payload.data.access_token_expire_in || 0),
    refresh_token_expire_in: Number(payload.data.refresh_token_expire_in || 0),
    seller_name: String(payload.data.seller_name || ''),
  };
}

/**
 * Konversi field `*_expire_in` dari TikTok (bisa berupa Unix epoch detik > 1e9 atau durasi detik) ke ISO timestamp.
 */
export function parseTikTokExpireIso(rawExpire: number | undefined | null, fallbackSec = 7 * 24 * 3600): string {
  const n = Number(rawExpire || 0);
  if (n > 1_000_000_000) {
    return new Date(n * 1000).toISOString();
  }
  if (n > 60) {
    return new Date(Date.now() + n * 1000).toISOString();
  }
  return new Date(Date.now() + fallbackSec * 1000).toISOString();
}

/**
 * Refresh access_token TikTok Shop (rotasi token otomatis sebelum kadaluarsa).
 */
export async function refreshTikTokAccessToken(params: {
  appKey: string;
  appSecret: string;
  refreshToken: string;
}): Promise<{
  ok: boolean;
  access_token?: string;
  refresh_token?: string;
  access_token_expire_in?: number;
  refresh_token_expire_in?: number;
  error?: string;
}> {
  const qs = new URLSearchParams({
    app_key: params.appKey,
    app_secret: params.appSecret,
    refresh_token: params.refreshToken,
    grant_type: 'refresh_token',
  });
  const res = await fetch(
    `https://auth.tiktok-shops.com/api/v2/token/refresh?${qs.toString()}`,
    { method: 'GET' }
  );
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: Record<string, unknown>;
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0) || !payload.data) {
    return {
      ok: false,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    access_token: String(payload.data.access_token || ''),
    refresh_token: String(payload.data.refresh_token || params.refreshToken),
    access_token_expire_in: Number(payload.data.access_token_expire_in || 0),
    refresh_token_expire_in: Number(payload.data.refresh_token_expire_in || 0),
  };
}

export interface TikTokAuthorizedShop {
  id: string;
  name: string;
  region: string;
  cipher: string;
  seller_type: string;
}

/**
 * GET /authorization/202309/shops — ambil daftar toko terotorisasi beserta `shop_cipher` wajib untuk API v202309.
 */
export async function fetchTikTokAuthorizedShops(params: {
  appKey: string;
  appSecret: string;
  accessToken: string;
  mode: 'manual' | 'sandbox' | 'live';
}): Promise<{ ok: boolean; shops: TikTokAuthorizedShop[]; error?: string }> {
  const host = getTikTokApiHost(params.mode);
  const apiPath = '/authorization/202309/shops';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const queryParams: Record<string, string> = {
    app_key: params.appKey,
    timestamp,
  };
  const sign = signTikTokRequest({
    appSecret: params.appSecret,
    apiPath,
    queryParams,
  });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': params.accessToken,
    },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { shops?: Array<Record<string, unknown>> };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      shops: [],
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  const shops: TikTokAuthorizedShop[] = (payload.data?.shops ?? []).map((s) => ({
    id: String(s.id || s.shop_id || ''),
    name: String(s.name || s.shop_name || ''),
    region: String(s.region || 'ID'),
    cipher: String(s.cipher || s.shop_cipher || ''),
    seller_type: String(s.seller_type || 'LOCAL'),
  }));
  return { ok: true, shops };
}

/**
 * POST /order/202309/orders/search — tarik daftar pesanan TikTok Shop + nomor resi + line_items.
 */
export async function fetchTikTokOrdersPage(params: {
  store: MarketplaceStoreRecord;
  createTimeGe?: number;
  createTimeLt?: number;
  updateTimeGe?: number;
  orderStatus?:
    | 'UNPAID'
    | 'AWAITING_SHIPMENT'
    | 'AWAITING_COLLECTION'
    | 'IN_TRANSIT'
    | 'DELIVERED'
    | 'COMPLETED'
    | 'CANCELLED';
  pageSize?: number;
  pageToken?: string;
}): Promise<{
  ok: boolean;
  orders: Array<Record<string, unknown>>;
  nextPageToken?: string;
  totalCount: number;
  error?: string;
}> {
  const { store } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, orders: [], totalCount: 0, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/order/202309/orders/search';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bodyObj: Record<string, unknown> = {};
  if (params.createTimeGe) bodyObj.create_time_ge = params.createTimeGe;
  if (params.createTimeLt) bodyObj.create_time_lt = params.createTimeLt;
  if (params.updateTimeGe) bodyObj.update_time_ge = params.updateTimeGe;
  if (params.orderStatus) bodyObj.order_status = params.orderStatus;
  const rawBody = JSON.stringify(bodyObj);

  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    page_size: String(Math.min(100, Math.max(10, params.pageSize || 50))),
    shop_cipher: store.shop_id,
    sort_field: 'create_time',
    sort_order: 'DESC',
    timestamp,
  };
  if (params.pageToken) {
    queryParams.page_token = params.pageToken;
  }

  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
    rawBody,
  });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: {
      orders?: Array<Record<string, unknown>>;
      next_page_token?: string;
      total_count?: number;
    };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      orders: [],
      totalCount: 0,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    orders: payload.data?.orders ?? [],
    nextPageToken: payload.data?.next_page_token || undefined,
    totalCount: Number(payload.data?.total_count || 0),
  };
}

/**
 * GET /order/202309/orders?ids=... — tarik detail 1 atau lebih order berdasarkan order_id (untuk Webhook real-time!).
 */
export async function fetchTikTokOrderDetail(params: {
  store: MarketplaceStoreRecord;
  orderIds: string[];
}): Promise<{ ok: boolean; orders: Array<Record<string, unknown>>; error?: string }> {
  const { store, orderIds } = params;
  const cleanIds = orderIds.map((x) => x.trim()).filter(Boolean).slice(0, 50);
  if (cleanIds.length === 0) return { ok: true, orders: [] };
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, orders: [], error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/order/202309/orders';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    ids: cleanIds.join(','),
    shop_cipher: store.shop_id,
    timestamp,
  };
  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
  });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { orders?: Array<Record<string, unknown>> };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      orders: [],
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return { ok: true, orders: payload.data?.orders ?? [] };
}

/**
 * POST /product/202309/products/search — tarik daftar produk aktif TikTok Shop (ID, judul, daftar SKU & stok).
 */
export async function fetchTikTokProductsPage(params: {
  store: MarketplaceStoreRecord;
  status?: 'ACTIVATE' | 'SELLER_DEACTIVATED' | 'ALL';
  pageSize?: number;
  pageToken?: string;
}): Promise<{
  ok: boolean;
  products: Array<Record<string, unknown>>;
  nextPageToken?: string;
  totalCount: number;
  error?: string;
}> {
  const { store } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      products: [],
      totalCount: 0,
      error: 'Kredensial / shop_cipher TikTok belum lengkap.',
    };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/product/202309/products/search';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bodyObj: Record<string, unknown> = {};
  if (params.status && params.status !== 'ALL') {
    bodyObj.status = params.status;
  }
  const rawBody = JSON.stringify(bodyObj);

  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    page_size: String(Math.min(100, Math.max(10, params.pageSize || 100))),
    shop_cipher: store.shop_id,
    timestamp,
  };
  if (params.pageToken) {
    queryParams.page_token = params.pageToken;
  }

  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
    rawBody,
  });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: {
      products?: Array<Record<string, unknown>>;
      next_page_token?: string;
      total_count?: number;
    };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      products: [],
      totalCount: 0,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    products: payload.data?.products ?? [],
    nextPageToken: payload.data?.next_page_token || undefined,
    totalCount: Number(payload.data?.total_count || 0),
  };
}

/**
 * GET /product/202309/products/{product_id} — tarik detail lengkap SKU (sales_attributes Warna/Ukuran + inventory).
 */
export async function fetchTikTokProductDetail(params: {
  store: MarketplaceStoreRecord;
  productId: string;
}): Promise<{ ok: boolean; product?: Record<string, unknown>; error?: string }> {
  const { store, productId } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/product/202309/products/${encodeURIComponent(productId)}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp,
  };
  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
  });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: Record<string, unknown>;
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0) || !payload.data) {
    return { ok: false, error: String(payload.message || `HTTP ${res.status}`) };
  }
  return { ok: true, product: payload.data };
}

/**
 * GET /finance/202309/statements — tarik daftar statement pencairan TikTok Shop terbaru (termasuk total fee & settlement).
 */
export async function fetchTikTokStatements(params: {
  store: MarketplaceStoreRecord;
  pageSize?: number;
  pageToken?: string;
}): Promise<{
  ok: boolean;
  statements: Array<Record<string, unknown>>;
  nextPageToken?: string;
  error?: string;
}> {
  const { store } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, statements: [], error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/finance/202309/statements';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    page_size: String(Math.min(100, Math.max(1, params.pageSize || 10))),
    shop_cipher: store.shop_id,
    sort_field: 'statement_time',
    sort_order: 'DESC',
    timestamp,
  };
  if (params.pageToken) queryParams.page_token = params.pageToken;

  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { statements?: Array<Record<string, unknown>>; next_page_token?: string };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return { ok: false, statements: [], error: String(payload.message || `HTTP ${res.status}`) };
  }
  return {
    ok: true,
    statements: payload.data?.statements ?? [],
    nextPageToken: payload.data?.next_page_token || undefined,
  };
}

/**
 * GET /finance/202501/statements/{statement_id}/statement_transactions — tarik rincian biaya aktual per order
 * (Komisi Platform, Dinamis, Voucher Xtra, Proses Rp 1.250, GMV Max Ads, Affiliate, & Ongkir).
 */
export async function fetchTikTokStatementTransactions(params: {
  store: MarketplaceStoreRecord;
  statementId: string;
  pageSize?: number;
  pageToken?: string;
}): Promise<{
  ok: boolean;
  transactions: Array<Record<string, unknown>>;
  nextPageToken?: string;
  totalCount: number;
  error?: string;
}> {
  const { store, statementId } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      transactions: [],
      totalCount: 0,
      error: 'Kredensial / shop_cipher TikTok belum lengkap.',
    };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/finance/202501/statements/${encodeURIComponent(statementId)}/statement_transactions`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    page_size: String(Math.min(100, Math.max(10, params.pageSize || 100))),
    shop_cipher: store.shop_id,
    sort_field: 'order_create_time',
    sort_order: 'DESC',
    timestamp,
  };
  if (params.pageToken) queryParams.page_token = params.pageToken;

  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: {
      transactions?: Array<Record<string, unknown>>;
      statement_transactions?: Array<Record<string, unknown>>;
      next_page_token?: string;
      total_count?: number;
    };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      transactions: [],
      totalCount: 0,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    transactions: payload.data?.transactions ?? payload.data?.statement_transactions ?? [],
    nextPageToken: payload.data?.next_page_token || undefined,
    totalCount: Number(payload.data?.total_count || 0),
  };
}

/**
 * GET /logistics/202309/warehouses — ambil daftar warehouse_id aktif TikTok Shop
 * (wajib disertakan saat POST inventory/update pada sebagian besar toko TikTok Indonesia v202309).
 */
export async function fetchTikTokWarehouses(params: {
  store: MarketplaceStoreRecord;
}): Promise<{
  ok: boolean;
  warehouses: Array<{ id: string; name: string; is_default: boolean; status: string }>;
  defaultWarehouseId: string | null;
  error?: string;
}> {
  const { store } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      warehouses: [],
      defaultWarehouseId: null,
      error: 'Kredensial / shop_cipher TikTok belum lengkap.',
    };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/logistics/202309/warehouses';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp,
  };
  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
  });
  const qs = new URLSearchParams({ ...queryParams, sign });
  try {
    const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'x-tts-access-token': store.access_token,
      },
    });
    const payload = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { warehouses?: Array<Record<string, unknown>> };
    };
    if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
      return {
        ok: false,
        warehouses: [],
        defaultWarehouseId: null,
        error: String(payload.message || `HTTP ${res.status}`),
      };
    }
    const rawList = Array.isArray(payload.data?.warehouses) ? payload.data!.warehouses! : [];
    const warehouses = rawList
      .map((w) => ({
        id: String(w.id || '').trim(),
        name: String(w.name || 'Warehouse').trim(),
        is_default: Boolean(w.is_default),
        status: String(w.effect_status || w.status || 'ENABLED').toUpperCase(),
      }))
      .filter((w) => Boolean(w.id));
    const preferred =
      warehouses.find((w) => w.is_default && w.status !== 'DISABLED') ||
      warehouses.find((w) => w.status !== 'DISABLED') ||
      warehouses[0] ||
      null;
    return {
      ok: true,
      warehouses,
      defaultWarehouseId: preferred?.id ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      warehouses: [],
      defaultWarehouseId: null,
      error: err instanceof Error ? err.message : 'Gagal fetch warehouse TikTok.',
    };
  }
}

export async function pushTikTokStockUpdate(params: {
  store: MarketplaceStoreRecord;
  productId: string;
  skuId: string;
  stock: number;
  warehouseId?: string | null;
}): Promise<{ ok: boolean; message: string }> {
  const { store, productId, skuId, stock, warehouseId } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      message: 'Kredensial OAuth TikTok Shop belum lengkap (mode Manual/Simulasi).',
    };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/product/202309/products/${encodeURIComponent(productId)}/inventory/update`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const invEntry: Record<string, unknown> = {
    quantity: Math.max(0, Math.floor(stock)),
  };
  if (warehouseId && warehouseId.trim()) {
    invEntry.warehouse_id = warehouseId.trim();
  }
  const rawBody = JSON.stringify({
    skus: [
      {
        id: skuId,
        inventory: [invEntry],
      },
    ],
  });
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp,
  };
  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
    rawBody,
  });

  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
    body: rawBody,
  });
  const data = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
  };
  if (!res.ok || (data.code !== undefined && data.code !== 0)) {
    return {
      ok: false,
      message: String(data.message || `HTTP ${res.status}`),
    };
  }
  return { ok: true, message: `TikTok product ${productId} / SKU ${skuId} updated -> ${stock} pcs` };
}

/**
 * POST /return_refund/202309/returns/search — tarik daftar pengembalian/retur/refund TikTok Shop.
 */
export async function fetchTikTokReturnsPage(params: {
  store: MarketplaceStoreRecord;
  createTimeGe?: number;
  pageSize?: number;
  pageToken?: string;
}): Promise<{
  ok: boolean;
  returns: Array<Record<string, unknown>>;
  nextPageToken?: string;
  totalCount: number;
  error?: string;
}> {
  const { store } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      returns: [],
      totalCount: 0,
      error: 'Kredensial / shop_cipher TikTok belum lengkap.',
    };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/return_refund/202309/returns/search';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bodyObj: Record<string, unknown> = {};
  if (params.createTimeGe) bodyObj.create_time_ge = params.createTimeGe;
  const rawBody = JSON.stringify(bodyObj);

  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    page_size: String(Math.min(50, Math.max(10, params.pageSize || 50))),
    shop_cipher: store.shop_id,
    timestamp,
  };
  if (params.pageToken) {
    queryParams.page_token = params.pageToken;
  }

  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
    rawBody,
  });
  const qs = new URLSearchParams({ ...queryParams, sign });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tts-access-token': store.access_token,
    },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: {
      return_orders?: Array<Record<string, unknown>>;
      next_page_token?: string;
      total_count?: number;
    };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      returns: [],
      totalCount: 0,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    returns: payload.data?.return_orders ?? [],
    nextPageToken: payload.data?.next_page_token || undefined,
    totalCount: Number(payload.data?.total_count || 0),
  };
}

/**
 * GET /fulfillment/202309/packages/{package_id}/handover_time_slots — cek slot pickup/dropoff kurir TikTok.
 */
export async function fetchTikTokPackageHandoverSlots(params: {
  store: MarketplaceStoreRecord;
  packageId: string;
}): Promise<{
  ok: boolean;
  can_pickup: boolean;
  can_drop_off: boolean;
  pickup_slots: Array<{ start_time: number; end_time: number; available: boolean }>;
  code?: number;
  scope_missing?: boolean;
  error?: string;
}> {
  const { store, packageId } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      can_pickup: false,
      can_drop_off: false,
      pickup_slots: [],
      error: 'Kredensial / shop_cipher TikTok belum lengkap.',
    };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/fulfillment/202309/packages/${encodeURIComponent(packageId)}/handover_time_slots`;
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: {
      can_pickup?: boolean;
      can_drop_off?: boolean;
      pickup_slots?: Array<{ start_time?: number; end_time?: number; available?: boolean }>;
    };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      can_pickup: false,
      can_drop_off: false,
      pickup_slots: [],
      code: payload.code,
      scope_missing: payload.code === 105005 || res.status === 401,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    can_pickup: Boolean(payload.data?.can_pickup),
    can_drop_off: Boolean(payload.data?.can_drop_off),
    pickup_slots: (payload.data?.pickup_slots ?? []).map((s) => ({
      start_time: Number(s.start_time || 0),
      end_time: Number(s.end_time || 0),
      available: s.available !== false,
    })),
  };
}

/**
 * POST /fulfillment/202309/packages/{package_id}/ship — Atur Pengiriman (Request Pickup / Drop-Off) TikTok Shop.
 */
export async function shipTikTokPackage(params: {
  store: MarketplaceStoreRecord;
  packageId: string;
  handoverMethod: 'PICKUP' | 'DROP_OFF';
  pickupSlot?: { start_time: number; end_time: number } | null;
}): Promise<{
  ok: boolean;
  code?: number;
  scope_missing?: boolean;
  error?: string;
}> {
  const { store, packageId, handoverMethod, pickupSlot } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/fulfillment/202309/packages/${encodeURIComponent(packageId)}/ship`;
  const bodyObj: Record<string, unknown> = {
    handover_method: handoverMethod,
  };
  if (handoverMethod === 'PICKUP' && pickupSlot && pickupSlot.start_time > 0 && pickupSlot.end_time > 0) {
    bodyObj.pickup_slot = {
      start_time: pickupSlot.start_time,
      end_time: pickupSlot.end_time,
    };
  }
  const rawBody = JSON.stringify(bodyObj);
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({
    appSecret: store.app_secret,
    apiPath,
    queryParams,
    rawBody,
  });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      code: payload.code,
      scope_missing: payload.code === 105005 || res.status === 401,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return { ok: true, code: 0 };
}

/**
 * GET /fulfillment/202309/packages/{package_id}/shipping_documents — Unduh URL PDF Label Resi Resmi TikTok (Thermal A6 100x150mm / A5).
 */
export async function fetchTikTokShippingDocument(params: {
  store: MarketplaceStoreRecord;
  packageId: string;
  documentType?: 'SHIPPING_LABEL' | 'SHIPPING_LABEL_AND_PACKING_SLIP';
  documentSize?: 'A6' | 'A5';
}): Promise<{
  ok: boolean;
  doc_url?: string;
  code?: number;
  scope_missing?: boolean;
  error?: string;
}> {
  const { store, packageId } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/fulfillment/202309/packages/${encodeURIComponent(packageId)}/shipping_documents`;
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    document_size: params.documentSize || 'A6',
    document_type: params.documentType || 'SHIPPING_LABEL',
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { doc_url?: string };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0) || !payload.data?.doc_url) {
    return {
      ok: false,
      code: payload.code,
      scope_missing: payload.code === 105005 || res.status === 401,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    doc_url: String(payload.data.doc_url),
    code: 0,
  };
}

/**
 * POST /api/v2/returns/confirm — setujui pengembalian/refund Shopee.
 */
export async function confirmShopeeReturn(params: {
  store: MarketplaceStoreRecord;
  returnSn: string;
}): Promise<{ ok: boolean; return_sn?: string; error?: string }> {
  const { store, returnSn } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/returns/confirm';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ return_sn: returnSn }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { return_sn?: string };
  };
  if (!res.ok || payload.error) {
    return { ok: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, return_sn: payload.response?.return_sn || returnSn };
}

/**
 * POST /api/v2/returns/dispute — ajukan banding / tolak retur Shopee.
 */
export async function disputeShopeeReturn(params: {
  store: MarketplaceStoreRecord;
  returnSn: string;
  email: string;
  disputeReason?: string;
  disputeReasonId?: number;
  disputeTextReason: string;
}): Promise<{ ok: boolean; return_sn?: string; error?: string }> {
  const { store, returnSn, email, disputeReasonId, disputeTextReason } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/returns/dispute';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      return_sn: returnSn,
      email: email || 'sapapa.id@gmail.com',
      dispute_reason_id: Number.isFinite(Number(disputeReasonId)) && Number(disputeReasonId) > 0 ? Number(disputeReasonId) : 1,
      dispute_text_reason: disputeTextReason,
    }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { return_sn?: string };
  };
  if (!res.ok || payload.error) {
    return { ok: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, return_sn: payload.response?.return_sn || returnSn };
}

/**
 * POST /return_refund/202309/returns/{return_id}/approve — setujui pengembalian/refund TikTok Shop.
 */
export async function approveTikTokReturn(params: {
  store: MarketplaceStoreRecord;
  returnId: string;
  decision?: 'APPROVE_REFUND' | 'APPROVE_RETURN' | 'APPROVE_RECEIVED_PACKAGE' | 'APPROVE_REPLACEMENT';
  buyerKeepItem?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, returnId } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/return_refund/202309/returns/${encodeURIComponent(returnId)}/approve`;
  const bodyObj: Record<string, unknown> = {
    decision: params.decision || 'APPROVE_RETURN',
  };
  if (params.buyerKeepItem) bodyObj.buyer_keep_item = true;
  const rawBody = JSON.stringify(bodyObj);
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams, rawBody });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return { ok: false, error: String(payload.message || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * POST /return_refund/202309/returns/{return_id}/reject — tolak retur/refund TikTok Shop.
 */
export async function rejectTikTokReturn(params: {
  store: MarketplaceStoreRecord;
  returnId: string;
  decision?: 'REJECT_REFUND' | 'REJECT_RETURN' | 'REJECT_RECEIVED_PACKAGE' | 'REJECT_REPLACEMENT';
  rejectReason: string;
  comment: string;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, returnId, rejectReason, comment } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/return_refund/202309/returns/${encodeURIComponent(returnId)}/reject`;
  const bodyObj = {
    decision: params.decision || 'REJECT_RETURN',
    reject_reason: rejectReason || 'seller_reject_apply_package_has_exceeded_service_sla',
    comment: comment || 'Produk sudah sesuai deskripsi dan lolos QC sebelum dikirim.',
  };
  const rawBody = JSON.stringify(bodyObj);
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams, rawBody });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return { ok: false, error: String(payload.message || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * GET /api/v2/payment/get_escrow_list — daftar pesanan Shopee yang dananya sudah cair (released escrow).
 */
export async function fetchShopeeEscrowList(params: {
  store: MarketplaceStoreRecord;
  releaseTimeFrom: number;
  releaseTimeTo: number;
  pageSize?: number;
  pageNo?: number;
}): Promise<{
  ok: boolean;
  escrow_list: Array<{ order_sn: string; payout_amount: number; escrow_release_time: number }>;
  more: boolean;
  error?: string;
}> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, escrow_list: [], more: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/payment/get_escrow_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    release_time_from: String(Math.floor(params.releaseTimeFrom)),
    release_time_to: String(Math.floor(params.releaseTimeTo)),
    page_size: String(Math.min(100, Math.max(1, params.pageSize || 50))),
    page_no: String(Math.max(1, params.pageNo || 1)),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      escrow_list?: Array<{ order_sn?: string; payout_amount?: number; escrow_release_time?: number }>;
      more?: boolean;
    };
  };
  if (!res.ok || payload.error) {
    return {
      ok: false,
      escrow_list: [],
      more: false,
      error: String(payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  const list = (payload.response?.escrow_list ?? []).map((x) => ({
    order_sn: String(x.order_sn || ''),
    payout_amount: Number(x.payout_amount || 0),
    escrow_release_time: Number(x.escrow_release_time || 0),
  }));
  return { ok: true, escrow_list: list, more: Boolean(payload.response?.more) };
}

/**
 * GET /api/v2/voucher/get_voucher_list — daftar voucher toko Shopee.
 */
export async function fetchShopeeVouchers(params: {
  store: MarketplaceStoreRecord;
  status?: 'all' | 'upcoming' | 'ongoing' | 'expired';
  pageNo?: number;
  pageSize?: number;
}): Promise<{ ok: boolean; vouchers: Array<Record<string, unknown>>; more: boolean; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, vouchers: [], more: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/voucher/get_voucher_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    status: params.status || 'all',
    page_no: String(Math.max(1, params.pageNo || 1)),
    page_size: String(Math.min(100, Math.max(1, params.pageSize || 50))),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { voucher_list?: Array<Record<string, unknown>>; more?: boolean };
  };
  if (!res.ok || payload.error) {
    return { ok: false, vouchers: [], more: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, vouchers: payload.response?.voucher_list ?? [], more: Boolean(payload.response?.more) };
}

/**
 * POST /api/v2/voucher/add_voucher — buat voucher toko baru di Shopee.
 */
export async function createShopeeVoucher(params: {
  store: MarketplaceStoreRecord;
  voucherName: string;
  voucherCode: string;
  startTime: number;
  endTime: number;
  rewardType: 1 | 2; // 1 = fixed amount, 2 = percentage
  discountAmount?: number;
  percentage?: number;
  maxPrice?: number;
  minBasketPrice: number;
  usageQuantity: number;
}): Promise<{ ok: boolean; voucher_id?: number; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/voucher/add_voucher';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const cleanCode = params.voucherCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5) || 'SP01';
  const bodyObj: Record<string, unknown> = {
    voucher_name: params.voucherName,
    voucher_code: cleanCode,
    start_time: Math.floor(params.startTime),
    end_time: Math.floor(params.endTime),
    voucher_type: 1, // Shop voucher
    reward_type: params.rewardType,
    usage_quantity: Math.max(1, Math.floor(params.usageQuantity)),
    min_basket_price: Math.max(0, Math.floor(params.minBasketPrice)),
    display_channel_list: [1],
  };
  if (params.rewardType === 1) {
    bodyObj.discount_amount = Math.max(100, Math.floor(params.discountAmount || 5000));
  } else {
    bodyObj.percentage = Math.min(90, Math.max(1, Math.floor(params.percentage || 10)));
    if (params.maxPrice && params.maxPrice > 0) bodyObj.max_price = Math.floor(params.maxPrice);
  }
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { voucher_id?: number };
  };
  if (!res.ok || payload.error) {
    return { ok: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, voucher_id: payload.response?.voucher_id };
}

/**
 * POST /api/v2/voucher/end_voucher — akhiri voucher aktif di Shopee.
 */
export async function endShopeeVoucher(params: {
  store: MarketplaceStoreRecord;
  voucherId: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, voucherId } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/voucher/end_voucher';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voucher_id: voucherId }),
  });
  const payload = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok || payload.error) {
    return { ok: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * GET /api/v2/discount/get_discount_list — daftar promo diskon toko Shopee.
 */
export async function fetchShopeeDiscounts(params: {
  store: MarketplaceStoreRecord;
  status?: 'all' | 'upcoming' | 'ongoing' | 'expired';
  pageNo?: number;
  pageSize?: number;
}): Promise<{ ok: boolean; discounts: Array<Record<string, unknown>>; more: boolean; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, discounts: [], more: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/discount/get_discount_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    discount_status: params.status || 'all',
    page_no: String(Math.max(1, params.pageNo || 1)),
    page_size: String(Math.min(100, Math.max(1, params.pageSize || 50))),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { discount_list?: Array<Record<string, unknown>>; more?: boolean };
  };
  if (!res.ok || payload.error) {
    return { ok: false, discounts: [], more: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, discounts: payload.response?.discount_list ?? [], more: Boolean(payload.response?.more) };
}

/**
 * POST /api/v2/discount/end_discount — akhiri promo diskon aktif di Shopee.
 */
export async function endShopeeDiscount(params: {
  store: MarketplaceStoreRecord;
  discountId: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, discountId } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/discount/end_discount';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ discount_id: discountId }),
  });
  const payload = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok || payload.error) {
    return { ok: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * POST /promotion/202309/activities/search — tarik daftar promo/flash sale TikTok Shop (otomatis aktif bila scope Promotion diizinkan).
 */
export async function fetchTikTokPromotions(params: {
  store: MarketplaceStoreRecord;
  pageSize?: number;
}): Promise<{ ok: boolean; activities: Array<Record<string, unknown>>; scope_missing?: boolean; error?: string }> {
  const { store } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, activities: [], error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/promotion/202309/activities/search';
  const rawBody = JSON.stringify({ page_size: Math.min(50, Math.max(1, params.pageSize || 30)) });
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams, rawBody });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { activities?: Array<Record<string, unknown>> };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      activities: [],
      scope_missing: payload.code === 105005,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return { ok: true, activities: payload.data?.activities ?? [] };
}

/**
 * GET /api/v2/sellerchat/get_conversation_list — daftar inbox chat pembeli Shopee.
 * PENTING Shopee API v2: `direction='older'` (tanpa next_timestamp_nano) mengembalikan percakapan TERBARU
 * mulai dari sekarang mundur ke belakang; sedangkan `direction='latest'` tanpa cursor malah mengambil chat terlama (tahun 2024)!
 */
export async function fetchShopeeConversations(params: {
  store: MarketplaceStoreRecord;
  type?: 'all' | 'unread' | 'pinned';
  direction?: 'older' | 'latest';
  pageSize?: number;
}): Promise<{ ok: boolean; conversations: Array<Record<string, unknown>>; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, conversations: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/sellerchat/get_conversation_list';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    direction: params.direction || 'older',
    type: params.type || 'all',
    page_size: String(Math.min(50, Math.max(1, params.pageSize || 25))),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { conversations?: Array<Record<string, unknown>> };
  };
  if (!res.ok || payload.error) {
    return { ok: false, conversations: [], error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, conversations: payload.response?.conversations ?? [] };
}

/**
 * GET /api/v2/sellerchat/get_message — isi pesan pada 1 percakapan Shopee.
 */
export async function fetchShopeeMessages(params: {
  store: MarketplaceStoreRecord;
  conversationId: string;
  pageSize?: number;
}): Promise<{ ok: boolean; messages: Array<Record<string, unknown>>; error?: string }> {
  const { store, conversationId } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, messages: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/sellerchat/get_message';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    conversation_id: conversationId,
    page_size: String(Math.min(50, Math.max(1, params.pageSize || 25))),
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { messages?: Array<Record<string, unknown>> };
  };
  if (!res.ok || payload.error) {
    return { ok: false, messages: [], error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, messages: payload.response?.messages ?? [] };
}

/**
 * POST /api/v2/sellerchat/send_message — kirim balasan chat teks ke pembeli Shopee.
 */
export async function sendShopeeChatMessage(params: {
  store: MarketplaceStoreRecord;
  toId: number;
  text: string;
}): Promise<{ ok: boolean; message_id?: string; error?: string }> {
  const { store, toId, text } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/sellerchat/send_message';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to_id: Number(toId),
      message_type: 'text',
      content: { text },
    }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { message_id?: string };
  };
  if (!res.ok || payload.error) {
    const rawErr = String(payload.message || payload.error || `HTTP ${res.status}`);
    const errLower = `${payload.error || ''} ${rawErr}`.toLowerCase();
    if (errLower.includes('shop_bound_subaccount') || errLower.includes('distribution')) {
      return {
        ok: false,
        error: `Shopee menolak balasan via API karena fitur "Distribusi Chat / Sub-Account" sedang aktif di Seller Centre. Matikan Distribusi Chat di Sub-Account Platform Shopee agar bisa balas langsung dari sini. (${rawErr})`,
      };
    }
    return { ok: false, error: rawErr };
  }
  return { ok: true, message_id: payload.response?.message_id };
}

/**
 * POST /api/v2/sellerchat/read_conversation — tandai percakapan Shopee sudah dibaca agar badge unread bersih.
 * Catatan: conversation_id Shopee adalah 64-bit integer (19 digit), WAJIB dikirim sebagai string agar tidak rusak oleh presisi JS Number.
 */
export async function markShopeeConversationRead(params: {
  store: MarketplaceStoreRecord;
  conversationId: string;
  lastReadMessageId: string;
}): Promise<{ ok: boolean }> {
  const { store, conversationId, lastReadMessageId } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id || !conversationId || !lastReadMessageId) {
    return { ok: false };
  }
  try {
    const host = getShopeeApiHost(store.mode);
    const apiPath = '/api/v2/sellerchat/read_conversation';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = signShopeeRequest({
      partnerId: store.partner_id,
      partnerKey: store.app_secret,
      apiPath,
      timestamp,
      accessToken: store.access_token,
      shopId: store.shop_id,
    });
    const qs = new URLSearchParams({
      partner_id: store.partner_id,
      timestamp: String(timestamp),
      access_token: store.access_token,
      shop_id: store.shop_id,
      sign,
    });
    const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversation_id: String(conversationId),
        last_read_message_id: String(lastReadMessageId),
      }),
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

/**
 * GET /api/v2/product/get_comment — tarik daftar ulasan & rating pembeli Shopee.
 */
export async function fetchShopeeComments(params: {
  store: MarketplaceStoreRecord;
  pageSize?: number;
  cursor?: string;
}): Promise<{ ok: boolean; comments: Array<Record<string, unknown>>; nextCursor?: string; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, comments: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/get_comment';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
    page_size: String(Math.min(100, Math.max(1, params.pageSize || 50))),
  });
  if (params.cursor) qs.set('cursor', params.cursor);
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { item_comment_list?: Array<Record<string, unknown>>; next_cursor?: string };
  };
  if (!res.ok || payload.error) {
    return { ok: false, comments: [], error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return {
    ok: true,
    comments: payload.response?.item_comment_list ?? [],
    nextCursor: payload.response?.next_cursor || undefined,
  };
}

/**
 * POST /api/v2/product/reply_comment — balas ulasan pembeli Shopee langsung dari Ops Hub.
 */
export async function replyShopeeComment(params: {
  store: MarketplaceStoreRecord;
  commentId: number;
  replyText: string;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, commentId, replyText } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/reply_comment';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      comment_list: [{ comment_id: Number(commentId), comment: replyText }],
    }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { result_list?: Array<{ fail_error?: string; fail_message?: string }> };
  };
  const itemFail = payload.response?.result_list?.find((r) => r.fail_error);
  if (!res.ok || payload.error || itemFail) {
    return {
      ok: false,
      error: String(itemFail?.fail_message || itemFail?.fail_error || payload.message || payload.error || `HTTP ${res.status}`),
    };
  }
  return { ok: true };
}

/**
 * GET /customer_service/202309/conversations — tarik daftar percakapan TikTok Shop CS (otomatis aktif saat scope CS diaktifkan).
 */
export async function fetchTikTokConversations(params: {
  store: MarketplaceStoreRecord;
  pageSize?: number;
}): Promise<{ ok: boolean; conversations: Array<Record<string, unknown>>; scope_missing?: boolean; error?: string }> {
  const { store } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, conversations: [], error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = '/customer_service/202309/conversations';
  // TikTok Customer Service API membatasi ketat `page_size` pada rentang 1..20 per halaman.
  const desiredTotal = Math.min(60, Math.max(1, params.pageSize || 20));
  const perPage = Math.min(20, desiredTotal);
  const allConversations: Array<Record<string, unknown>> = [];
  let pageToken = '';
  let pageCount = 0;

  while (allConversations.length < desiredTotal && pageCount < 3) {
    pageCount += 1;
    const queryParams: Record<string, string> = {
      app_key: store.app_key,
      page_size: String(perPage),
      shop_cipher: store.shop_id,
      timestamp: String(Math.floor(Date.now() / 1000)),
    };
    if (pageToken) {
      queryParams.page_token = pageToken;
    }
    const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams });
    const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    });
    const payload = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { conversations?: Array<Record<string, unknown>>; next_page_token?: string };
    };
    if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
      if (allConversations.length > 0) break;
      return {
        ok: false,
        conversations: [],
        scope_missing: payload.code === 105005,
        error: String(payload.message || `HTTP ${res.status}`),
      };
    }
    const chunk = payload.data?.conversations ?? [];
    allConversations.push(...chunk);
    const nextToken = String(payload.data?.next_page_token || '').trim();
    if (!nextToken || chunk.length < perPage) break;
    pageToken = nextToken;
  }

  return { ok: true, conversations: allConversations.slice(0, desiredTotal) };
}

/**
 * GET /customer_service/202309/conversations/{conversation_id}/messages — tarik isi pesan chat TikTok Shop.
 */
export async function fetchTikTokMessages(params: {
  store: MarketplaceStoreRecord;
  conversationId: string;
  pageSize?: number;
}): Promise<{ ok: boolean; messages: Array<Record<string, unknown>>; scope_missing?: boolean; error?: string }> {
  const { store, conversationId } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, messages: [], error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/customer_service/202309/conversations/${encodeURIComponent(conversationId)}/messages`;
  // TikTok Customer Service Messages API membatasi ketat `page_size` pada rentang 1..10 per halaman.
  const desiredTotal = Math.min(30, Math.max(1, params.pageSize || 20));
  const perPage = Math.min(10, desiredTotal);
  const allMessages: Array<Record<string, unknown>> = [];
  let pageToken = '';
  let pageCount = 0;

  while (allMessages.length < desiredTotal && pageCount < 3) {
    pageCount += 1;
    const queryParams: Record<string, string> = {
      app_key: store.app_key,
      page_size: String(perPage),
      shop_cipher: store.shop_id,
      sort_field: 'create_time',
      sort_order: 'DESC',
      timestamp: String(Math.floor(Date.now() / 1000)),
    };
    if (pageToken) {
      queryParams.page_token = pageToken;
    }
    const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams });
    const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    });
    const payload = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { messages?: Array<Record<string, unknown>>; next_page_token?: string };
    };
    if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
      if (allMessages.length > 0) break;
      return {
        ok: false,
        messages: [],
        scope_missing: payload.code === 105005,
        error: String(payload.message || `HTTP ${res.status}`),
      };
    }
    const chunk = payload.data?.messages ?? [];
    allMessages.push(...chunk);
    const nextToken = String(payload.data?.next_page_token || '').trim();
    if (!nextToken || chunk.length < perPage) break;
    pageToken = nextToken;
  }

  return { ok: true, messages: allMessages.slice(0, desiredTotal) };
}

/**
 * POST /customer_service/202309/conversations/{conversation_id}/messages — kirim balasan chat teks ke pembeli TikTok Shop.
 */
export async function sendTikTokChatMessage(params: {
  store: MarketplaceStoreRecord;
  conversationId: string;
  text: string;
}): Promise<{ ok: boolean; message_id?: string; scope_missing?: boolean; error?: string }> {
  const { store, conversationId, text } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/customer_service/202309/conversations/${encodeURIComponent(conversationId)}/messages`;
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const rawBody = JSON.stringify({
    type: 'TEXT',
    content: JSON.stringify({ content: text }),
  });
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams, rawBody });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { message_id?: string };
  };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return {
      ok: false,
      scope_missing: payload.code === 105005,
      error: String(payload.message || `HTTP ${res.status}`),
    };
  }
  return { ok: true, message_id: payload.data?.message_id };
}

/**
 * GET /api/v2/account_health/get_shop_performance — tarik metrik Kesehatan & SLA Toko Shopee live.
 */
export async function fetchShopeeShopPerformance(params: {
  store: MarketplaceStoreRecord;
}): Promise<{
  ok: boolean;
  overall_performance?: {
    rating?: number;
    fulfillment_failed?: number;
    listing_failed?: number;
    custom_service_failed?: number;
  };
  metric_list: Array<Record<string, unknown>>;
  error?: string;
}> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, metric_list: [], error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/account_health/get_shop_performance';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: {
      overall_performance?: {
        rating?: number;
        fulfillment_failed?: number;
        listing_failed?: number;
        custom_service_failed?: number;
      };
      metric_list?: Array<Record<string, unknown>>;
    };
  };
  if (!res.ok || payload.error) {
    return { ok: false, metric_list: [], error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return {
    ok: true,
    overall_performance: payload.response?.overall_performance,
    metric_list: payload.response?.metric_list ?? [],
  };
}

/**
 * GET /api/v2/shop/get_profile — logo & nama profil toko Shopee.
 */
export async function fetchShopeeShopProfile(params: {
  store: MarketplaceStoreRecord;
}): Promise<{ ok: boolean; shop_name?: string; shop_logo?: string; error?: string }> {
  const { store } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/shop/get_profile';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, { method: 'GET' });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { shop_name?: string; shop_logo?: string };
  };
  if (!res.ok || payload.error) {
    return { ok: false, error: String(payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true, shop_name: payload.response?.shop_name, shop_logo: payload.response?.shop_logo };
}

/**
 * POST /api/v2/product/update_price — update harga jual 1 produk/variasi langsung ke Shopee.
 */
export async function pushShopeePriceUpdate(params: {
  store: MarketplaceStoreRecord;
  itemId: string;
  modelId?: string | null;
  originalPrice: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, itemId, modelId, originalPrice } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/update_price';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const numModel = modelId && Number(modelId) > 0 ? Number(modelId) : 0;
  const priceItem: Record<string, unknown> = {
    original_price: Math.max(100, Math.round(originalPrice)),
  };
  if (numModel > 0) priceItem.model_id = numModel;
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      item_id: Number(itemId),
      price_list: [priceItem],
    }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { failure_list?: Array<{ failed_reason?: string }> };
  };
  const fail = payload.response?.failure_list?.[0];
  if (!res.ok || payload.error || fail) {
    return { ok: false, error: String(fail?.failed_reason || payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * POST /api/v2/product/unlist_item — aktifkan (unlist=false) atau nonaktifkan/arsipkan (unlist=true) produk Shopee.
 */
export async function pushShopeeUnlistStatus(params: {
  store: MarketplaceStoreRecord;
  itemId: string;
  unlist: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, itemId, unlist } = params;
  if (!store.partner_id || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial OAuth Shopee belum lengkap.' };
  }
  const host = getShopeeApiHost(store.mode);
  const apiPath = '/api/v2/product/unlist_item';
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeRequest({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    apiPath,
    timestamp,
    accessToken: store.access_token,
    shopId: store.shop_id,
  });
  const qs = new URLSearchParams({
    partner_id: store.partner_id,
    timestamp: String(timestamp),
    access_token: store.access_token,
    shop_id: store.shop_id,
    sign,
  });
  const res = await fetch(`${host}${apiPath}?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      item_list: [{ item_id: Number(itemId), unlist }],
    }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    response?: { failure_list?: Array<{ failed_reason?: string }> };
  };
  const fail = payload.response?.failure_list?.[0];
  if (!res.ok || payload.error || fail) {
    return { ok: false, error: String(fail?.failed_reason || payload.message || payload.error || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * POST /product/202309/products/{product_id}/prices/update — update harga jual SKU langsung ke TikTok Shop.
 */
export async function pushTikTokPriceUpdate(params: {
  store: MarketplaceStoreRecord;
  productId: string;
  skuId: string;
  priceAmount: number;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, productId, skuId, priceAmount } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/product/202309/products/${encodeURIComponent(productId)}/prices/update`;
  const rawBody = JSON.stringify({
    skus: [
      {
        id: String(skuId),
        price: {
          amount: String(Math.max(100, Math.round(priceAmount))),
          currency: 'IDR',
        },
      },
    ],
  });
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams, rawBody });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return { ok: false, error: String(payload.message || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * POST /product/202309/products/activate atau /deactivate — aktifkan/nonaktifkan produk TikTok Shop.
 */
export async function pushTikTokProductStatus(params: {
  store: MarketplaceStoreRecord;
  productIds: string[];
  activate: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const { store, productIds, activate } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return { ok: false, error: 'Kredensial / shop_cipher TikTok belum lengkap.' };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = activate ? '/product/202309/products/activate' : '/product/202309/products/deactivate';
  const rawBody = JSON.stringify({ product_ids: productIds });
  const queryParams: Record<string, string> = {
    app_key: store.app_key,
    shop_cipher: store.shop_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const sign = signTikTokRequest({ appSecret: store.app_secret, apiPath, queryParams, rawBody });
  const res = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...queryParams, sign }).toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': store.access_token },
    body: rawBody,
  });
  const payload = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
  if (!res.ok || (payload.code !== undefined && payload.code !== 0)) {
    return { ok: false, error: String(payload.message || `HTTP ${res.status}`) };
  }
  return { ok: true };
}

/**
 * Helper aman deteksi error tabel Supabase belum dibuat (`42P01` / `PGRST205`).
 */
export function isMissingTableError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}
