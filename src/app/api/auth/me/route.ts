import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { getRoleInfo } from '@/lib/permissions';
import { isSupabaseConfigured } from '@/lib/supabase';
import { getSubscriptionStatus } from '@/lib/tenant-config';

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, is_demo: !isSupabaseConfigured(), user: null },
      { status: 401 }
    );
  }

  const roleInfo = await getRoleInfo(user.role);
  const subscription = getSubscriptionStatus();

  return NextResponse.json({
    ok: true,
    is_demo: !isSupabaseConfigured(),
    user: {
      ...user,
      role_label: roleInfo.label,
      permissions: roleInfo.permissions,
      subscription,
    },
  });
}
