import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';

export async function POST(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  let body: {
    platform?: string;
    spend_amount?: number;
    ad_date?: string;
    campaign_name?: string;
    notes?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const spendAmount = Number(body.spend_amount);
  const platform = (body.platform || 'shopee_ads').toLowerCase();
  const adDate = body.ad_date || getTodayDateWIB();

  if (Number.isNaN(spendAmount) || spendAmount <= 0) {
    return NextResponse.json(
      { ok: false, error: 'spend_amount (> 0) wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Supabase belum dikonfigurasi (.env). Tidak dapat menyimpan biaya ads.',
      },
      { status: 503 }
    );
  }

  const { error } = await supabase.from('ad_spends').insert({
    ad_date: adDate,
    platform,
    campaign_name: body.campaign_name || `Bot Input (${platform})`,
    spend_amount: spendAmount,
    notes: body.notes || 'Dicatat via Grok Bot WA',
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: `Biaya iklan ${platform} sebesar ${formatRupiah(spendAmount)} (${adDate}) berhasil dicatat.`,
  });
}
