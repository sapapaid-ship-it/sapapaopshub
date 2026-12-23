export interface FeeLineItem {
  key: string;
  label: string;
  amount: number; // positif = potongan biaya (Rp)
  pct: number; // persen terhadap seller_revenue
  category: 'admin' | 'program' | 'ads' | 'affiliate' | 'shipping' | 'fixed' | 'tax';
}

export interface OrderFeeBreakdown {
  source: 'actual_settlement' | 'estimated';
  catalog_price: number;
  seller_discount: number;
  platform_discount: number;
  buyer_paid: number;
  seller_revenue: number;
  platform_commission: number;
  dynamic_commission: number;
  program_cashback_fee: number;
  shipping_program_fee: number;
  fixed_process_fee: number;
  pph22_tax: number;
  affiliate_commission: number;
  gmv_max_ads_fee: number;
  other_fee: number;
  total_fees: number;
  total_fees_pct: number;
  net_settlement: number;
  items: FeeLineItem[];
}

export interface ChannelFeeSettingRow {
  channel: string;
  admin_fee_pct: number;
  extra_program_fee_pct: number;
  fixed_fee_per_order: number;
  ops_packing_cost?: number;
}

const FEE_MARKER = '||FEE:';

function roundPct(amount: number, base: number): number {
  if (!Number.isFinite(base) || base <= 0) return 0;
  return Number(((Math.abs(amount) / base) * 100).toFixed(2));
}

function buildLineItems(b: {
  channel?: string;
  seller_revenue: number;
  platform_commission: number;
  dynamic_commission: number;
  program_cashback_fee: number;
  shipping_program_fee: number;
  fixed_process_fee: number;
  pph22_tax: number;
  affiliate_commission: number;
  gmv_max_ads_fee: number;
  other_fee: number;
}): FeeLineItem[] {
  const ch = String(b.channel || '').trim().toLowerCase();
  const isShopee = ch === 'shopee' || ch === 'sh';
  const isTiktok = ch === 'tiktok' || ch === 'tt';

  // Urutan & penamaan mengikuti Detail Penyelesaian Pembayaran Seller Center tiap channel
  const rows: Array<{
    key: string;
    label: string;
    amount: number;
    category: FeeLineItem['category'];
  }> = [
    {
      key: 'platform_commission',
      label: isShopee ? 'Biaya Administrasi Shopee' : 'Biaya komisi platform',
      amount: Math.round(Math.abs(b.platform_commission)),
      category: 'admin',
    },
    {
      key: 'shipping_program_fee',
      label: isShopee ? 'Biaya Ongkir / Proteksi Pengiriman' : 'Ongkir',
      amount: Math.round(Math.abs(b.shipping_program_fee)),
      category: 'shipping',
    },
    {
      key: 'affiliate_commission',
      label: isShopee ? 'Komisi Afiliasi (AMS Shopee)' : 'Komisi Afiliasi',
      amount: Math.round(Math.abs(b.affiliate_commission)),
      category: 'affiliate',
    },
    {
      key: 'dynamic_commission',
      label: 'Komisi dinamis',
      amount: Math.round(Math.abs(b.dynamic_commission)),
      category: 'program',
    },
    {
      key: 'program_cashback_fee',
      label: isShopee
        ? 'Biaya Layanan Program (XTRA / Promo)'
        : isTiktok
          ? 'Biaya layanan Program Growth Xtra'
          : 'Biaya layanan program',
      amount: Math.round(Math.abs(b.program_cashback_fee)),
      category: 'program',
    },
    {
      key: 'fixed_process_fee',
      label: 'Biaya pemrosesan pesanan',
      amount: Math.round(Math.abs(b.fixed_process_fee)),
      category: 'fixed',
    },
    {
      key: 'pph22_tax',
      label: 'PPh Pasal 22 dipungut',
      amount: Math.round(Math.abs(b.pph22_tax)),
      category: 'tax',
    },
    {
      key: 'gmv_max_ads_fee',
      label: isShopee
        ? 'Biaya Teknis / Layanan Escrow'
        : isTiktok
          ? 'Biaya Ads (GMV Max)'
          : 'Biaya Ads / Layanan',
      amount: Math.round(Math.abs(b.gmv_max_ads_fee)),
      category: isShopee ? 'program' : 'ads',
    },
    {
      key: 'other_fee',
      label: 'Biaya layanan lainnya',
      amount: Math.round(Math.abs(b.other_fee)),
      category: 'program',
    },
  ];

  return rows
    .filter((r) => r.amount > 0)
    .map((r) => ({
      ...r,
      pct: roundPct(r.amount, b.seller_revenue),
    }));
}

