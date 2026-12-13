import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { isMissingTableError } from '@/lib/marketplace-connectors';

const FALLBACK_QUICK_REPLIES = [
  {
    id: 'starter-1',
    title: 'Konfirmasi Stok Ready',
    category: 'Tanya Stok',
    shortcut: '/ready',
    channel_scope: 'all',
    body: 'Halo Kak {nama_pembeli}! Stok produk dan warna yang Kakak tanyakan saat ini READY siap kirim hari ini ya Kak. Silakan langsung checkout sebelum kehabisan. Terima kasih!',
    usage_count: 0,
  },
  {
    id: 'starter-2',
    title: 'Info Pengiriman & Nomor Resi',
    category: 'Pengiriman',
    shortcut: '/resi',
    channel_scope: 'all',
    body: 'Halo Kak {nama_pembeli}, pesanan Kakak sudah kami kemas dan serahkan ke ekspedisi {kurir} dengan nomor resi {no_resi}. Status pelacakan akan otomatis update maksimal 1x24 jam ya Kak.',
    usage_count: 0,
  },
  {
    id: 'starter-3',
    title: 'Panduan Ukuran & Tinggi Badan',
    category: 'Panduan Ukuran',
    shortcut: '/size',
    channel_scope: 'all',
    body: 'Halo Kak {nama_pembeli}, supaya pas di badan boleh infokan Tinggi Badan (TB) dan Berat Badan (BB) Kakak? Nanti kami bantu rekomendasikan size yang paling nyaman ya Kak!',
    usage_count: 0,
  },
  {
    id: 'starter-4',
    title: 'Handling Komplain / Video Unboxing',
    category: 'Komplain & Retur',
    shortcut: '/unboxing',
    channel_scope: 'all',
    body: 'Mohon maaf atas ketidaknyamanannya ya Kak {nama_pembeli}. Boleh dibantu kirimkan video unboxing resi {no_resi} tanpa jeda agar tim gudang kami bisa langsung verifikasi dengan rekaman video packing kami dan segera proses solusinya?',
    usage_count: 0,
  },
];

export async function GET() {
  const { errorResponse } = await requirePermission('crm');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      quick_replies: FALLBACK_QUICK_REPLIES,
      tickets: [],
      migration_required: false,
    });
  }

  let migrationRequired = false;
  let quickReplies: unknown[] = FALLBACK_QUICK_REPLIES;
  let tickets: unknown[] = [];

  const { data: qrData, error: qrErr } = await supabase
    .from('cs_quick_replies')
    .select('*')
    .order('category', { ascending: true })
    .order('title', { ascending: true });

  if (qrErr) {
    if (isMissingTableError(qrErr)) migrationRequired = true;
  } else if (qrData && qrData.length > 0) {
    quickReplies = qrData;
  }

  const { data: tkData, error: tkErr } = await supabase
    .from('cs_tickets')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);

  if (tkErr) {
    if (isMissingTableError(tkErr)) migrationRequired = true;
  } else {
    tickets = tkData ?? [];
  }

  return NextResponse.json({
    ok: true,
    quick_replies: quickReplies,
    tickets,
    migration_required: migrationRequired,
  });
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('crm');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const kind = String(body.kind || 'ticket');

  if (kind === 'quick_reply') {
    const title = String(body.title || '').trim();
    const replyBody = String(body.body || '').trim();
    if (!title || !replyBody) {
      return NextResponse.json({ ok: false, error: 'Judul dan isi template wajib diisi.' }, { status: 400 });
    }

    const { data, error } = await supabase
      .from('cs_quick_replies')
      .insert({
        title,
        category: String(body.category || 'Umum').trim(),
        shortcut: String(body.shortcut || '').trim() || null,
        channel_scope: String(body.channel_scope || 'all').trim(),
        body: replyBody,
        created_by: user.full_name || user.username,
      })
      .select('*')
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json(
          {
            ok: false,
            migration_required: true,
            error: 'Jalankan migration_omnichannel_v4.sql terlebih dahulu di Supabase.',
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, quick_reply: data });
  }

  // Create CS Complaint / Courier Claim Ticket
  const customerName = String(body.customer_name || '').trim();
  const summary = String(body.summary || '').trim();
  if (!customerName || !summary) {
    return NextResponse.json(
      { ok: false, error: 'Nama pembeli dan ringkasan masalah wajib diisi.' },
      { status: 400 }
    );
  }

  const nowTag = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const rand = Math.floor(1000 + Math.random() * 9000);
  const ticketNo = `CS-${nowTag}-${rand}`;

  const { data, error } = await supabase
    .from('cs_tickets')
    .insert({
      ticket_no: ticketNo,
      channel: String(body.channel || 'shopee').trim(),
      store_name: String(body.store_name || '').trim() || null,
      customer_name: customerName,
      order_no: String(body.order_no || '').trim() || null,
      tracking_no: String(body.tracking_no || '').trim().toUpperCase() || null,
      issue_type: String(body.issue_type || 'komplain_produk').trim(),
      priority: ['low', 'normal', 'high', 'urgent'].includes(String(body.priority))
        ? String(body.priority)
        : 'normal',
      status: 'open',
      claim_amount: Math.max(0, Number(body.claim_amount || 0)),
      video_proof_ref: String(body.video_proof_ref || '').trim() || null,
      summary,
      assigned_to: user.full_name || user.username,
      created_by: user.full_name || user.username,
    })
    .select('*')
    .single();

  if (error) {
    if (isMissingTableError(error)) {
      return NextResponse.json(
        {
          ok: false,
          migration_required: true,
          error: 'Jalankan migration_omnichannel_v4.sql terlebih dahulu di Supabase.',
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'crm',
    action: 'create_ticket',
    target_id: ticketNo,
    summary: `Membuat tiket CS ${ticketNo} (${customerName} - ${summary.slice(0, 60)})`,
  });

  return NextResponse.json({ ok: true, ticket: data });
}

export async function PATCH(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('crm');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(body.id || '').trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'ID wajib diisi.' }, { status: 400 });
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (
    ['open', 'in_progress', 'waiting_courier', 'resolved', 'closed'].includes(String(body.status))
  ) {
    patch.status = String(body.status);
  }
  if (body.resolution_note !== undefined) {
    patch.resolution_note = String(body.resolution_note || '').trim() || null;
  }
  if (body.video_proof_ref !== undefined) {
    patch.video_proof_ref = String(body.video_proof_ref || '').trim() || null;
  }

  const { data, error } = await supabase
    .from('cs_tickets')
    .update(patch)
    .eq('id', id)
    .select('*')
    .single();

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'crm',
    action: 'update_ticket',
    target_id: data.ticket_no,
    summary: `Update status tiket ${data.ticket_no} -> ${data.status}`,
  });

  return NextResponse.json({ ok: true, ticket: data });
}

export async function DELETE(req: NextRequest) {
  const { errorResponse } = await requirePermission('crm');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const id = req.nextUrl.searchParams.get('id')?.trim();
  const kind = req.nextUrl.searchParams.get('kind') || 'ticket';
  if (!id) {
    return NextResponse.json({ ok: false, error: 'ID wajib diisi.' }, { status: 400 });
  }

  const table = kind === 'quick_reply' ? 'cs_quick_replies' : 'cs_tickets';
  const { error } = await supabase.from(table).delete().eq('id', id);
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
