import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { requirePermission } from '@/lib/auth';
import { getTodayDateWIB } from '@/lib/format';

export const maxDuration = 60;

export interface EmployeePayrollRow {
  employee_name: string;
  username: string | null;
  role: string;
  hadir_days: number;
  terlambat_days: number;
  izin_days: number;
  sakit_days: number;
  total_attendance_days: number;
  scanned_shipments_count: number;
  scanned_returns_count: number;
}

export interface HostPayoutSummaryRow {
  name: string;
  handle: string | null;
  role: 'host_live' | 'affiliate';
  sessions_count: number;
  total_hours: number;
  total_content: number;
  total_sales: number;
  total_base_fee: number;
  total_commission: number;
  total_payout: number;
  unpaid_amount: number;
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('absensi');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner' || auth.user.role === 'viewer';

  const today = getTodayDateWIB();
  const { searchParams } = new URL(req.url);
  const monthParam = (searchParams.get('month') || today.slice(0, 7)).trim();
  const month = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : today.slice(0, 7);

  const [yStr, mStr] = month.split('-');
  const lastDayNum = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
  const startDate = `${month}-01`;
  const endDate = `${month}-${String(lastDayNum).padStart(2, '0')}`;
  const startIsoWib = `${startDate}T00:00:00+07:00`;
  const endIsoWib = `${endDate}T23:59:59.999+07:00`;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      month,
      is_owner: isOwner,
      employees: [
        {
          employee_name: 'Admin Gudang',
          username: 'gudang',
          role: 'admin_gudang',
          hadir_days: 22,
          terlambat_days: 1,
          izin_days: 0,
          sakit_days: 1,
          total_attendance_days: 23,
          scanned_shipments_count: 840,
          scanned_returns_count: 34,
        },
        {
          employee_name: 'Admin CS',
          username: 'cs',
          role: 'admin_cs',
          hadir_days: 24,
          terlambat_days: 0,
          izin_days: 0,
          sakit_days: 0,
          total_attendance_days: 24,
          scanned_shipments_count: 112,
          scanned_returns_count: 10,
        },
      ],
      hosts: isOwner
        ? [
            {
              name: 'Host Rara',
              handle: '@rara.live',
              role: 'host_live',
              sessions_count: 18,
              total_hours: 54,
              total_content: 12,
              total_sales: 45_000_000,
              total_base_fee: 2_700_000,
              total_commission: 1_350_000,
              total_payout: 4_050_000,
              unpaid_amount: 1_200_000,
            },
          ]
        : [],
    });
  }

  const payload = await getOrComputeCached(`payroll:${isOwner ? 1 : 0}:${month}`, 45_000, async () => {
    const [usersRes, attRes, shipRes, retRes, hostRes] = await Promise.all([
      supabase
        .from('app_users')
        .select('username, full_name, role, is_active')
        .eq('is_active', true),
      fetchAllRows<{ employee_name?: string; role?: string; attendance_date?: string; shift_status?: string }>(
        (from, to) =>
          supabase
            .from('attendances')
            .select('id, employee_name, role, attendance_date, shift_status')
            .gte('attendance_date', startDate)
            .lte('attendance_date', endDate)
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, initialParallel: true }
      ),
      fetchAllRows<{ scanned_by?: string }>(
        (from, to) =>
          supabase
            .from('shipments')
            .select('id, scanned_by')
            .gte('shipped_at', startIsoWib)
            .lte('shipped_at', endIsoWib)
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 25000, initialParallel: true }
      ),
      fetchAllRows<{ received_by?: string }>(
        (from, to) =>
          supabase
            .from('returns')
            .select('id, received_by')
            .eq('arrival_status', 'sudah_datang')
            .gte('arrived_at', startIsoWib)
            .lte('arrived_at', endIsoWib)
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, initialParallel: true }
      ),
      isOwner
        ? supabase
            .from('hosts_affiliates')
            .select(
              'name, handle, role, session_hours, content_uploaded_count, base_fee, sales_generated, commission_amount, status'
            )
            .gte('session_date', startDate)
            .lte('session_date', endDate)
            .limit(1000)
        : Promise.resolve({ data: [], error: null }),
    ]);

  const empMap = new Map<string, EmployeePayrollRow>();
  const ensureEmp = (name: string, role = 'staff', username: string | null = null) => {
    const clean = (name || '').trim();
    if (!clean) return null;
    const key = clean.toLowerCase();
    let row = empMap.get(key);
    if (!row) {
      row = {
        employee_name: clean,
        username,
        role,
        hadir_days: 0,
        terlambat_days: 0,
        izin_days: 0,
        sakit_days: 0,
        total_attendance_days: 0,
        scanned_shipments_count: 0,
        scanned_returns_count: 0,
      };
      empMap.set(key, row);
    } else {
      if (username && !row.username) row.username = username;
      if (role && row.role === 'staff') row.role = role;
    }
    return row;
  };

  for (const u of (usersRes.data ?? []) as Array<{
    username: string;
    full_name: string;
    role: string;
  }>) {
    ensureEmp(u.full_name || u.username, u.role, u.username);
  }

  // Deduplikasi kehadiran per tanggal per karyawan (cegah double check-in menggandakan gaji harian!)
  const seenAttDatesByEmp = new Map<string, Set<string>>();
  for (const a of (attRes.data ?? []) as Array<{
    employee_name: string;
    role: string;
    attendance_date?: string;
    shift_status: string;
  }>) {
    const row = ensureEmp(a.employee_name, a.role);
    if (!row) continue;
    const empKey = row.employee_name.toLowerCase();
    const dtKey = String(a.attendance_date || '');
    if (dtKey) {
      let dtSet = seenAttDatesByEmp.get(empKey);
      if (!dtSet) {
        dtSet = new Set<string>();
        seenAttDatesByEmp.set(empKey, dtSet);
      }
      if (dtSet.has(dtKey)) continue;
      dtSet.add(dtKey);
    }
    if (a.shift_status === 'hadir') {
      row.hadir_days += 1;
      row.total_attendance_days += 1;
    } else if (a.shift_status === 'terlambat') {
      row.terlambat_days += 1;
      row.total_attendance_days += 1;
    } else if (a.shift_status === 'izin') {
      row.izin_days += 1;
    } else if (a.shift_status === 'sakit') {
      row.sakit_days += 1;
    }
  }

    const SYSTEM_SCANNERS = new Set([
      '',
      'api_tiktok',
      'api_shopee',
      'api_lazada',
      'system',
      'sync',
      'tiktok_sync',
      'shopee_sync',
      'import_excel',
      'pdf-upload (menunggu scan)',
      'pesanan-upload (menunggu scan)',
    ]);
    for (const s of (shipRes.data ?? []) as Array<{ scanned_by: string | null }>) {
      const sb = String(s.scanned_by || '').trim();
      const low = sb.toLowerCase();
      if (
        !sb ||
        SYSTEM_SCANNERS.has(low) ||
        low.startsWith('api_') ||
        low.startsWith('auto_') ||
        low.includes('menunggu scan') ||
        low.includes('pdf-upload') ||
        low.includes('pesanan-upload')
      ) {
        continue;
      }
      const row = ensureEmp(sb, 'admin_gudang');
      if (row) row.scanned_shipments_count += 1;
    }

  for (const r of (retRes.data ?? []) as Array<{ received_by: string | null }>) {
    if (!r.received_by) continue;
    const row = ensureEmp(r.received_by, 'admin_gudang');
    if (row) row.scanned_returns_count += 1;
  }

  const employees = Array.from(empMap.values()).sort(
    (a, b) =>
      b.scanned_shipments_count - a.scanned_shipments_count ||
      b.total_attendance_days - a.total_attendance_days ||
      a.employee_name.localeCompare(b.employee_name, 'id')
  );

  // Agregasi Host Live & Affiliate bulanan
  const hostMap = new Map<string, HostPayoutSummaryRow>();
  for (const h of (hostRes.data ?? []) as Array<Record<string, unknown>>) {
    const name = String(h.name || '-').trim();
    const role = (h.role === 'affiliate' ? 'affiliate' : 'host_live') as
      | 'host_live'
      | 'affiliate';
    const key = `${name.toLowerCase()}|${role}`;
    const cur = hostMap.get(key) ?? {
      name,
      handle: h.handle ? String(h.handle) : null,
      role,
      sessions_count: 0,
      total_hours: 0,
      total_content: 0,
      total_sales: 0,
      total_base_fee: 0,
      total_commission: 0,
      total_payout: 0,
      unpaid_amount: 0,
    };
    const baseFee = Number(h.base_fee || 0);
    const comm = Number(h.commission_amount || 0);
    cur.sessions_count += 1;
    cur.total_hours += Number(h.session_hours || 0);
    cur.total_content += Number(h.content_uploaded_count || 0);
    cur.total_sales += Number(h.sales_generated || 0);
    cur.total_base_fee += baseFee;
    cur.total_commission += comm;
    cur.total_payout += baseFee + comm;
    if (h.status !== 'paid') {
      cur.unpaid_amount += baseFee + comm;
    }
    hostMap.set(key, cur);
  }

  const hosts = Array.from(hostMap.values()).sort(
    (a, b) => b.total_payout - a.total_payout
  );

    return {
      ok: true,
      is_demo: false,
      month,
      is_owner: isOwner,
      employees,
      hosts,
    };
  });

  const visibleEmployees = isOwner
    ? payload.employees
    : payload.employees.filter(
        (e: EmployeePayrollRow) =>
          (e.username && e.username === auth.user.username) ||
          e.employee_name.toLowerCase() === String(auth.user.full_name || '').toLowerCase()
      );

  return NextResponse.json({
    ...payload,
    employees: visibleEmployees,
  });
}
