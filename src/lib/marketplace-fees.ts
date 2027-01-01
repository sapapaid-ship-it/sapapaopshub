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
  return_shipping_fee?: number;
  fixed_process_fee: number;
  pph22_tax: number;
  affiliate_commission: number;
  gmv_max_ads_fee: number;
  other_fee: number;
  total_fees: number;
  total_fees_pct: number;
  net_settlement: number;
  is_sample_order?: boolean;
  is_negative_settlement?: boolean;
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
  return_shipping_fee?: number;
  fixed_process_fee: number;
  pph22_tax: number;
  affiliate_commission: number;
  gmv_max_ads_fee: number;
  other_fee: number;
}): FeeLineItem[] {
  const ch = String(b.channel || '').trim().toLowerCase();
  const isShopee = ch === 'shopee' || ch === 'sh';
  const isTiktok = ch === 'tiktok' || ch === 'tt';
  const retShip = Math.round(Math.abs(b.return_shipping_fee || 0));
  const regularShip = Math.max(0, Math.round(Math.abs(b.shipping_program_fee)) - retShip);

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
      key: 'return_shipping_fee',
      label: 'Ongkir Pengembalian / Retur (Ditanggung Toko)',
      amount: retShip,
      category: 'shipping',
    },
    {
      key: 'shipping_program_fee',
      label: isShopee ? 'Biaya Ongkir / Proteksi Pengiriman' : 'Ongkir & Logistik',
      amount: regularShip,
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
 * menjadi rincian biaya 100% valid — termasuk pesanan minus (ongkir retur, gagal kirim, sample kreator, penyesuaian logistik).
 */
export function parseTikTokFinanceTransaction(
  tx: Record<string, unknown>,
  prevBreakdown?: OrderFeeBreakdown | null
): OrderFeeBreakdown | null {
  return aggregateTikTokOrderTransactions([tx], prevBreakdown);
}

/**
 * Agregasi 1 atau beberapa transaksi settlement TikTok Shop untuk `order_id` yang sama
 * (mis. order utama + potongan logistik -Rp 990 susulan, atau order awal + clawback retur & ongkir pengembalian)
 * menggunakan penjumlahan bertanda (signed) agar nilai bersih lifecycle 100% akurat tanpa double-count.
 */
export function aggregateTikTokOrderTransactions(
  txList: Array<Record<string, unknown>>,
  prevBreakdown?: OrderFeeBreakdown | null
): OrderFeeBreakdown | null {
  if (!txList || txList.length === 0) return null;

  let revenueSigned = 0;
  let settlementSigned = 0;
  let feeTaxSigned = 0;
  let shippingSigned = 0;
  let catalogPriceRaw = 0;
  let sellerDiscountRaw = 0;

  // Akumulasi bertanda untuk tiap sub-komponen biaya (di TikTok biaya bernilai negatif; refund biaya bernilai positif)
  const feeSums: Record<string, number> = {};
  const taxSums: Record<string, number> = {};
  let returnShippingSigned = 0;

  for (const tx of txList) {
    revenueSigned += Number(tx.revenue_amount || 0);
    settlementSigned += Number(tx.settlement_amount || 0);
    feeTaxSigned += Number(tx.fee_tax_amount || 0);
    shippingSigned += Number(tx.shipping_cost_amount || 0);

    const revBreakdown = (tx.revenue_breakdown ?? {}) as Record<string, unknown>;
    const subBefore = Number(revBreakdown.subtotal_before_discount_amount || 0);
    if (subBefore > 0) catalogPriceRaw += subBefore;
    const sDisc = Number(revBreakdown.seller_discount_amount || 0);
    if (sDisc !== 0) sellerDiscountRaw += Math.abs(sDisc);

    const feeTaxBrk = (tx.fee_tax_breakdown as Record<string, unknown> | undefined) ?? {};
    const feeObj = (feeTaxBrk.fee ?? {}) as Record<string, unknown>;
    const taxObj = (feeTaxBrk.tax ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(feeObj)) {
      const n = Number(v || 0);
      if (Number.isFinite(n) && n !== 0) feeSums[k] = (feeSums[k] || 0) + n;
    }
    for (const [k, v] of Object.entries(taxObj)) {
      const n = Number(v || 0);
      if (Number.isFinite(n) && n !== 0) taxSums[k] = (taxSums[k] || 0) + n;
    }

    const shipBrk = (tx.shipping_cost_breakdown as Record<string, unknown> | undefined) ?? {};
    returnShippingSigned += Number(shipBrk.return_shipping_fee_amount || 0);
  }

  const revenue = Math.max(0, Math.round(revenueSigned));
  const netSettlement = Math.round(settlementSigned);
  // Biaya bersih = nilai negatif yang keluar dari seller (bila positif berarti reimburse/kredit)
  const netFeeCost = (keys: string[]) =>
    Math.round(
      Math.max(
        0,
        -keys.reduce((s, k) => s + (feeSums[k] || 0), 0)
      )
    );
  const netTaxCost = (keys: string[]) =>
    Math.round(
      Math.max(
        0,
        -keys.reduce((s, k) => s + (taxSums[k] || 0), 0)
      )
    );

  const platformCommission = netFeeCost(['platform_commission_amount', 'referral_fee_amount']);
  const dynamicCommission = netFeeCost([
    'dynamic_commission_amount',
    'mall_service_fee_amount',
    'platform_special_service_fee_amount',
    'seller_growth_fee_amount',
  ]);
  const programCashbackFee = netFeeCost([
    'bonus_cashback_service_fee_amount',
    'cofunded_promotion_service_fee_amount',
    'flash_sales_service_fee_amount',
    'live_specials_fee_amount',
    'sfp_service_fee_amount',
    'sfp_plus_service_fee_amount',
    'gmv_max_coupon_fee',
    'campaign_resource_fee',
    'brand_campaign_fee',
  ]);
  const fixedProcessFee = netFeeCost([
    'vn_fix_infrastructure_fee',
    'fee_per_item_sold_amount',
    'small_order_fee_amount',
    'dt_handling_fee_amount',
  ]);
  const gmvMaxAdsFee = netFeeCost([
    'gmv_max_ad_fee_amount',
    'ai_business_autopilot_marketing_cost',
    'cps_shop_ads_commission_tax_amount',
  ]);
  const affiliateCommission = netFeeCost([
    'affiliate_commission_amount',
    'affiliate_ads_commission_amount',
    'affiliate_partner_commission_amount',
    'external_affiliate_marketing_fee_amount',
    'auto_post_shoppable_video_commission_fee',
    'cofunded_creator_bonus_amount',
  ]);
  const pph22Tax = netTaxCost(['article_22_income_tax_withheld']);
  const returnShippingFee = Math.round(Math.max(0, -returnShippingSigned));
  const shippingProgramFee = Math.round(Math.max(returnShippingFee, -shippingSigned));
  const totalFeeTaxCost = Math.round(Math.max(0, -feeTaxSigned));

  if (revenue <= 0 && netSettlement === 0 && totalFeeTaxCost === 0 && shippingProgramFee === 0) {
    return null;
  }

  const accountedFeeTax =
    platformCommission +
    dynamicCommission +
    programCashbackFee +
    fixedProcessFee +
    pph22Tax +
    gmvMaxAdsFee +
    affiliateCommission;
  const otherFee = Math.max(0, totalFeeTaxCost - accountedFeeTax);

  const rawTotalFees = totalFeeTaxCost + shippingProgramFee;
  const totalFees =
    netSettlement < 0 ? Math.max(rawTotalFees, Math.abs(netSettlement)) : rawTotalFees;
  const resolvedNetSettlement =
    settlementSigned !== 0 ? netSettlement : Math.round(revenue - totalFees);

  const catalogPrice =
    Math.round(catalogPriceRaw) || (revenue > 0 ? prevBreakdown?.catalog_price || revenue : 0);
  const sellerDiscount =
    Math.round(sellerDiscountRaw) ||
    (revenue > 0 ? prevBreakdown?.seller_discount || Math.max(0, catalogPrice - revenue) : 0);
  const platformDiscount = revenue > 0 ? prevBreakdown?.platform_discount || 0 : 0;
  const buyerPaid =
    revenue > 0 ? prevBreakdown?.buyer_paid || Math.max(0, revenue - platformDiscount) : 0;

  const items = buildLineItems({
    channel: 'tiktok',
    seller_revenue: revenue,
    platform_commission: platformCommission,
    dynamic_commission: dynamicCommission,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    return_shipping_fee: returnShippingFee,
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
    return_shipping_fee: returnShippingFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: gmvMaxAdsFee,
    other_fee: otherFee,
    total_fees: totalFees,
    total_fees_pct: roundPct(totalFees, revenue),
    net_settlement: resolvedNetSettlement,
    is_sample_order: prevBreakdown?.is_sample_order || false,
    is_negative_settlement: resolvedNetSettlement < 0,
    items,
  };
}

/**
 * Konversi rincian aktual Shopee Escrow Detail (`/api/v2/payment/get_escrow_detail` -> `order_income`)
 * menjadi `OrderFeeBreakdown` 100% akurat hingga ke rupiah — termasuk pesanan minus & beban ongkir retur (`reverse_shipping_fee`, `final_shipping_fee < 0`, proteksi kirim).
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
    income.order_selling_price || income.order_discounted_price
  );
  const shopeeSubsidy = pos(income.shopee_discount);
  // Di Shopee v2, `order_selling_price` sudah dipotong subsidi harga produk dari Shopee (`shopee_discount`),
  // padahal subsidi tsb DIBAYARKAN Shopee ke seller (setara `cost_of_goods_sold` = dasar hitung komisi & layanan)!
  const grossMerchValue =
    orderSellingPrice > 0
      ? orderSellingPrice + shopeeSubsidy
      : pos(income.cost_of_goods_sold);
  const sellerReturnRefund = Math.round(
    Math.abs(Math.min(0, num(income.seller_return_refund)))
  );
  const catalogPrice =
    pos(income.order_original_price || income.original_price) ||
    (grossMerchValue > 0 ? prevBreakdown?.catalog_price || grossMerchValue : 0);
  const voucherSeller = pos(income.voucher_from_seller);
  const sellerCoinCashback = pos(income.seller_coin_cash_back);
  const sellerDiscountRaw = pos(income.order_seller_discount || income.seller_discount);
  const sellerDiscount =
    grossMerchValue > 0
      ? Math.max(sellerDiscountRaw, Math.max(0, catalogPrice - grossMerchValue)) +
        voucherSeller +
        sellerCoinCashback
      : 0;
  const platformDiscount =
    pos(income.voucher_from_shopee) + shopeeSubsidy + pos(income.coins);
  const buyerPaid =
    pos(income.buyer_total_amount) ||
    Math.max(0, grossMerchValue - voucherSeller - platformDiscount);

  // Pendapatan kotor seller per pesanan = nilai barang (termasuk subsidi produk Shopee) - retur parsial - voucher & koin seller
  const sellerRevenue = Math.max(
    0,
    grossMerchValue - sellerReturnRefund - voucherSeller - sellerCoinCashback
  );

  // Penting: baca `escrow_amount` BERTANDA (bisa NEGATIF saat retur/ongkir pengembalian ditanggung seller!)
  const rawEscrow = Math.round(
    num(
      income.escrow_amount_after_adjustment !== undefined &&
        income.escrow_amount_after_adjustment !== null
        ? income.escrow_amount_after_adjustment
        : income.escrow_amount
    )
  );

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

  // Ongkir pengembalian / retur ditanggung seller (reverse_shipping_fee, final_return_to_seller_shipping_fee, return_handling_fee)
  const returnShippingFee =
    pos(income.reverse_shipping_fee) +
    pos(income.final_return_to_seller_shipping_fee) +
    pos(income.return_handling_fee) +
    pos(income.overseas_return_service_fee);
  // Di Shopee v2, `final_shipping_fee` bernilai NEGATIF sebesar porsi ongkir non-subsidi (mis. -13000) yang pada order normal
  // SUDAH dibayar pembeli (`buyer_paid_shipping_fee` = +13000 -> neto 0 untuk seller!).
  // Beban ongkir kirim awal hanya ditanggung seller bila (buyer_paid_shipping_fee + final_shipping_fee) < 0 (mis. retur/selisih berat)!
  const netForwardShipping = num(income.buyer_paid_shipping_fee) + num(income.final_shipping_fee);
  const forwardShippingLoss = Math.round(Math.abs(Math.min(0, netForwardShipping)));
  const shippingProtectionFees =
    pos(income.delivery_seller_protection_fee_premium_amount) +
    pos(income.shipping_seller_protection_fee_amount) +
    pos(income.lff_seller_protection_fee_amount);

  const shippingProgramFee = shippingProtectionFees + forwardShippingLoss + returnShippingFee;

  if (
    sellerRevenue <= 0 &&
    grossMerchValue <= 0 &&
    rawEscrow >= 0 &&
    returnShippingFee <= 0 &&
    shippingProgramFee <= 0
  ) {
    return null;
  }

  const gmvMaxAdsFee = pos(income.ads_escrow_top_up_fee_or_technical_support_fee);
  const explicitOther =
    pos(income.seller_transaction_fee) + pos(income.fbs_fee) + pos(income.sspl_fee);

  const accountedFees =
    platformCommission +
    programCashbackFee +
    fixedProcessFee +
    pph22Tax +
    affiliateCommission +
    shippingProgramFee +
    gmvMaxAdsFee +
    explicitOther;

  // Jika escrow NEGATIF (pesanan minus), simpan angka negatif persis dari Shopee!
  const impliedTotalFees =
    rawEscrow < 0
      ? Math.max(accountedFees, sellerRevenue + Math.abs(rawEscrow))
      : rawEscrow > 0
        ? Math.max(0, sellerRevenue - rawEscrow)
        : accountedFees;
  const residualOther = Math.max(0, impliedTotalFees - accountedFees);
  const otherFee = explicitOther + residualOther;
  const totalFees = accountedFees + residualOther;
  const netSettlement =
    rawEscrow !== 0 ? rawEscrow : Math.round(sellerRevenue - totalFees);

  const items = buildLineItems({
    channel: 'shopee',
    seller_revenue: sellerRevenue,
    platform_commission: platformCommission,
    dynamic_commission: 0,
    program_cashback_fee: programCashbackFee,
    shipping_program_fee: shippingProgramFee,
    return_shipping_fee: returnShippingFee,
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
    return_shipping_fee: returnShippingFee,
    fixed_process_fee: fixedProcessFee,
    pph22_tax: pph22Tax,
    affiliate_commission: affiliateCommission,
    gmv_max_ads_fee: gmvMaxAdsFee,
    other_fee: otherFee,
    total_fees: totalFees,
    total_fees_pct: roundPct(totalFees, sellerRevenue),
    net_settlement: netSettlement,
    is_negative_settlement: netSettlement < 0,
    items,
  };
}

/**
 * Hitung estimasi rincian biaya Seller Center untuk pesanan yang belum cair (Perlu Dikirim / Dikirim)
 * memakai profil persentase aktual SAPAPA (TikTok Indonesia / Shopee Indonesia / Lazada).
 * Kalibrasi aktual Dec 2026–Jan 2027 (n=1.430 TikTok & n=1.435 Shopee):
 * - TikTok: 6.5% Komisi Platform + 13.7% Program/Dinamis/Ongkir/PPh (8.0% Dinamis, 4.0% Growth Xtra, 0.5% PPh22, 1.2% Logistik) + Rp 1.250 + ~3.5% est. Afiliasi
 * - Shopee: 8.25% Admin + 12.5% Program/PPh (12.0% Service Fee, 0.5% PPh22) + Rp 1.250 (fallback bila Escrow API belum tersedia)
 */
export const DEFAULT_TIKTOK_AFFILIATE_EST_PCT = 3.5;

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
    // Mengikuti pengaturan toko di `marketplace_fee_settings` (kalibrasi aktual SAPAPA pasca kenaikan tarif 20 Des 2026:
    // 6.5% Komisi Platform + 13.7% Dinamis/GrowthXtra/PPh22/Logistik + Rp 1.250 + ~3.5% estimasi Komisi Afiliasi)
    const adminPct = Number(params.feeSetting?.admin_fee_pct ?? 6.5);
    const extraPct = Number(params.feeSetting?.extra_program_fee_pct ?? 13.7);
    const estAffPct =
      params.affiliateRatePct !== undefined
        ? Math.max(0, Number(params.affiliateRatePct))
        : DEFAULT_TIKTOK_AFFILIATE_EST_PCT;
    fixedProcessFee = Math.round(Number(params.feeSetting?.fixed_fee_per_order ?? 1250));
    platformCommission = Math.round((revenue * adminPct) / 100);
    affiliateCommission = Math.round((revenue * estAffPct) / 100);
    // Pecah extraPct sesuai rincian aktual TikTok Seller Center SAPAPA:
    // Komisi dinamis (8.0%), Program Growth Xtra (4.0%), PPh Pasal 22 (0.5%), Ongkir/Logistik (~1.2% / Rp 990)
    const totalExtraRp = Math.round((revenue * extraPct) / 100);
    const refBase = Math.max(12.5, extraPct);
    dynamicCommission = Math.round(totalExtraRp * (8.0 / refBase));
    programCashbackFee = Math.round(totalExtraRp * (4.0 / refBase));
    pph22Tax = Math.round(totalExtraRp * (0.5 / refBase));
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
  const compact: Record<string, unknown> = {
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
  if (breakdown.return_shipping_fee && breakdown.return_shipping_fee > 0) {
    compact.rs = breakdown.return_shipping_fee;
  }
  if (breakdown.is_sample_order) {
    compact.sm = 1;
  }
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
    const rs = Number(c.rs || 0);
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
    const ns = Number(c.ns ?? sr - tf);
    const isSample = Boolean(c.sm) || cleanNote.includes('[SAMPLE GRATIS KREATOR]');
    const items = buildLineItems({
      channel: inferredChannel,
      seller_revenue: sr,
      platform_commission: pc,
      dynamic_commission: dc,
      program_cashback_fee: pf,
      shipping_program_fee: sf,
      return_shipping_fee: rs,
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
        return_shipping_fee: rs,
        fixed_process_fee: fx,
        pph22_tax: txVal,
        affiliate_commission: af,
        gmv_max_ads_fee: ad,
        other_fee: ot,
        total_fees: tf,
        total_fees_pct: roundPct(tf, sr),
        net_settlement: ns,
        is_sample_order: isSample,
        is_negative_settlement: ns < 0,
        items,
      },
    };
  } catch {
    return { cleanNote, breakdown: null };
  }
}
