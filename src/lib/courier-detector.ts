export const COURIER_LIST = [
  'SPX Express',
  'J&T Express',
  'GTL (GoTo Logistics)',
  'JNE',
  'SiCepat',
  'Pos Indonesia',
  'Ninja Xpress',
  'Lazada Logistics (LEX)',
  'AnterAja',
  'ID Express',
  'Lainnya',
] as const;

export type DetectedCourier = (typeof COURIER_LIST)[number];

export function detectCourier(trackingNo: string): DetectedCourier {
  const code = trackingNo.trim().toUpperCase();
  if (!code) return 'Lainnya';

  // SPX Express (forward SPXID... & Shopee SPX return ID26...A)
  if (
    code.startsWith('SPXID') ||
    code.startsWith('SPX') ||
    /^ID\d{10,}[A-Z]$/.test(code)
  ) {
    return 'SPX Express';
  }

  // Shopee Pos Reguler Cashless (SHPE...)
  if (code.startsWith('SHPE')) {
    return 'Pos Indonesia';
  }

  // GTL (GoTo Logistics / Tokopedia-TikTok forward GTL... & TikTok return TG... / TKP...)
  if (code.startsWith('GTL') || /^(?:TG|TKP)\d{8,}$/.test(code)) {
    return 'GTL (GoTo Logistics)';
  }

  // J&T Express (JP, JX, JD, JT, JY, JO, JS, JB)
  if (
    code.startsWith('JP') ||
    code.startsWith('JX') ||
    code.startsWith('JD') ||
    code.startsWith('JT') ||
    code.startsWith('JY') ||
    code.startsWith('JO') ||
    code.startsWith('JS') ||
    code.startsWith('JB')
  ) {
    return 'J&T Express';
  }

  // Ninja Xpress
  if (code.startsWith('NLID') || code.startsWith('NV')) {
    return 'Ninja Xpress';
  }

  // Lazada Logistics (LEX)
  if (code.startsWith('LXAD') || code.startsWith('LZD') || code.startsWith('LEX')) {
    return 'Lazada Logistics (LEX)';
  }

  // AnterAja
  if (code.startsWith('1000')) {
    return 'AnterAja';
  }

  // ID Express
  if (code.startsWith('ID')) {
    return 'ID Express';
  }

  // SiCepat: 00* (11-13 digit angka)
  if (/^00\d{9,11}$/.test(code)) {
    return 'SiCepat';
  }

  // JNE: CM*, TL*, JN*, TJ*, atau pola angka JNE (13-16 digit diawali 01/02/03/88)
  if (
    code.startsWith('CM') ||
    code.startsWith('TL') ||
    code.startsWith('JN') ||
    code.startsWith('TJ') ||
    /^(01|02|03|88)\d{11,14}$/.test(code)
  ) {
    return 'JNE';
  }

  return 'Lainnya';
}

export function getCourierTrackingUrl(courier: string, trackingNo: string): string {
  const awb = encodeURIComponent(trackingNo.trim());
  const c = courier.toLowerCase();

  if (c.includes('spx')) return `https://spx.co.id/detail/${awb}`;
  if (c.includes('j&t') || c.includes('jnt')) {
    return `https://www.jet.co.id/track?awb=${awb}`;
  }
  if (c.includes('jne')) return `https://www.jne.co.id/tracking-package?awb=${awb}`;
  if (c.includes('sicepat')) return `https://www.sicepat.com/checkAwb/${awb}`;
  if (c.includes('ninja')) return `https://www.ninjaxpress.co/id-id/tracking?id=${awb}`;
  if (c.includes('lazada') || c.includes('lex')) {
    return `https://tracker.lel.asia/tracker?trackingNumber=${awb}`;
  }
  if (c.includes('anteraja')) return `https://anteraja.id/tracking?awb=${awb}`;
  if (c.includes('id express')) return `https://idexpress.com/tracking?awb=${awb}`;
  return `https://cekresi.com/?noresi=${awb}`;
}

export function mapBinderbyteCourier(courier: string): string | null {
  const c = courier.toLowerCase();
  if (c.includes('spx')) return 'spx';
  if (c.includes('j&t') || c.includes('jnt')) return 'jnt';
  if (c.includes('jne')) return 'jne';
  if (c.includes('sicepat')) return 'sicepat';
  if (c.includes('ninja')) return 'ninja';
  if (c.includes('anteraja')) return 'anteraja';
  if (c.includes('id express')) return 'ide';
  if (c.includes('lazada') || c.includes('lex')) return 'lex';
  return null;
}