/**
 * Konversi 1 transaksi settlement aktual TikTok Shop Finance v202501 (`statement_transactions`)
 * menjadi rincian biaya 100% valid (Rp + % terhadap omzet seller).
 */
export function parseTikTokFinanceTransaction(
  tx: Record<string, unknown>,
  prevBreakdown?: OrderFeeBreakdown | null
): OrderFeeBreakdown | null {
  const revenue = Math.round(Number(tx.revenue_amount || 0));
  if (revenue <= 0) return null;

  const feeTaxBrk = (tx.fee_tax_breakdown as Record<string, unknown> | undefined) ?? {};
  const feeObj = (feeTaxBrk.fee ?? {}) as Record<string, unknown>;
  const taxObj = (feeTaxBrk.tax ?? {}) as Record<string, unknown>;
  const absFee = (key: string) => Math.round(Math.abs(Number(feeObj[key] || 0)));
  const absTax = (key: string) => Math.round(Math.abs(Number(taxObj[key] || 0)));

  const platformCommission = absFee('platform_commission_amount') + absFee('referral_fee_amount');
  const dynamicCommission =
    absFee('dynamic_commission_amount') +
    absFee('mall_service_fee_amount') +
    absFee('platform_special_service_fee_amount') +
    absFee('seller_growth_fee_amount');
  const programCashbackFee =
    absFee('bonus_cashback_service_fee_amount') +
    absFee('cofunded_promotion_service_fee_amount') +
    absFee('flash_sales_service_fee_amount') +
    absFee('live_specials_fee_amount') +
    absFee('sfp_service_fee_amount') +
    absFee('sfp_plus_service_fee_amount') +
    absFee('gmv_max_coupon_fee') +
    absFee('campaign_resource_fee') +
    absFee('brand_campaign_fee');
  const fixedProcessFee =
    absFee('vn_fix_infrastructure_fee') +
    absFee('fee_per_item_sold_amount') +
    absFee('small_order_fee_amount') +
    absFee('dt_handling_fee_amount');
  const gmvMaxAdsFee =
    absFee('gmv_max_ad_fee_amount') +
    absFee('ai_business_autopilot_marketing_cost') +
    absFee('cps_shop_ads_commission_tax_amount');
  const affiliateCommission =
    absFee('affiliate_commission_amount') +
    absFee('affiliate_ads_commission_amount') +
    absFee('affiliate_partner_commission_amount') +
    absFee('external_affiliate_marketing_fee_amount') +
    absFee('auto_post_shoppable_video_commission_fee') +
    absFee('cofunded_creator_bonus_amount');
  const shippingProgramFee = Math.round(Math.abs(Number(tx.shipping_cost_amount || 0)));
  const pph22Tax = absTax('article_22_income_tax_withheld');

  const totalFeeTaxAbs = Math.round(Math.abs(Number(tx.fee_tax_amount || 0)));
  const accountedFeeTax =
    platformCommission +
    dynamicCommission +
    programCashbackFee +
    fixedProcessFee +
    pph22Tax +
    gmvMaxAdsFee +
    affiliateCommission;
  const otherFee = Math.max(0, totalFeeTaxAbs - accountedFeeTax);

  const settlementRaw = Number(tx.settlement_amount || 0);
  const totalFees = totalFeeTaxAbs + shippingProgramFee;
  const netSettlement =
    settlementRaw > 0 ? Math.round(settlementRaw) : Math.max(0, revenue - totalFees);

  const revBreakdown = (tx.revenue_breakdown ?? {}) as Record<string, unknown>;
  const catalogPrice =
    Math.round(Number(revBreakdown.subtotal_before_discount_amount || 0)) ||
    prevBreakdown?.catalog_price ||
    revenue;
  const sellerDiscount =
    Math.round(Math.abs(Number(revBreakdown.seller_discount_amount || 0))) ||
    prevBreakdown?.seller_discount ||
    Math.max(0, catalogPrice - revenue);
  const platformDiscount = prevBreakdown?.platform_discount || 0;
  const buyerPaid = prevBreakdown?.buyer_paid || Math.max(0, revenue - platformDiscount);

  const items = buildLineItems({
    seller_revenue: revenue,
    platform_commission: platformCommission,
    dynamic_commission: dynamicCommission,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: gmvMaxAdsFee,
    other_fee: otherFee,
  });

  return {
    source: 'actual_settlement',
    catalog_price: catalogPrice,
    seller_discount: sellerDiscount,
    platform_discount: platformDiscount,
    buyer_paid: buyerPaid,
    seller_revenue: revenue,
    platform_commission: platformCommission,
    dynamic_commission: dynamicCommission,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: gmvMaxAdsFee,
    other_fee: otherFee,
    total_fees: totalFees,
    total_fees_pct: roundPct(totalFees, revenue),
    net_settlement: netSettlement,
    items,
  };
}

