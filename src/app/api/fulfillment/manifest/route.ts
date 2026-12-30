import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getTodayDateWIB } from '@/lib/format';
import { getOrComputeCached } from '@/lib/server-ttl-cache';

export const maxDuration = 60;

interface ManifestShipment {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  courier: string;
  store_name?: string | null;
  customer_name?: string | null;
  item_summary?: string | null;
  shipped_at: string;
  scanned_by?: string | null;
  delivery_status: string;
}

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('fulfillment');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  const dateStr = req.nextUrl.searchParams.get('date') || getTodayDateWIB();
  const courierFilter = req.nextUrl.searchParams.get('courier') || 'all';

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      date: dateStr,
      total_packages: 0,
      couriers: [],
    });
  }

  const manifestData = await getOrComputeCached(
    `fulfillment:manifest:${dateStr}:${courierFilter}`,
    20_000,
    async () => {
      const startIso = `${dateStr}T00:00:00+07:00`;
      const endIso = `${dateStr}T23:59:59+07:00`;

      const { data: rows, error } = await fetchAllRows<ManifestShipment>((from, to) => {
        let q = supabase
          .from('shipments')
          .select(
            'id, tracking_no, order_no, channel, courier, store_name, item_summary, shipped_at, scanned_by, delivery_status'
          )
          .in('delivery_status', ['shipped', 'delivered'])
          .gte('shipped_at', startIso)
          .lte('shipped_at', endIso)
          .order('shipped_at', { ascending: true })
          .range(from, to);

        if (courierFilter !== 'all') {
          q = q.eq('courier', courierFilter);
        }
        return q;
      });

      if (error) {
        return { error: error.message, rows: [] as ManifestShipment[], couriers: [] };
      }

      // Hydrate customer_name dari tabel orders secara aman (kolom customer_name ada di orders, bukan shipments)
      const orderNos = Array.from(
        new Set(rows.map((r) => String(r.order_no || '').trim()).filter(Boolean))
      );
      const custByOrderNo = new Map<string, string>();
      const ordChunks: string[][] = [];
      for (let i = 0; i < orderNos.length; i += 200) {
        ordChunks.push(orderNos.slice(i, i + 200));
      }
      const ordResults = await Promise.all(
        ordChunks.map((chunk) =>
          supabase.from('orders').select('order_no, customer_name').in('order_no', chunk)
        )
      );
      for (const res of ordResults) {
        for (const o of (res.data ?? []) as Array<{ order_no?: string; customer_name?: string | null }>) {
          if (o.order_no && o.customer_name) custByOrderNo.set(o.order_no, o.customer_name);
        }
      }
      for (const r of rows) {
        if (r.order_no) {
          r.customer_name = custByOrderNo.get(r.order_no) || null;
        }
      }

      const byCourier = new Map<
        string,
        {
          courier: string;
          total_packages: number;
          stores: Record<string, number>;
          channels: Record<string, number>;
          shipments: ManifestShipment[];
        }
      >();

      for (const r of rows) {
        const key = r.courier || 'Lainnya';
        const existing = byCourier.get(key) || {
          courier: key,
          total_packages: 0,
          stores: {},
          channels: {},
          shipments: [],
        };
        existing.total_packages += 1;
        const st = r.store_name || 'SAPAPA';
        existing.stores[st] = (existing.stores[st] || 0) + 1;
        existing.channels[r.channel] = (existing.channels[r.channel] || 0) + 1;
        existing.shipments.push(r);
        byCourier.set(key, existing);
      }

      const couriers = Array.from(byCourier.values()).sort(
        (a, b) => b.total_packages - a.total_packages
      );
      return { error: null, rows, couriers };
    }
  );

  if (manifestData.error) {
    return NextResponse.json({ ok: false, error: manifestData.error }, { status: 500 });
  }
  const { rows, couriers } = manifestData;

  return NextResponse.json({
    ok: true,
    date: dateStr,
    total_packages: rows.length,
    couriers,
  });
}
