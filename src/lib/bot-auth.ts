import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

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

  if (!providedKey || !safeStringEqual(providedKey, expectedSecret)) {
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