/**
 * Konversi rincian aktual Shopee Escrow Detail (`/api/v2/payment/get_escrow_detail` -> `order_income`)
 * menjadi `OrderFeeBreakdown` 100% akurat hingga ke rupiah (berbeda-beda tiap pesanan!).
 */
export function parseShopeeEscrowDetail(
  income: Record<string, unknown>,
  prevBreakdown?: OrderFeeBreakdown | null
): OrderFeeBreakdown | null {
  const num = (v: unknown) => {
    const n = Number(v || 0);
    return Number.isFinite(n) ? n : 0;
  };
  const pos = (v: unknown) => Math.round(Math.max(0, num(v)));

  const orderSellingPrice = pos(
    income.order_selling_price || income.order_discounted_price || income.cost_of_goods_sold
  );
  const catalogPrice =
    pos(income.order_original_price || income.original_price) ||
    prevBreakdown?.catalog_price ||
    orderSellingPrice;
  const voucherSeller = pos(income.voucher_from_seller);
  const sellerCoinCashback = pos(income.seller_coin_cash_back);
  const sellerDiscountRaw = pos(income.order_seller_discount || income.seller_discount);
  const sellerDiscount = Math.max(sellerDiscountRaw, Math.max(0, catalogPrice - orderSellingPrice)) + voucherSeller + sellerCoinCashback;
  const platformDiscount = pos(income.voucher_from_shopee) + pos(income.shopee_discount) + pos(income.coins);
  const buyerPaid = pos(income.buyer_total_amount) || Math.max(0, orderSellingPrice - voucherSeller - platformDiscount);

  // Pendapatan kotor seller per pesanan (setelah diskon produk & voucher toko yang ditanggung seller)
  const sellerRevenue = Math.max(0, orderSellingPrice - voucherSeller - sellerCoinCashback);
  if (sellerRevenue <= 0 && orderSellingPrice <= 0) return null;

  const escrowAmount = pos(income.escrow_amount_after_adjustment || income.escrow_amount);

  const platformCommission = pos(income.commission_fee);
  const programCashbackFee = pos(income.service_fee) + pos(income.campaign_fee);
  const fixedProcessFee = pos(income.seller_order_processing_fee);
  const pph22Tax =
    pos(income.withholding_tax) +
    pos(income.withholding_cit_tax) +
    pos(income.withholding_pit_tax) +
    pos(income.withholding_vat_tax) +
    pos(income.escrow_tax);

  const rawItems = Array.isArray(income.items)
    ? (income.items as Array<Record<string, unknown>>)
    : [];
  const itemAmsSum = rawItems.reduce((s, it) => s + pos(it.ams_commission_fee), 0);
  const affiliateCommission = Math.max(pos(income.order_ams_commission_fee), itemAmsSum);

  const shippingProgramFee =
    pos(income.delivery_seller_protection_fee_premium_amount) +
    pos(income.shipping_seller_protection_fee_amount) +
    pos(income.lff_seller_protection_fee_amount) +
    pos(income.final_shipping_fee) +
    pos(income.final_return_to_seller_shipping_fee) +
    pos(income.reverse_shipping_fee);

  const gmvMaxAdsFee = pos(income.ads_escrow_top_up_fee_or_technical_support_fee);
  const explicitOther =
    pos(income.seller_transaction_fee) +
    pos(income.fbs_fee) +
    pos(income.sspl_fee) +
    pos(income.return_handling_fee) +
    pos(income.overseas_return_service_fee);

  const accountedFees =
    platformCommission +
    programCashbackFee +
    fixedProcessFee +
    pph22Tax +
    affiliateCommission +
    shippingProgramFee +
    gmvMaxAdsFee +
    explicitOther;

  // Pastikan `sellerRevenue - totalFees === escrowAmount` bila Shopee memberikan escrow positif
  const impliedTotalFees = escrowAmount > 0 ? Math.max(0, sellerRevenue - escrowAmount) : accountedFees;
  const residualOther = Math.max(0, impliedTotalFees - accountedFees);
  const otherFee = explicitOther + residualOther;
  const totalFees = accountedFees + residualOther;
  const netSettlement = escrowAmount > 0 ? escrowAmount : Math.max(0, sellerRevenue - totalFees);

  const items = buildLineItems({
    channel: 'shopee',
    seller_revenue: sellerRevenue,
    platform_commission: platformCommission,
    dynamic_commission: 0,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: gmvMaxAdsFee,
    other_fee: otherFee,
  });

  return {
    source: 'actual_settlement',
    catalog_price: catalogPrice,
    seller_discount: sellerDiscount,
    platform_discount: platformDiscount,
    buyer_paid: buyerPaid,
    seller_revenue: sellerRevenue,
    platform_commission: platformCommission,
    dynamic_commission: 0,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: gmvMaxAdsFee,
    other_fee: otherFee,
    total_fees: totalFees,
    total_fees_pct: roundPct(totalFees, sellerRevenue),
    net_settlement: netSettlement,
    items,
  };
}

