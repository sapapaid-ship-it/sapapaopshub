import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { DEMO_RETURNS, DEMO_SHIPMENTS } from '@/lib/demo-data';
import { expandSicepatTrackingVariants } from '@/lib/tracking-utils';

export async function GET(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  const q = (req.nextUrl.searchParams.get('q') || '').trim();
  if (!q) {
    return NextResponse.json(
      { ok: false, error: 'Parameter query ?q=nomor_resi_atau_order wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  const safeQ = q.replace(/[%_,()\\]/g, '').trim();
  if (!safeQ) {
    return NextResponse.json(
      { ok: false, error: 'Kata kunci pencarian resi/order tidak valid.' },
      { status: 400 }
    );
  }

  if (!supabase) {
    const keyword = safeQ.toLowerCase();
    const shipments = DEMO_SHIPMENTS.filter(
      (s) =>
        s.tracking_no.toLowerCase().includes(keyword) ||
        (s.order_no ?? '').toLowerCase().includes(keyword)
    );
    const returns = DEMO_RETURNS.filter(
      (r) =>
        (r.return_tracking_no ?? '').toLowerCase().includes(keyword) ||
        (r.original_tracking_no ?? '').toLowerCase().includes(keyword) ||
        r.order_no.toLowerCase().includes(keyword) ||
        r.return_no.toLowerCase().includes(keyword)
    );

    const lines: string[] = [];
    for (const s of shipments) {
      lines.push(
        `📦 *Resi Terkirim:* \`${s.tracking_no}\` (${s.courier})\n  Order: ${s.order_no || '-'} | Channel: ${s.channel.toUpperCase()} | Status: *${s.delivery_status}*`
      );
    }
    for (const r of returns) {
      lines.push(
        `↩️ *Resi Retur:* \`${r.return_tracking_no || '-'}\` (${r.courier || '-'})\n  Order: ${r.order_no} | Kedatangan: *${r.arrival_status}* | Validasi: *${r.status}*`
      );
    }

    return NextResponse.json({
      ok: true,
      is_demo: true,
      query: q,
      shipments,
      returns,
      whatsapp_text:
        lines.length > 0
          ? lines.join('\n\n')
          : `Data resi atau order "${q}" tidak ditemukan.`,
    });
  }

  const variants = Array.from(
    new Set([safeQ, ...expandSicepatTrackingVariants(safeQ).map((v) => v.replace(/[%_,()\\]/g, '').trim()).filter(Boolean)])
  );
  const shipOrFilter = variants
    .flatMap((v) => [`tracking_no.ilike.%${v}%`, `order_no.ilike.%${v}%`])
    .join(',');
  const retOrFilter = variants
    .flatMap((v) => [
      `return_tracking_no.ilike.%${v}%`,
      `original_tracking_no.ilike.%${v}%`,
      `order_no.ilike.%${v}%`,
      `return_no.ilike.%${v}%`,
    ])
    .join(',');

  const [shipRes, retRes] = await Promise.all([
    supabase
      .from('shipments')
      .select('*')
      .or(shipOrFilter)
      .limit(10),
    supabase
      .from('returns')
      .select('*')
      .or(retOrFilter)
      .limit(10),
  ]);

  if (shipRes.error) {
    return NextResponse.json({ ok: false, error: shipRes.error.message }, { status: 500 });
  }
  if (retRes.error) {
    return NextResponse.json({ ok: false, error: retRes.error.message }, { status: 500 });
  }

  const shipments = shipRes.data ?? [];
  const returns = retRes.data ?? [];

  const lines: string[] = [];
  for (const s of shipments) {
    lines.push(
      `📦 *Resi Terkirim:* \`${s.tracking_no}\` (${s.courier})\n  Order: ${s.order_no || '-'} | Channel: ${String(s.channel).toUpperCase()} | Status: *${s.delivery_status}*`
    );
  }
  for (const r of returns) {
    lines.push(
      `↩️ *Resi Retur:* \`${r.return_tracking_no || '-'}\` (${r.courier || '-'})\n  Order: ${r.order_no} | Kedatangan: *${r.arrival_status}* | Validasi: *${r.status}*`
    );
  }

  return NextResponse.json({
    ok: true,
    is_demo: false,
    query: q,
    shipments,
    returns,
    whatsapp_text:
      lines.length > 0
        ? lines.join('\n\n')
        : `Data resi atau order "${q}" tidak ditemukan.`,
  });
}
