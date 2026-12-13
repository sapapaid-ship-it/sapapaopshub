import { getSupabaseAdmin } from './supabase';
import type { SessionUser } from './types';

export interface ActivityLogInput {
  module:
    | 'produk'
    | 'stok'
    | 'opname'
    | 'restock'
    | 'resi'
    | 'retur'
    | 'konveksi'
    | 'rekonsiliasi'
    | 'upload'
    | 'users'
    | 'roles'
    | 'keuangan'
    | 'integrasi'
    | 'fulfillment'
    | 'crm'
    | 'pos';
  action: string;
  target_id?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

/**
 * Mencatat aktivitas tim secara aman ke tabel `activity_logs`.
 * Tidak pernah melempar error ke alur utama jika tabel belum siap / mode demo.
 */
export async function logActivity(
  actor: Pick<SessionUser, 'username' | 'full_name' | 'role'> | null | undefined,
  input: ActivityLogInput
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  try {
    await supabase.from('activity_logs').insert({
      actor_username: actor?.username || 'system',
      actor_name: actor?.full_name || 'System',
      actor_role: actor?.role || 'owner',
      module: input.module,
      action: input.action,
      target_id: input.target_id ?? null,
      summary: input.summary,
      metadata: input.metadata ?? {},
    });
  } catch {
    // Jangan ganggu transaksi utama bila logging gagal
  }
}