/**
 * Hitung estimasi rincian biaya Seller Center untuk pesanan yang belum cair (Perlu Dikirim / Dikirim)
 * memakai profil persentase aktual SAPAPA (TikTok Indonesia / Shopee Indonesia / Lazada).
 */
export const DEFAULT_TIKTOK_AFFILIATE_EST_PCT = 3.7;

export function buildEstimatedOrderFeeBreakdown(params: {
  channel: string;
  sellerRevenue: number;
  catalogPrice?: number;
  sellerDiscount?: number;
  platformDiscount?: number;
  buyerPaid?: number;
  feeSetting?: ChannelFeeSettingRow | null;
  affiliateRatePct?: number;
}): OrderFeeBreakdown {
  const ch = String(params.channel || 'tiktok').toLowerCase();
  const revenue = Math.max(0, Math.round(Number(params.sellerRevenue || 0)));
  const catalogPrice = Math.max(revenue, Math.round(Number(params.catalogPrice || revenue)));
  const sellerDiscount = Math.max(0, Math.round(Number(params.sellerDiscount || catalogPrice - revenue)));
  const platformDiscount = Math.max(0, Math.round(Number(params.platformDiscount || 0)));
  const buyerPaid = Math.max(
    0,
    Math.round(Number(params.buyerPaid ?? Math.max(0, revenue - platformDiscount)))
  );

  if (ch === 'reseller' || revenue <= 0) {
    return {
      source: 'actual_settlement',
      catalog_price: catalogPrice,
      seller_discount: sellerDiscount,
      platform_discount: 0,
      buyer_paid: revenue,
      seller_revenue: revenue,
      platform_commission: 0,
      dynamic_commission: 0,
      program_cashback_fee: 0,
      shipping_program_fee: 0,
      fixed_process_fee: 0,
      pph22_tax: 0,
      affiliate_commission: 0,
      gmv_max_ads_fee: 0,
      other_fee: 0,
      total_fees: 0,
      total_fees_pct: 0,
      net_settlement: revenue,
      items: [],
    };
  }

  let platformCommission = 0;
  let dynamicCommission = 0;
  let programCashbackFee = 0;
  let shippingProgramFee = 0;
  let fixedProcessFee = 1250;
  let pph22Tax = 0;
  let affiliateCommission = 0;

  if (ch === 'tiktok') {
    // Mengikuti pengaturan toko di `marketplace_fee_settings` (kalibrasi aktual SAPAPA: 5% Admin + 13.5% Program/PPh/Ongkir + Rp 1.250 + ~3.7% estimasi Komisi Afiliasi)
    const adminPct = Number(params.feeSetting?.admin_fee_pct ?? 5.0);
    const extraPct = Number(params.feeSetting?.extra_program_fee_pct ?? 13.5);
    const estAffPct =
      params.affiliateRatePct !== undefined
        ? Math.max(0, Number(params.affiliateRatePct))
        : DEFAULT_TIKTOK_AFFILIATE_EST_PCT;
    fixedProcessFee = Math.round(Number(params.feeSetting?.fixed_fee_per_order ?? 1250));
    platformCommission = Math.round((revenue * adminPct) / 100);
    affiliateCommission = Math.round((revenue * estAffPct) / 100);
    // Pecah 13.5% sesuai rincian aktual TikTok Seller Center SAPAPA:
    // Komisi dinamis (8.0%), Program Growth Xtra (4.0%), PPh Pasal 22 (0.5%), Ongkir (~1.0%)
    const totalExtraRp = Math.round((revenue * extraPct) / 100);
    dynamicCommission = Math.round(totalExtraRp * (8.0 / 13.5));
    programCashbackFee = Math.round(totalExtraRp * (4.0 / 13.5));
    pph22Tax = Math.round(totalExtraRp * (0.5 / 13.5));
    shippingProgramFee = Math.max(
      0,
      totalExtraRp - dynamicCommission - programCashbackFee - pph22Tax
    );
  } else {
    const adminPct = Number(params.feeSetting?.admin_fee_pct ?? (ch === 'shopee' ? 8.25 : 7.0));
    const programPct = Number(params.feeSetting?.extra_program_fee_pct ?? (ch === 'shopee' ? 12.5 : 6.0));
    fixedProcessFee = Math.round(Number(params.feeSetting?.fixed_fee_per_order ?? 1250));
    platformCommission = Math.round((revenue * adminPct) / 100);
    if (ch === 'shopee') {
      pph22Tax = Math.round((revenue * 0.5) / 100);
      programCashbackFee = Math.max(0, Math.round((revenue * programPct) / 100) - pph22Tax);
    } else {
      programCashbackFee = Math.round((revenue * programPct) / 100);
    }
  }

  const totalFees =
    platformCommission +
    dynamicCommission +
    programCashbackFee +
    shippingProgramFee +
    fixedProcessFee +
    pph22Tax +
    affiliateCommission;
  const netSettlement = Math.max(0, revenue - totalFees);

  const items = buildLineItems({
    channel: ch,
    seller_revenue: revenue,
    platform_commission: platformCommission,
    dynamic_commission: dynamicCommission,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: 0,
    other_fee: 0,
  });

  return {
    source: 'estimated',
    catalog_price: catalogPrice,
    seller_discount: sellerDiscount,
    platform_discount: platformDiscount,
    buyer_paid: buyerPaid,
    seller_revenue: revenue,
    platform_commission: platformCommission,
    dynamic_commission: dynamicCommission,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: 0,
    other_fee: 0,
    total_fees: totalFees,
    total_fees_pct: roundPct(totalFees, revenue),
    net_settlement: netSettlement,
    items,
  };
}

