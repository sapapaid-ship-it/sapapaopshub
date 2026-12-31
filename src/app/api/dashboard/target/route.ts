import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import { getTodayDateWIB } from '@/lib/format';
import { logActivity } from '@/lib/activity-logger';

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const { searchParams } = new URL(req.url);
  const today = getTodayDateWIB();
  const monthRaw = (searchParams.get('month') || today.slice(0, 7)).trim();
  const month = /^\d{4}-\d{2}$/.test(monthRaw) ? monthRaw : today.slice(0, 7);

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      month,
      target_omzet: 150_000_000,
    });
  }

  const keyMonth = `MONTHLY_OMZET_TARGET_${month}`;
  const keyDefault = 'MONTHLY_OMZET_TARGET_DEFAULT';
  const { data, error } = await supabase
    .from('app_settings')
    .select('key, value')
    .in('key', [keyMonth, keyDefault]);

  if (error) {
    return NextResponse.json({
      ok: true,
      month,
      target_omzet: 0,
    });
  }

  const map = new Map<string, string>(
    (data ?? []).map((r: { key: string; value: string }) => [r.key, r.value])
  );
  const targetVal = Number(map.get(keyMonth) ?? map.get(keyDefault) ?? 0);

  return NextResponse.json({
    ok: true,
    month,
    target_omzet: Number.isFinite(targetVal) && targetVal > 0 ? targetVal : 0,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: { month?: string; target_omzet?: number; set_as_default?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const today = getTodayDateWIB();
  const monthRaw = String(body.month || today.slice(0, 7)).trim();
  const month = /^\d{4}-\d{2}$/.test(monthRaw) ? monthRaw : today.slice(0, 7);
  const target = Math.max(0, Math.round(Number(body.target_omzet || 0)));

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      month,
      target_omzet: target,
      message: 'Mode Demo: Target omzet diperbarui.',
    });
  }

  const nowIso = new Date().toISOString();
  const rows = [
    { key: `MONTHLY_OMZET_TARGET_${month}`, value: String(target), updated_at: nowIso },
  ];
  if (body.set_as_default !== false) {
    rows.push({
      key: 'MONTHLY_OMZET_TARGET_DEFAULT',
      value: String(target),
      updated_at: nowIso,
    });
  }

  const { error } = await supabase
    .from('app_settings')
    .upsert(rows, { onConflict: 'key' });

  if (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error.message.includes('app_settings')
          ? 'Tabel app_settings belum ada. Jalankan migration_app_settings.sql di Supabase.'
          : error.message,
      },
      { status: 500 }
    );
  }

  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  await logActivity(auth.user, {
    module: 'keuangan',
    action: 'set_monthly_target',
    target_id: month,
    summary: `Set target omzet bulan ${month} menjadi Rp ${target.toLocaleString('id-ID')}`,
    metadata: { month, target_omzet: target },
  });

  return NextResponse.json({
    ok: true,
    month,
    target_omzet: target,
    message: `Target omzet bulan ${month} disimpan: Rp ${target.toLocaleString('id-ID')}.`,
  });
}
