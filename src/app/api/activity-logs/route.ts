import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';

export async function GET(req: NextRequest) {
  const auth = await requirePermission('users');
  if (auth.errorResponse) return auth.errorResponse;

  const { searchParams } = new URL(req.url);
  const moduleFilter = (searchParams.get('module') || 'all').trim();
  const actorFilter = (searchParams.get('actor') || 'all').trim();
  const limit = Math.min(300, Math.max(20, Number(searchParams.get('limit') || 150)));

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const now = new Date().toISOString();
    return NextResponse.json({
      ok: true,
      is_demo: true,
      logs: [
        {
          id: 1,
          actor_username: 'owner',
          actor_name: 'Owner SAPAPA',
          actor_role: 'owner',
          module: 'produk',
          action: 'bulk_edit',
          target_id: '24 SKU',
          summary: 'Mode Demo: Edit massal harga Shopee +5% untuk 24 SKU Barton',
          metadata: {},
          created_at: now,
        },
        {
          id: 2,
          actor_username: 'gudang1',
          actor_name: 'Admin Gudang',
          actor_role: 'admin_gudang',
          module: 'opname',
          action: 'apply_opname',
          target_id: 'OPN-20261203-001',
          summary: 'Mode Demo: Menerapkan Stock Opname 15 SKU (selisih -2 pcs)',
          metadata: {},
          created_at: now,
        },
      ],
    });
  }

  let query = supabase
    .from('activity_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (moduleFilter && moduleFilter !== 'all') {
    query = query.eq('module', moduleFilter);
  }
  if (actorFilter && actorFilter !== 'all') {
    query = query.eq('actor_username', actorFilter);
  }

  const { data, error } = await query;
  if (error) {
    if (error.message.includes('activity_logs')) {
      return NextResponse.json({
        ok: true,
        is_demo: false,
        table_missing: true,
        logs: [],
      });
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    is_demo: false,
    logs: data ?? [],
  });
}
