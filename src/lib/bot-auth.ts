import { NextRequest, NextResponse } from 'next/server';

export function verifyBotApiKey(req: NextRequest): NextResponse | null {
  const expectedSecret = process.env.BOT_API_SECRET;
  const providedKey = req.headers.get('x-api-key');

  if (!expectedSecret) {
    return NextResponse.json(
      {
        ok: false,
        error: 'BOT_API_SECRET belum dikonfigurasi di server.',
      },
      { status: 500 }
    );
  }

  if (!providedKey || providedKey !== expectedSecret) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Unauthorized: x-api-key tidak valid atau tidak ditemukan.',
      },
      { status: 401 }
    );
  }

  return null;
}
