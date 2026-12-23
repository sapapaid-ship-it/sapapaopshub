import type { SupabaseClient } from '@supabase/supabase-js';

export const PRINT_PDF_BUCKET = 'print-batches';

let bucketEnsured = false;

export async function ensurePrintPdfBucket(supabase: SupabaseClient): Promise<boolean> {
  if (bucketEnsured) return true;
  try {
    const { data, error } = await supabase.storage.getBucket(PRINT_PDF_BUCKET);
    if (!error && data) {
      bucketEnsured = true;
      return true;
    }
    const { error: createErr } = await supabase.storage.createBucket(PRINT_PDF_BUCKET, {
      public: false,
      fileSizeLimit: 25 * 1024 * 1024, // 25 MB
      allowedMimeTypes: ['application/pdf'],
    });
    if (!createErr || String(createErr.message || '').toLowerCase().includes('already exists')) {
      bucketEnsured = true;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function uploadPrintBatchPdf(
  supabase: SupabaseClient,
  params: {
    entryId: string;
    channel: 'tiktok' | 'shopee' | 'lazada' | 'mixed';
    kind: 'resi' | 'picklist';
    bytes: Uint8Array;
  }
): Promise<string | null> {
  try {
    const okBucket = await ensurePrintPdfBucket(supabase);
    if (!okBucket) return null;
    const safeId = params.entryId.replace(/[^a-zA-Z0-9_-]/g, '');
    const storagePath = `batches/${safeId}-${params.channel}-${params.kind}.pdf`;
    const { error } = await supabase.storage
      .from(PRINT_PDF_BUCKET)
      .upload(storagePath, params.bytes, {
        contentType: 'application/pdf',
        upsert: true,
        cacheControl: '3600',
      });
    if (error) return null;
    return storagePath;
  } catch {
    return null;
  }
}

export async function downloadPrintBatchPdf(
  supabase: SupabaseClient,
  storagePath: string
): Promise<Uint8Array | null> {
  try {
    const cleanPath = String(storagePath || '').trim();
    if (!cleanPath || cleanPath.includes('..')) return null;
    const { data, error } = await supabase.storage.from(PRINT_PDF_BUCKET).download(cleanPath);
    if (error || !data) return null;
    const ab = await data.arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    return null;
  }
}
