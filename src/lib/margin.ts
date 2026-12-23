import { Channel, MarketplaceFeeSetting } from './types';

export const DEFAULT_OPS_PACKING_PER_PCS = 1750;

export const DEFAULT_MARKETPLACE_FEES: Record<Channel, MarketplaceFeeSetting> = {
  shopee: {
    id: 'fee-shopee',
    channel: 'shopee',
    admin_fee_pct: 6.5,
    extra_program_fee_pct: 4.0,
    fixed_fee_per_order: 1250,
    ops_packing_cost: DEFAULT_OPS_PACKING_PER_PCS,
  },
  tiktok: {
    id: 'fee-tiktok',
    channel: 'tiktok',
    admin_fee_pct: 5.5,
    extra_program_fee_pct: 3.5,
    fixed_fee_per_order: 1000,
    ops_packing_cost: DEFAULT_OPS_PACKING_PER_PCS,
  },
  lazada: {
    id: 'fee-lazada',
    channel: 'lazada',
    admin_fee_pct: 6.0,
    extra_program_fee_pct: 3.0,
    fixed_fee_per_order: 1000,
    ops_packing_cost: DEFAULT_OPS_PACKING_PER_PCS,
  },
  reseller: {
    id: 'fee-reseller',
    channel: 'reseller',
    admin_fee_pct: 0,
    extra_program_fee_pct: 0,
    fixed_fee_per_order: 0,
    ops_packing_cost: DEFAULT_OPS_PACKING_PER_PCS,
  },
};

export interface MarginCalculation {
  sellingPrice: number;
  marketplaceFee: number;
  opsPackingCost: number;
  totalCost: number; // hpp + packingCost + opsPackingCost
  netProfit: number;
  marginPct: number;
  isLowMargin: boolean; // < 15%
}

export function calculateChannelMargin(
  sellingPrice: number,
  hpp: number,
  packingCost: number,
  fee?: Pick<
    MarketplaceFeeSetting,
    'admin_fee_pct' | 'extra_program_fee_pct' | 'fixed_fee_per_order' | 'ops_packing_cost'
  >
): MarginCalculation {
  const price = Math.max(0, Number(sellingPrice || 0));
  const opsPackingCost = Math.max(0, Number(fee?.ops_packing_cost || 0));
  const modal =
    Math.max(0, Number(hpp || 0)) +
    Math.max(0, Number(packingCost || 0)) +
    opsPackingCost;
  const pct =
    Number(fee?.admin_fee_pct || 0) + Number(fee?.extra_program_fee_pct || 0);
  const fixed = Number(fee?.fixed_fee_per_order || 0);

  const marketplaceFee = price > 0 ? Math.round((price * pct) / 100 + fixed) : 0;
  const netProfit = price - marketplaceFee - modal;
  const marginPct = price > 0 ? Number(((netProfit / price) * 100).toFixed(1)) : 0;

  return {
    sellingPrice: price,
    marketplaceFee,
    opsPackingCost,
    totalCost: modal,
    netProfit,
    marginPct,
    isLowMargin: price > 0 && marginPct < 15,
  };
}
