/**
 * Helper konsisten untuk normalisasi & pencarian dua arah resi SiCepat
 * (scanner / Excel sering menghilangkan angka nol "00" di depan resi 12 digit SiCepat).
 */
export function expandSicepatTrackingVariants(rawCode: string): string[] {
  const clean = String(rawCode || '').trim().toUpperCase();
  if (!clean) return [];
  const set = new Set<string>([clean]);

  if (/^\d{10,12}$/.test(clean)) {
    const stripped = clean.replace(/^0+/, '');
    if (stripped) set.add(stripped);

    if (clean.length === 10 && !clean.startsWith('0')) {
      set.add(`00${clean}`);
    } else if (clean.length === 11 && clean.startsWith('0') && !clean.startsWith('00')) {
      set.add(`0${clean}`);
    } else if (clean.length === 11 && !clean.startsWith('0')) {
      set.add(`0${clean}`);
    } else if (clean.length === 12 && clean.startsWith('00')) {
      set.add(clean.slice(2));
      set.add(clean.slice(1));
    }
  }

  return Array.from(set);
}

/**
 * Kembalikan bentuk kanonik 12 digit dengan "00" untuk resi SiCepat 10-11 digit
 * agar deteksi kurir (`detectCourier`) & BinderByte live tracking tetap akurat.
 */
export function canonicalizeTrackingForCourier(rawCode: string): string {
  const clean = String(rawCode || '').trim().toUpperCase();
  if (/^\d{10}$/.test(clean) && !clean.startsWith('0')) {
    return `00${clean}`;
  }
  if (/^0\d{10}$/.test(clean) && !clean.startsWith('00')) {
    return `0${clean}`;
  }
  return clean;
}