/**
 * Simpan ringkasan rincian biaya di kolom `orders.notes` secara aman (tanpa memerlukan migrasi kolom baru).
 */
export function encodeOrderNotesWithFees(
  humanNote: string | null | undefined,
  breakdown: OrderFeeBreakdown
): string {
  const clean = stripFeeMarkerFromNotes(humanNote);
  const compact = {
    s: breakdown.source === 'actual_settlement' ? 'a' : 'e',
    cp: breakdown.catalog_price,
    sd: breakdown.seller_discount,
    pd: breakdown.platform_discount,
    bp: breakdown.buyer_paid,
    sr: breakdown.seller_revenue,
    pc: breakdown.platform_commission,
    dc: breakdown.dynamic_commission,
    pf: breakdown.program_cashback_fee,
    sf: breakdown.shipping_program_fee,
    fx: breakdown.fixed_process_fee,
    tx: breakdown.pph22_tax,
    af: breakdown.affiliate_commission,
    ad: breakdown.gmv_max_ads_fee,
    ot: breakdown.other_fee,
    tf: breakdown.total_fees,
    ns: breakdown.net_settlement,
  };
  return clean ? `${clean} ${FEE_MARKER}${JSON.stringify(compact)}` : `${FEE_MARKER}${JSON.stringify(compact)}`;
}

