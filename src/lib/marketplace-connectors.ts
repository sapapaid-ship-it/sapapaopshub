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
  const b = Buffer.from(params.receivedSignature.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function exchangeShopeeAuthCode(params: {
  partnerId: string;
  partnerKey: string;
  code: string;
  shopId: string;
  mode: 'manual' | 'sandbox' | 'live';
}): Promise<{
  ok: boolean;
  access_token?: string;
  refresh_token?: string;
  expire_in?: number;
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

  const url = `${host}${apiPath}?partner_id=${encodeURIComponent(params.partnerId)}&timestamp=${timestamp}&sign=${sign}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: params.code,
      shop_id: Number(params.shopId),
      partner_id: Number(params.partnerId),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.error) {
    return {
      ok: false,
      error: String(data.message || data.error || `HTTP ${res.status}`),
    };
  }
  return {
    ok: true,
    access_token: String(data.access_token || ''),
    refresh_token: String(data.refresh_token || ''),
    expire_in: Number(data.expire_in || 14400),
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
  const body = {
    item_id: Number(itemId),
    stock_list: [
      {
        model_id: modelId ? Number(modelId) : 0,
        seller_stock: [{ stock: Math.max(0, Math.floor(stock)) }],
      },
    ],
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.error) {
    return {
      ok: false,
      message: String(data.message || data.error || `HTTP ${res.status}`),
    };
  }
  return { ok: true, message: `Shopee item ${itemId} updated -> ${stock} pcs` };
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
  updateTimeGe?: number;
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
  if (params.updateTimeGe) bodyObj.update_time_ge = params.updateTimeGe;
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

export async function pushTikTokStockUpdate(params: {
  store: MarketplaceStoreRecord;
  productId: string;
  skuId: string;
  stock: number;
}): Promise<{ ok: boolean; message: string }> {
  const { store, productId, skuId, stock } = params;
  if (!store.app_key || !store.app_secret || !store.access_token || !store.shop_id) {
    return {
      ok: false,
      message: 'Kredensial OAuth TikTok Shop belum lengkap (mode Manual/Simulasi).',
    };
  }
  const host = getTikTokApiHost(store.mode);
  const apiPath = `/product/202309/products/${encodeURIComponent(productId)}/inventory/update`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = JSON.stringify({
    skus: [
      {
        id: skuId,
        inventory: [{ quantity: Math.max(0, Math.floor(stock)) }],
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
