import type { SupabaseClient } from '@supabase/supabase-js';
import { getOrComputeCached } from './server-ttl-cache';

export const MP_DIRECT_OVERRIDES_KEY = 'MP_DIRECT_OVERRIDES_V1';

export type DirectMpChannelKey = 'tiktok' | 'shopee';

export function makeDirectMpOverrideKey(
  channel: DirectMpChannelKey,
  itemId: string | number | null | undefined,
  modelId?: string | number | null
): string {
  const iid = String(itemId ?? '').trim();
  const mid = String(modelId ?? '0').trim() || '0';
  return `${channel}:${iid}:${mid}`;
}

/**
 * Ambil peta HPP langsung dari katalog per-marketplace (`MP_DIRECT_OVERRIDES_V1`)
 * agar edit HPP oleh Owner di Master Produk langsung terbaca saat order baru masuk.
 */
export async function loadDirectMpHppMap(
  supabase: SupabaseClient
): Promise<Map<string, number>> {
  const obj = await getOrComputeCached<Record<string, number>>(
    'mp-direct:hpp-map',
    30_000,
    async () => {
      const { data } = await supabase
        .from('app_settings')
        .select('value')
        .eq('key', MP_DIRECT_OVERRIDES_KEY)
        .maybeSingle();
      const out: Record<string, number> = {};
      if (!data?.value) return out;
      try {
        const parsed =
          typeof data.value === 'string'
            ? (JSON.parse(data.value) as { by_id?: Record<string, { hpp?: number }> })
            : (data.value as { by_id?: Record<string, { hpp?: number }> });
        for (const [k, v] of Object.entries(parsed.by_id || {})) {
          const h = Math.max(0, Math.round(Number(v?.hpp || 0)));
          if (h > 0) out[k] = h;
        }
      } catch {
        // ignore
      }
      return out;
    }
  );
  return new Map(Object.entries(obj));
}