export function stripFeeMarkerFromNotes(rawNotes: string | null | undefined): string {
  const str = String(rawNotes || '');
  const idx = str.indexOf(FEE_MARKER);
  return (idx >= 0 ? str.slice(0, idx) : str).trim();
}

export function decodeOrderNotesWithFees(
  rawNotes: string | null | undefined,
  channelHint?: string | null
): {
  cleanNote: string;
  breakdown: OrderFeeBreakdown | null;
} {
  const str = String(rawNotes || '');
  const idx = str.indexOf(FEE_MARKER);
  if (idx < 0) return { cleanNote: str.trim(), breakdown: null };
  const cleanNote = str.slice(0, idx).trim();
  const jsonPart = str.slice(idx + FEE_MARKER.length).trim();
  try {
    const c = JSON.parse(jsonPart) as Record<string, unknown>;
    const inferredChannel =
      channelHint ||
      (typeof c.ch === 'string' ? c.ch : '') ||
      (cleanNote.toLowerCase().includes('shopee')
        ? 'shopee'
        : cleanNote.toLowerCase().includes('tiktok')
          ? 'tiktok'
          : '');
    const sr = Number(c.sr || 0);
    const pc = Number(c.pc || 0);
    const dc = Number(c.dc || 0);
    const pf = Number(c.pf || 0);
    const sf = Number(c.sf || 0);
    const fx = Number(c.fx || 0);
    const af = Number(c.af || 0);
    const ad = Number(c.ad || 0);
    let txVal = Number(c.tx || 0);
    let ot = Number(c.ot || 0);
    // Kompatibilitas mundur: pada catatan settlement lama sebelum kolom `tx`, PPh 22 (0.5%) sempat masuk `ot`
    if (c.tx === undefined && ot > 0 && sr > 0 && Math.abs(ot - Math.round(sr * 0.005)) <= 10) {
      txVal = ot;
      ot = 0;
    }
    const tf = Number(c.tf || pc + dc + pf + sf + fx + txVal + af + ad + ot);
    const ns = Number(c.ns ?? Math.max(0, sr - tf));
    const items = buildLineItems({
      channel: inferredChannel,
      seller_revenue: sr,
      platform_commission: pc,
      dynamic_commission: dc,
      program_cashback_fee: pf,
      shipping_program_fee: sf,
      fixed_process_fee: fx,
      pph22_tax: txVal,
      affiliate_commission: af,
      gmv_max_ads_fee: ad,
      other_fee: ot,
    });
    return {
      cleanNote,
      breakdown: {
        source: c.s === 'a' ? 'actual_settlement' : 'estimated',
        catalog_price: Number(c.cp || sr),
        seller_discount: Number(c.sd || 0),
        platform_discount: Number(c.pd || 0),
        buyer_paid: Number(c.bp || sr),
        seller_revenue: sr,
        platform_commission: pc,
        dynamic_commission: dc,
        program_cashback_fee: pf,
        shipping_program_fee: sf,
        fixed_process_fee: fx,
        pph22_tax: txVal,
        affiliate_commission: af,
        gmv_max_ads_fee: ad,
        other_fee: ot,
        total_fees: tf,
        total_fees_pct: roundPct(tf, sr),
        net_settlement: ns,
        items,
      },
    };
  } catch {
    return { cleanNote, breakdown: null };
  }
}
