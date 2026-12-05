import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  evaluateQtyExpression,
  loadCatalogMatcher,
  parseFreeTextStockLines,
  SkuMatchCandidate,
} from '@/lib/sku-matcher';
import { getTodayDateWIB } from '@/lib/format';

export const runtime = 'nodejs';
export const maxDuration = 60;

export interface ExtractedPhotoStockItem {
  raw_text: string;
  product_name: string;
  color: string;
  size: string;
  qty: number;
  variant_id: string | null;
  sku: string;
  matched_product_name: string;
  matched_color: string;
  matched_size: string;
  current_stock: number;
  confidence: 'exact' | 'fuzzy' | 'ambiguous' | 'unmatched';
  candidates: SkuMatchCandidate[];
}

async function resolveGeminiApiKey(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
): Promise<string> {
  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'GEMINI_API_KEY')
    .maybeSingle();
  const dbKey = data?.value ? String(data.value).trim() : '';
  return dbKey || (process.env.GEMINI_API_KEY || '').trim();
}

async function extractItemsWithGeminiVision(params: {
  apiKey: string;
  dataUrl: string;
  uploadType: string;
  notes?: string;
}): Promise<{
  document_date: string;
  summary_note: string;
  items: Array<{
    raw_text: string;
    product_name: string;
    color: string;
    size: string;
    qty: number;
  }>;
}> {
  const match = params.dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    throw new Error('Format gambar base64 tidak valid.');
  }
  const mimeType = match[1];
  const base64Data = match[2];

  const prompt =
    `Kamu adalah AI Agent OCR gudang toko fashion Indonesia (SAPAPA).\n` +
    `Tugasmu membaca foto nota / buku catatan tulisan tangan / surat jalan (${params.uploadType}) dan mengekstrak SEMUA baris barang + jumlah (qty) dengan sangat teliti.\n` +
    (params.notes ? `Catatan tambahan dari staf: ${params.notes}\n` : '') +
    `ATURAN PENTING:\n` +
    `1. Fokus hanya pada halaman/kolom utama yang terlihat utuh (abaikan potongan tepi kolom halaman sebelah yang terpotong).\n` +
    `2. Jika ada penjumlahan angka di akhir baris seperti "1 + 1 + 8 + 34" atau "11 + 47 + 120", JUMLAHKAN semuanya (1+1+8+34 = 44, 11+47+120 = 178) dan tulis teks aslinya di "raw_text".\n` +
    `3. Jika sebuah baris menjorok ke dalam dan hanya menulis warna/ukuran/angka (misal "hitam S/M 1" di bawah baris "Fun cream L/XL 18"), WARISI nama produk dari baris sebelumnya ("Fun").\n` +
    `4. Normalisasi singkatan warna fashion bila jelas (misal "bw" -> "BW", "muda" -> "Abu Muda", "abu" -> "Abu", "marun" -> "Maroon", "krem" -> "Cream").\n` +
    `5. Normalisasi ukuran bila ada: "S/M", "L/XL", "S", "M", "L", "XL", "XXL", "All Size". Jika tidak tertulis ukuran, kosongkan "".\n` +
    `6. PENTING MULTI-TOKO: Tiap toko marketplace SAPAPA (SAPAPA, By.Fanna, your.outwear) sering memakai judul produk marketing yang berbeda-beda (seperti "Sweater Wanita Oversize Korean Style..."), padahal nama model inti / SKU + warna + ukurannya hampir sama (misal "Barton", "33", "Wonderfull 81", "Zipper Crop Sherpa", "1986", "Fun"). Selalu ekstrak NAMA MODEL INTI / SKU-nya (buang kata marketing umum seperti Sweater/Jaket/Hoodie/Wanita/Oversize/Korean Style/Tebal/Fleece) agar cocok dengan katalog utama!\n` +
    `7. Abaikan baris coretan yang dicoret/dibatalkan.\n` +
    `8. Kembalikan HANYA JSON valid dengan format persis:\n` +
    `{\n` +
    `  "document_date": "YYYY-MM-DD atau teks tanggal di atas nota",\n` +
    `  "summary_note": "ringkasan singkat nota",\n` +
    `  "items": [\n` +
    `    { "raw_text": "Barton cream L/XL 1+1+8+34", "product_name": "Barton", "color": "Cream", "size": "L/XL", "qty": 44 }\n` +
    `  ]\n` +
    `}`;

  // Prioritaskan gemini-3.5-flash-lite (~4-6 dtk, akurasi OCR 96%) agar jauh di bawah batas timeout Vercel,
  // fallback ke gemini-3.5-flash (thinkingBudget: 0) dan gemini-3.8-flash.
  const modelConfigs: Array<{
    name: string;
    extraConfig?: Record<string, unknown>;
  }> = [
    { name: 'gemini-3.5-flash-lite' },
    {
      name: 'gemini-3.5-flash',
      extraConfig: { thinkingConfig: { thinkingBudget: 0 } },
    },
    { name: 'gemini-3.8-flash' },
  ];
  let lastError = 'Gagal menghubungi Gemini Vision API.';

  for (const cfg of modelConfigs) {
    const model = cfg.name;
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inline_data: { mime_type: mimeType, data: base64Data } },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            ...(cfg.extraConfig ?? {}),
          },
        }),
      }
    );

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      lastError = `Gemini (${model}) HTTP ${res.status}: ${errBody.slice(0, 220)}`;
      continue;
    }

    const json = await res.json();
    const parts = (json?.candidates?.[0]?.content?.parts ?? []) as Array<{
      text?: string;
      thought?: boolean;
    }>;
    const rawContent: string =
      parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n') ||
      parts.find((p) => typeof p.text === 'string')?.text ||
      '';
    if (!rawContent.trim()) {
      lastError = `Gemini (${model}) mengembalikan respon kosong.`;
      continue;
    }

    const cleanedJson = rawContent
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    try {
      const parsed = JSON.parse(cleanedJson) as {
        document_date?: string;
        summary_note?: string;
        items?: Array<{
          raw_text?: string;
          product_name?: string;
          color?: string;
          size?: string;
          qty?: unknown;
        }>;
      };
      const items = (Array.isArray(parsed.items) ? parsed.items : [])
        .map((it) => ({
          raw_text: String(it.raw_text || `${it.product_name || ''} ${it.color || ''} ${it.size || ''}`).trim(),
          product_name: String(it.product_name || '').trim(),
          color: String(it.color || '').trim(),
          size: String(it.size || '').trim(),
          qty: evaluateQtyExpression(it.qty),
        }))
        .filter((it) => it.qty > 0 && (it.product_name || it.raw_text));

      return {
        document_date: String(parsed.document_date || getTodayDateWIB()),
        summary_note: String(parsed.summary_note || ''),
        items,
      };
    } catch {
      lastError = `Format JSON dari Gemini (${model}) tidak valid.`;
    }
  }

  throw new Error(lastError);
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    document_id?: number;
    file_data_url?: string;
    upload_type?: string;
    notes?: string;
    raw_text?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Supabase belum terhubung.' },
      { status: 500 }
    );
  }

  let dataUrl = String(body.file_data_url || '').trim();
  let uploadType = String(body.upload_type || 'barang_masuk');
  let notes = String(body.notes || '').trim();
  const documentId = body.document_id ? Number(body.document_id) : null;
  const rawText = String(body.raw_text || '').trim();

  if (documentId && !dataUrl && !rawText) {
    const { data: doc, error: docErr } = await supabase
      .from('document_uploads')
      .select('id, upload_type, file_data_url, notes')
      .eq('id', documentId)
      .single();

    if (docErr || !doc) {
      return NextResponse.json(
        { ok: false, error: 'Dokumen foto tidak ditemukan di database.' },
        { status: 404 }
      );
    }
    dataUrl = String(doc.file_data_url || '');
    uploadType = String(doc.upload_type || uploadType);
    notes = notes || String(doc.notes || '');
  }

  if (!rawText && !dataUrl) {
    return NextResponse.json(
      { ok: false, error: 'Kirim document_id, file_data_url, atau raw_text untuk diproses Agent.' },
      { status: 400 }
    );
  }

  let extractedDate = getTodayDateWIB();
  let summaryNote = notes;
  let rawItems: Array<{
    raw_text: string;
    product_name: string;
    color: string;
    size: string;
    qty: number;
    sku_hint?: string;
  }> = [];

  if (rawText) {
    rawItems = parseFreeTextStockLines(rawText);
    if (rawItems.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Tidak ada baris barang yang terbaca dari teks. Format contoh: "Barton cream L/XL 1 + 1 + 8 + 34" (1 baris per item, diakhiri angka jumlah).',
        },
        { status: 400 }
      );
    }
  } else {
    const apiKey = await resolveGeminiApiKey(supabase);
    if (!apiKey) {
      return NextResponse.json(
        {
          ok: false,
          needs_gemini_key: true,
          error:
            'GEMINI_API_KEY belum dipasang. Pasang API Key Gemini gratis (dari Google AI Studio) agar AI Agent bisa membaca foto nota/tulisan tangan secara otomatis — atau gunakan tab "Ketik / Paste Teks Cepat" di bawah tanpa API Key.',
        },
        { status: 400 }
      );
    }

    try {
      const vision = await extractItemsWithGeminiVision({
        apiKey,
        dataUrl,
        uploadType,
        notes,
      });
      extractedDate = vision.document_date || extractedDate;
      summaryNote = vision.summary_note || summaryNote;
      rawItems = vision.items;
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'AI Agent gagal membaca foto. Pastikan foto jelas & GEMINI_API_KEY aktif.',
        },
        { status: 502 }
      );
    }
  }

  // Cocokkan seluruh item yang terbaca terhadap 1.142+ master product_variants SAPAPA
  const { variants, matchItem } = await loadCatalogMatcher(supabase);

  const matchedItems: ExtractedPhotoStockItem[] = rawItems.map((it) => {
    const m = matchItem({
      sku: it.sku_hint,
      product_name: it.product_name,
      color: it.color,
      size: it.size,
      raw_text: it.raw_text,
    });
    return {
      raw_text: it.raw_text,
      product_name: it.product_name,
      color: it.color,
      size: it.size,
      qty: it.qty,
      variant_id: m.matched?.id ?? null,
      sku: m.matched?.sku ?? '',
      matched_product_name: m.matched?.product_name ?? '',
      matched_color: m.matched?.color ?? '',
      matched_size: m.matched?.size ?? '',
      current_stock: m.matched?.stock_qty ?? 0,
      confidence: m.confidence,
      candidates: m.candidates,
    };
  });

  // Simpan hasil ekstraksi sementara ke document_uploads (tetap pending_agent sampai user klik Terapkan ke Stok)
  if (documentId) {
    await supabase
      .from('document_uploads')
      .update({
        ai_extracted_json: {
          document_date: extractedDate,
          summary_note: summaryNote,
          extracted_at: new Date().toISOString(),
          items: matchedItems,
        },
      })
      .eq('id', documentId);
  }

  const catalogOptions = variants.map((v) => ({
    id: v.id,
    sku: v.sku,
    label: `${v.sku} — ${v.product_name} (${v.color}/${v.size}) [Stok: ${v.stock_qty}]`,
    stock_qty: v.stock_qty,
  }));

  const exactCount = matchedItems.filter((i) => i.variant_id !== null).length;
  const totalPcs = matchedItems.reduce((s, i) => s + i.qty, 0);

  return NextResponse.json({
    ok: true,
    document_id: documentId,
    upload_type: uploadType,
    document_date: extractedDate,
    summary_note: summaryNote,
    items: matchedItems,
    catalog_options: catalogOptions,
    message: `AI Agent berhasil membaca ${matchedItems.length} baris (${totalPcs} pcs) — ${exactCount} otomatis cocok SKU katalog. Cek & klik "Terapkan ke Stok Gudang".`,
  });
}
