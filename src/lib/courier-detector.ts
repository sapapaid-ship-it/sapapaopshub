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
  'Cargo',
  'Wahana',
  'Lion Parcel',
  'TIKI',
  'SAP Express',
  'Instant',
  'Lainnya',
] as const;

export type DetectedCourier = (typeof COURIER_LIST)[number];

export function detectCourier(trackingNo: string): DetectedCourier {
  const code = trackingNo.trim().toUpperCase();
  if (!code) return 'Lainnya';

  // Instant & Same Day (cek LEBIH DULU sebelum ID Express agar kode Instant seperti ID-GRAB/GK-/IN-/TSPX-/34... tidak pernah salah masuk!)
  // - Shopee / SPX Instant & Sameday: 18-20 digit diawali 33..39 (mis. 338..., 339..., 340..., 341...854)
  // - TikTok Gojek / GoSend Instant: GK-11-905254997, GS-..., GO-...
  // - TikTok Grab / GrabExpress Instant: IN-2-0IUOIN3PMV..., GRAB-...
  // - TikTok Paxel Same Day: TSPX-00366680602, EM-...
  // - Lalamove / Borzo / Instant berawalan ID-GRAB / ID-GOJEK / IDGX / IDGS
  if (
    /^3[3-9]\d{15,18}$/.test(code) ||
    /^GK-\d+-\d+/.test(code) ||
    /^IN-\d+-[A-Z0-9]{6,}/.test(code) ||
    /^TSPX-\d{6,}/.test(code) ||
    /^(?:GS|GO|GRAB|PAXEL|LALA|BORZO)-?[A-Z0-9]{5,}/.test(code) ||
    /^EM-[A-Z0-9-]{6,}/.test(code) ||
    /^ID-?(?:GRAB|GOJEK|GOSEND|INSTANT|GX|GS)/.test(code)
  ) {
    return 'Instant';
  }

  // SPX Express (SPXID... & SPX...)
  if (code.startsWith('SPXID') || code.startsWith('SPX')) {
    return 'SPX Express';
  }

  // Shopee Pos Reguler Cashless (SHPE...) & Pos Aja (5707... 12 digit)
  if (code.startsWith('SHPE') || /^57\d{10}$/.test(code)) {
    return 'Pos Indonesia';
  }

  // GTL (GoTo Logistics / Tokopedia-TikTok forward GTL... & TikTok return TG... / TKP...)
  if (code.startsWith('GTL') || /^TG\d{8,}$/.test(code) || /^TKP[0-9A-Z-]{6,}$/.test(code)) {
    return 'GTL (GoTo Logistics)';
  }

  // J&T Cargo (200... 12 digit atau awalan JTC)
  if (/^200\d{9,11}$/.test(code) || code.startsWith('JTC')) {
    return 'Cargo';
  }

  // J&T Express (JP, JX, JD, JT, JY, JO, JS, JB, JZ)
  if (
    code.startsWith('JP') ||
    code.startsWith('JX') ||
    code.startsWith('JD') ||
    code.startsWith('JT') ||
    code.startsWith('JY') ||
    code.startsWith('JO') ||
    code.startsWith('JS') ||
    code.startsWith('JB') ||
    code.startsWith('JZ')
  ) {
    return 'J&T Express';
  }

  // Ninja Xpress (NLID, NV, NJ / NJVTT TikTok Shop)
  if (code.startsWith('NLID') || code.startsWith('NV') || code.startsWith('NJ')) {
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

  // Lion Parcel (11LP... / 99LP... / LP...)
  if (/^(?:11LP|99LP|LP\d)[A-Z0-9]{6,}$/.test(code)) {
    return 'Lion Parcel';
  }

  // SAP Express
  if (/^SAP[A-Z0-9]{6,}$/.test(code)) {
    return 'SAP Express';
  }

  // ID Express (termasuk ID26... / IDE... baik berakhiran huruf maupun angka)
  if (/^ID[A-Z0-9]{8,}$/.test(code)) {
    return 'ID Express';
  }

  // SiCepat: 00* (11-13 digit) atau 10 digit Excel/Sheets tanpa leading 00 (69xxxxxxxx / 29xxxxxxxx)
  if (/^00\d{9,11}$/.test(code) || /^(?:29|69)\d{8}$/.test(code)) {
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

/**
 * Normalisasi nama ekspedisi mentah dari API marketplace (mis. "SPX Hemat", "SPX Standard",
 * "JNE Reguler", "Pos Reguler", "SPX Instant", "Gojek", "Grab", "Paxel") ke nama kurir kanonik `COURIER_LIST`.
 */
export function normalizeCourierName(rawCarrier: string | null | undefined): DetectedCourier {
  const c = String(rawCarrier || '').trim().toLowerCase();
  if (!c) return 'Lainnya';
  if (
    c.includes('cargo') ||
    c.includes('kargo') ||
    c.includes('jtr') ||
    c.includes('trucking') ||
    c.includes('gokil') ||
    c.includes('sentral') ||
    c.includes('indah')
  ) {
    return 'Cargo';
  }
  if (
    c.includes('instant') ||
    c.includes('instan') ||
    c.includes('sameday') ||
    c.includes('same day') ||
    c.includes('same-day') ||
    c.includes('gosend') ||
    c.includes('go-send') ||
    c.includes('gojek') ||
    c.includes('grab') ||
    c.includes('paxel') ||
    c.includes('lalamove') ||
    c.includes('borzo') ||
    c.includes('bluebird')
  ) {
    return 'Instant';
  }
  if (c.includes('spx') || c.includes('shopee')) return 'SPX Express';
  if (c.includes('j&t') || c.includes('jnt') || c.includes('jet')) return 'J&T Express';
  if (c.includes('gtl') || c.includes('goto')) return 'GTL (GoTo Logistics)';
  if (c.includes('jne')) return 'JNE';
  if (c.includes('sicepat')) return 'SiCepat';
  if (c.includes('pos')) return 'Pos Indonesia';
  if (c.includes('ninja')) return 'Ninja Xpress';
  if (c.includes('lazada') || c.includes('lex')) return 'Lazada Logistics (LEX)';
  if (c.includes('anter') || c.includes('antar')) return 'AnterAja';
  if (c.includes('id express') || c === 'ide') return 'ID Express';
  if (c.includes('wahana')) return 'Wahana';
  if (c.includes('lion')) return 'Lion Parcel';
  if (c.includes('tiki')) return 'TIKI';
  if (c.includes('sap express') || c === 'sap') return 'SAP Express';
  return 'Lainnya';
}

export const TOTAL_PAKET_COURIER_COLUMNS = [
  { key: 'spx', label: 'Shopee Express' },
  { key: 'jnt', label: 'JNT' },
  { key: 'ninja', label: 'Ninja' },
  { key: 'jne', label: 'JNE' },
  { key: 'pos', label: 'Pos Aja' },
  { key: 'lazada', label: 'Lazada' },
  { key: 'cargo', label: 'Cargo' },
  { key: 'wahana', label: 'Wahana' },
  { key: 'gtl', label: 'GTL' },
  { key: 'sicepat_anteraja', label: 'AntarAja / SiCepat' },
  { key: 'instant', label: 'Instant' },
  { key: 'lainnya', label: 'Lainnya / ID Express' },
] as const;

export type TotalPaketCourierKey = (typeof TOTAL_PAKET_COURIER_COLUMNS)[number]['key'];

export function mapCourierToTotalPaketBucket(courier: string): TotalPaketCourierKey {
  const c = String(courier || '').trim().toLowerCase();
  // Cek Cargo & Instant lebih dulu agar "J&T Cargo", "JNE Trucking (JTR)", dan "SPX Instant" masuk bucket yang tepat!
  if (c.includes('cargo') || c.includes('kargo') || c.includes('jtr') || c.includes('trucking')) {
    return 'cargo';
  }
  if (
    c.includes('instant') ||
    c.includes('instan') ||
    c.includes('gosend') ||
    c.includes('go-send') ||
    c.includes('gojek') ||
    c.includes('grab') ||
    c.includes('paxel') ||
    c.includes('lalamove') ||
    c.includes('borzo') ||
    c.includes('sameday') ||
    c.includes('same day') ||
    c.includes('same-day')
  ) {
    return 'instant';
  }
  if (c.includes('spx') || c.includes('shopee')) return 'spx';
  if (c.includes('j&t') || c.includes('jnt') || c.includes('jet')) return 'jnt';
  if (c.includes('ninja')) return 'ninja';
  if (c.includes('jne')) return 'jne';
  if (c.includes('pos')) return 'pos';
  if (c.includes('lazada') || c.includes('lex')) return 'lazada';
  if (c.includes('wahana')) return 'wahana';
  if (c.includes('gtl') || c.includes('goto')) return 'gtl';
  if (c.includes('sicepat') || c.includes('anter') || c.includes('antar')) {
    return 'sicepat_anteraja';
  }
  return 'lainnya';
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
