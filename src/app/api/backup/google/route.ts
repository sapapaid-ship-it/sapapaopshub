import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { logActivity } from '@/lib/activity-logger';
import { TENANT_CONFIG } from '@/lib/tenant-config';
import {
  buildFullBackupPayload,
  isValidGoogleAppsScriptUrl,
  isValidGoogleWorkspaceUrl,
  loadGoogleBackupConfig,
  loadGoogleBackupHistory,
  pushBackupToGoogleAppsScript,
  saveGoogleBackupConfig,
} from '@/lib/google-backup';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;
  const isViewer = auth.user.role === 'viewer';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Database belum terhubung.' },
      { status: 503 }
    );
  }

  const downloadMode = (req.nextUrl.searchParams.get('download') || '').trim().toLowerCase();
  if (downloadMode === 'json') {
    if (isViewer) {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: Akun Viewer tidak diizinkan mengunduh dump backup JSON.' },
        { status: 403 }
      );
    }
    const built = await buildFullBackupPayload(supabase, req.nextUrl.origin);
    if (!built.ok) {
      return NextResponse.json({ ok: false, error: built.error }, { status: 500 });
    }
    const ymd = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    const fileName = `${TENANT_CONFIG.filePrefix}-Full-Backup-${ymd}.json`;
    return new NextResponse(JSON.stringify(built.payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const [config, history] = await Promise.all([
    loadGoogleBackupConfig(supabase),
    loadGoogleBackupHistory(supabase),
  ]);

  const safeConfig = isViewer
    ? {
        ...config,
        apps_script_webhook_url: config.apps_script_webhook_url
          ? 'https://script.google.com/macros/s/••••••••/exec'
          : '',
      }
    : config;

  return NextResponse.json(
    {
      ok: true,
      config: safeConfig,
      history,
      origin: req.nextUrl.origin,
      app_name: TENANT_CONFIG.appName,
      tenant_name: TENANT_CONFIG.tenantName,
      file_prefix: TENANT_CONFIG.filePrefix,
      has_bot_api_secret: Boolean((process.env.BOT_API_SECRET || '').trim()),
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Database belum terhubung.' },
      { status: 503 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'save_config' | 'push_now';
    spreadsheet_url?: string;
    drive_folder_url?: string;
    apps_script_webhook_url?: string;
    auto_cron_enabled?: boolean;
    keep_days?: number;
  };

  if (body.action === 'save_config') {
    const spreadsheetUrl = String(body.spreadsheet_url || '').trim();
    const driveFolderUrl = String(body.drive_folder_url || '').trim();
    const webhookUrl = String(body.apps_script_webhook_url || '').trim();

    if (spreadsheetUrl && !isValidGoogleWorkspaceUrl(spreadsheetUrl)) {
      return NextResponse.json(
        { ok: false, error: 'URL Google Sheet harus berasal dari https://docs.google.com/...' },
        { status: 400 }
      );
    }
    if (driveFolderUrl && !isValidGoogleWorkspaceUrl(driveFolderUrl)) {
      return NextResponse.json(
        { ok: false, error: 'URL Folder Google Drive harus berasal dari https://drive.google.com/...' },
        { status: 400 }
      );
    }
    if (webhookUrl && !isValidGoogleAppsScriptUrl(webhookUrl)) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'URL Google Apps Script Web App harus berformat https://script.google.com/macros/s/.../exec',
        },
        { status: 400 }
      );
    }

    const saved = await saveGoogleBackupConfig(supabase, {
      spreadsheet_url: spreadsheetUrl,
      drive_folder_url: driveFolderUrl,
      apps_script_webhook_url: webhookUrl,
      auto_cron_enabled: Boolean(body.auto_cron_enabled),
      keep_days: Math.min(365, Math.max(7, Number(body.keep_days || 30))),
    });

    await logActivity(auth.user, {
      module: 'integrasi',
      action: 'save_google_backup_config',
      summary: `Simpan konfigurasi Backup Google Sheets & Drive (auto-cron 01:00 WIB: ${saved.auto_cron_enabled ? 'AKTIF' : 'NONAKTIF'})`,
    });

    return NextResponse.json({
      ok: true,
      message: 'Konfigurasi Backup Google Sheets & Drive berhasil disimpan.',
      config: saved,
    });
  }

  if (body.action === 'push_now') {
    const result = await pushBackupToGoogleAppsScript(supabase, {
      origin: req.nextUrl.origin,
      triggerSource: 'manual',
      triggeredBy: auth.user.full_name || auth.user.username || 'Owner',
    });

    await logActivity(auth.user, {
      module: 'integrasi',
      action: 'push_google_backup',
      summary: result.ok
        ? `Backup Google Sheets & Drive berhasil: ${result.message}`
        : `Backup Google Sheets & Drive gagal: ${result.message}`,
    });

    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  return NextResponse.json({ ok: false, error: 'Action tidak dikenal.' }, { status: 400 });
}
