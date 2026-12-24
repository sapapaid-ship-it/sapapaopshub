import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib';

export const DEFAULT_UNBOXING_TITLE = 'PERHATIAN — WAJIB VIDEO UNBOXING';
export const DEFAULT_UNBOXING_TEXT =
  'Rekam VIDEO UNBOXING utuh tanpa jeda/edit dari awal buka paket hingga label resi & isi terlihat jelas. Komplain kekurangan/kerusakan tanpa video unboxing tidak dapat diproses. Terima kasih — SAPAPA.ID';

export interface ThermalPackageItemMeta {
  sku: string;
  product_name: string;
  color: string;
  size: string;
  variant_label?: string;
  rack_location: string;
  qty: number;
}

export interface ThermalPicklistRow {
  sku: string;
  product_name: string;
  color: string;
  size: string;
  variant_label?: string;
  rack_location: string;
  total_qty: number;
  package_count: number;
}

/**
 * Format nama barang pada resi thermal mengikuti nama produk & variasi asli TikTok/Shopee
 * tanpa diubah ke SKU Master OpsHub. Variasi (warna/ukuran) selalu dijamin tampil utuh.
 */
export function formatMarketplaceLabelItem(
  it: ThermalPackageItemMeta,
  maxNameChars = 58
): string {
  const rawName = safePdfAscii(it.product_name || it.sku || 'Produk');
  const rawVar = safePdfAscii(
    it.variant_label ||
      [it.color, it.size].filter((x) => x && x !== '-').join(', ')
  );
  const shortName =
    rawName.length > maxNameChars
      ? `${rawName.slice(0, Math.max(12, maxNameChars - 3)).trimEnd()}...`
      : rawName;
  return `${it.qty}x ${shortName}${rawVar ? ` (${rawVar})` : ''}`;
}

export function safePdfAscii(s: string): string {
  return String(s || '')
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function wrapPdfLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, size: number) => number },
  fontSize: number,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = safePdfAscii(text).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 4 && font.widthOfTextAtSize(`${last}...`, fontSize) > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    kept[maxLines - 1] = `${last}...`;
    return kept;
  }
  return lines;
}

function wrapExactPdfLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, size: number) => number },
  fontSize: number,
  maxWidth: number
): string[] {
  const words = safePdfAscii(text).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (font.widthOfTextAtSize(w, fontSize) <= maxWidth) {
        current = w;
      } else {
        let chunk = '';
        for (const ch of w) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function fitBoldItemLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, size: number) => number },
  maxWidth: number,
  scaleY: number,
  perItemLines?: string[]
): { fontSize: number; lines: string[] } {
  const clean = safePdfAscii(text);
  if (!clean) return { fontSize: 10 * scaleY, lines: [] };

  const cleanPerItems = (perItemLines ?? []).map((x) => safePdfAscii(x)).filter(Boolean);
  if (cleanPerItems.length === 2) {
    for (const baseSz of [10.8, 10.2, 9.6, 9.0, 8.5]) {
      const sz = Math.max(8.2, baseSz * scaleY);
      if (cleanPerItems.every((ln) => font.widthOfTextAtSize(ln, sz) <= maxWidth)) {
        return { fontSize: sz, lines: cleanPerItems };
      }
    }
  } else if (cleanPerItems.length === 3) {
    for (const baseSz of [8.6, 8.2, 7.8]) {
      const sz = Math.max(7.4, baseSz * scaleY);
      if (cleanPerItems.every((ln) => font.widthOfTextAtSize(ln, sz) <= maxWidth)) {
        return { fontSize: sz, lines: cleanPerItems };
      }
    }
  }

  for (const baseSz of [12.5, 12.0, 11.5, 11.0, 10.5, 10.0]) {
    const sz = Math.max(9.5, baseSz * scaleY);
    if (font.widthOfTextAtSize(clean, sz) <= maxWidth) {
      return { fontSize: sz, lines: [clean] };
    }
  }

  for (const baseSz of [10.8, 10.2, 9.6, 9.2, 8.8]) {
    const sz = Math.max(8.4, baseSz * scaleY);
    const wrapped = wrapExactPdfLines(clean, font, sz, maxWidth);
    if (wrapped.length <= 2) {
      return { fontSize: sz, lines: wrapped };
    }
  }

  const fallbackSz = Math.max(7.6, 8.0 * scaleY);
  const wrapped3 = wrapExactPdfLines(clean, font, fallbackSz, maxWidth);
  if (wrapped3.length <= 3) {
    return { fontSize: fallbackSz, lines: wrapped3 };
  }
  const kept = wrapped3.slice(0, 3);
  let last = kept[2];
  while (last.length > 4 && font.widthOfTextAtSize(`${last}...`, fallbackSz) > maxWidth) {
    last = last.slice(0, -1).trimEnd();
  }
  kept[2] = `${last}...`;
  return { fontSize: fallbackSz, lines: kept };
}

/**
 * Stempel seragam pada halaman pertama label thermal A6 (TikTok & Shopee):
 * - Banner hitam `[CETAK ULANG #N]` bila controlled reprint
 * - Kotak putih berbingkai tegas `ISI (N pcs)` + nama barang BESAR & BOLD (hingga 12.5pt)
 * - Kotak `PERHATIAN - WAJIB VIDEO UNBOXING` di bagian bawah
 */
export function stampThermalLabelPage(params: {
  page: PDFPage;
  fontBold: PDFFont;
  fontReg: PDFFont;
  items: ThermalPackageItemMeta[];
  isReprint: boolean;
  nextPrintNumber: number;
  includeUnboxingNotice: boolean;
  unboxingTitle: string;
  unboxingText: string;
  compactMode?: boolean;
}): void {
  const {
    page: pg,
    fontBold: stampFontBold,
    fontReg: stampFontReg,
    items,
    isReprint,
    nextPrintNumber,
    includeUnboxingNotice,
    unboxingTitle,
    unboxingText,
    compactMode,
  } = params;

  const pw = pg.getWidth();
  const ph = pg.getHeight();
  const scaleX = pw / 298;
  const scaleY = ph / 420;
  const marginX = Math.round(16 * scaleX);
  const boxW = pw - marginX * 2;

  if (isReprint) {
    try {
      const badgeH = Math.round(13 * scaleY);
      const badgeY = ph - badgeH - Math.round(3 * scaleY);
      const badgeText = `*** CETAK ULANG #${nextPrintNumber} - PASTIKAN PAKET BELUM DIPACKING ***`;
      const badgeSize = Math.max(5.5, 6.0 * scaleY);
      pg.drawRectangle({
        x: marginX,
        y: badgeY,
        width: boxW,
        height: badgeH,
        color: rgb(0, 0, 0),
      });
      const bw = stampFontBold.widthOfTextAtSize(badgeText, badgeSize);
      pg.drawText(badgeText, {
        x: Math.max(marginX + 4, marginX + (boxW - bw) / 2),
        y: badgeY + Math.round(3.6 * scaleY),
        size: badgeSize,
        font: stampFontBold,
        color: rgb(1, 1, 1),
      });
    } catch {
      // ignore
    }
  }

  const maxNameChars = compactMode
    ? items.length > 1
      ? 32
      : 48
    : items.length > 1
      ? 38
      : 60;
  const perItemTexts = items.map((it) => formatMarketplaceLabelItem(it, maxNameChars));
  const skuSummaryLine = safePdfAscii(perItemTexts.join(', '));

  if (compactMode) {
    // Mode kompak (misal Shopee Thermal AWB yang sudah memuat daftar produk di bawah, atau TikTok Resi+Packing Slip):
    // Letakkan strip `ISI` tebal di atas kotak unboxing tipis di margin paling bawah agar tidak menutup konten asli.
    try {
      const totalPcsPkg = items.reduce((s, it) => s + it.qty, 0);
      const unboxH = includeUnboxingNotice ? Math.round(24 * scaleY) : 0;
      const unboxY = Math.round(4 * scaleY);
      if (skuSummaryLine) {
        const isiY = includeUnboxingNotice ? unboxY + unboxH + Math.round(2 * scaleY) : Math.round(6 * scaleY);
        const isiH = Math.round(24 * scaleY);
        pg.drawRectangle({
          x: marginX,
          y: isiY,
          width: boxW,
          height: isiH,
          color: rgb(1, 1, 1),
          borderColor: rgb(0, 0, 0),
          borderWidth: 1.4,
        });
        const badgeLabel = `ISI (${totalPcsPkg})`;
        const badgeFontSz = Math.max(6.4, 6.8 * scaleY);
        const badgeW = Math.round(stampFontBold.widthOfTextAtSize(badgeLabel, badgeFontSz) + 8 * scaleX);
        pg.drawRectangle({
          x: marginX,
          y: isiY,
          width: badgeW,
          height: isiH,
          color: rgb(0, 0, 0),
        });
        pg.drawText(badgeLabel, {
          x: marginX + Math.round(4 * scaleX),
          y: isiY + (isiH - badgeFontSz) / 2 + 1,
          size: badgeFontSz,
          font: stampFontBold,
          color: rgb(1, 1, 1),
        });
        const textMaxW = Math.max(40, boxW - badgeW - Math.round(10 * scaleX));
        const fitted = fitBoldItemLines(skuSummaryLine, stampFontBold, textMaxW, scaleY * 0.9, perItemTexts);
        const lineGap = fitted.fontSize * 1.12;
        const totalTextH =
          fitted.lines.length > 0 ? fitted.fontSize + (fitted.lines.length - 1) * lineGap : fitted.fontSize;
        let ty = isiY + (isiH + totalTextH) / 2 - fitted.fontSize * 0.82;
        for (const ln of fitted.lines.slice(0, 2)) {
          pg.drawText(ln, {
            x: marginX + badgeW + Math.round(5 * scaleX),
            y: ty,
            size: fitted.fontSize,
            font: stampFontBold,
            color: rgb(0, 0, 0),
          });
          ty -= lineGap;
        }
      }
      if (includeUnboxingNotice) {
        pg.drawRectangle({
          x: marginX,
          y: unboxY,
          width: boxW,
          height: unboxH,
          color: rgb(1, 1, 1),
          borderColor: rgb(0, 0, 0),
          borderWidth: 1,
        });
        const compactTitleSize = Math.max(5.5, 5.9 * scaleY);
        const compactBodySize = Math.max(4.8, 5.1 * scaleY);
        pg.drawText(safePdfAscii(unboxingTitle).slice(0, 58), {
          x: marginX + 5,
          y: unboxY + unboxH - Math.round(7.5 * scaleY),
          size: compactTitleSize,
          font: stampFontBold,
          color: rgb(0, 0, 0),
        });
        const bodyLines = wrapPdfLines(unboxingText, stampFontReg, compactBodySize, boxW - 10, 2);
        let lineY = unboxY + unboxH - Math.round(14 * scaleY);
        for (const ln of bodyLines) {
          pg.drawText(ln, {
            x: marginX + 5,
            y: lineY,
            size: compactBodySize,
            font: stampFontReg,
            color: rgb(0, 0, 0),
          });
          lineY -= Math.round(6.3 * scaleY);
        }
      }
    } catch {
      // ignore
    }
    return;
  }

  // Mode penuh (ruang bawah kosong A6)
  if (skuSummaryLine) {
    try {
      const totalPcsPkg = items.reduce((s, it) => s + it.qty, 0);
      const isiBoxY = includeUnboxingNotice ? Math.round(81 * scaleY) : Math.round(70 * scaleY);
      const isiBoxH = includeUnboxingNotice ? Math.round(44 * scaleY) : Math.round(55 * scaleY);
      const badgeH = Math.round(12.5 * scaleY);
      const padX = Math.round(6 * scaleX);

      pg.drawRectangle({
        x: marginX,
        y: isiBoxY,
        width: boxW,
        height: isiBoxH,
        color: rgb(1, 1, 1),
        borderColor: rgb(0, 0, 0),
        borderWidth: 1.5,
      });

      const badgeLabel = `ISI (${totalPcsPkg} pcs)`;
      const badgeFontSize = Math.max(6.8, 7.2 * scaleY);
      const badgeW = Math.min(
        boxW,
        Math.round(stampFontBold.widthOfTextAtSize(badgeLabel, badgeFontSize) + 12 * scaleX)
      );
      pg.drawRectangle({
        x: marginX,
        y: isiBoxY + isiBoxH - badgeH,
        width: badgeW,
        height: badgeH,
        color: rgb(0, 0, 0),
      });
      pg.drawText(badgeLabel, {
        x: marginX + Math.round(6 * scaleX),
        y: isiBoxY + isiBoxH - badgeH + Math.round(3.4 * scaleY),
        size: badgeFontSize,
        font: stampFontBold,
        color: rgb(1, 1, 1),
      });

      const uniqueRacks = Array.from(
        new Set(items.map((it) => safePdfAscii(it.rack_location || '').trim()).filter(Boolean))
      );
      if (uniqueRacks.length > 0) {
        const rackTxt = safePdfAscii(`RAK: ${uniqueRacks.slice(0, 2).join(', ')}`);
        const rackSize = Math.max(6.8, 7.2 * scaleY);
        const rackW = stampFontBold.widthOfTextAtSize(rackTxt, rackSize);
        if (badgeW + rackW + 14 * scaleX < boxW) {
          pg.drawText(rackTxt, {
            x: marginX + boxW - rackW - padX,
            y: isiBoxY + isiBoxH - badgeH + Math.round(3.2 * scaleY),
            size: rackSize,
            font: stampFontBold,
            color: rgb(0, 0, 0),
          });
        }
      }

      const fitted = fitBoldItemLines(skuSummaryLine, stampFontBold, boxW - padX * 2, scaleY, perItemTexts);
      const bodyAreaH = isiBoxH - badgeH;
      const lineGap = fitted.fontSize * 1.18;
      const totalTextH =
        fitted.lines.length > 0 ? fitted.fontSize + (fitted.lines.length - 1) * lineGap : fitted.fontSize;
      let textY = isiBoxY + (bodyAreaH + totalTextH) / 2 - fitted.fontSize * 0.82;

      for (const ln of fitted.lines) {
        pg.drawText(ln, {
          x: marginX + padX,
          y: textY,
          size: fitted.fontSize,
          font: stampFontBold,
          color: rgb(0, 0, 0),
        });
        textY -= lineGap;
      }
    } catch {
      // ignore
    }
  }

  if (includeUnboxingNotice) {
    try {
      const boxY = Math.round(8 * scaleY);
      const boxH = Math.round(69 * scaleY);
      const headerH = Math.round(15 * scaleY);
      pg.drawRectangle({
        x: marginX,
        y: boxY,
        width: boxW,
        height: boxH,
        color: rgb(1, 1, 1),
        borderColor: rgb(0, 0, 0),
        borderWidth: 1.3,
      });
      pg.drawRectangle({
        x: marginX,
        y: boxY + boxH - headerH,
        width: boxW,
        height: headerH,
        color: rgb(0, 0, 0),
      });
      const titleSize = Math.max(7.0, 7.4 * scaleY);
      const cleanTitle = safePdfAscii(unboxingTitle);
      const titleW = stampFontBold.widthOfTextAtSize(cleanTitle, titleSize);
      pg.drawText(cleanTitle, {
        x: Math.max(marginX + 6, marginX + (boxW - titleW) / 2),
        y: boxY + boxH - headerH + Math.round(4.4 * scaleY),
        size: titleSize,
        font: stampFontBold,
        color: rgb(1, 1, 1),
      });
      const bodySize = Math.max(6.0, 6.4 * scaleY);
      const bodyLines = wrapPdfLines(unboxingText, stampFontReg, bodySize, boxW - 14, 4);
      let curY = boxY + boxH - headerH - Math.round(10.5 * scaleY);
      for (const ln of bodyLines) {
        pg.drawText(ln, {
          x: marginX + 7,
          y: curY,
          size: bodySize,
          font: stampFontReg,
          color: rgb(0, 0, 0),
        });
        curY -= Math.round(8.4 * scaleY);
      }
      pg.drawLine({
        start: { x: marginX + 7, y: boxY + Math.round(13 * scaleY) },
        end: { x: marginX + boxW - 7, y: boxY + Math.round(13 * scaleY) },
        thickness: 0.6,
        color: rgb(0.25, 0.25, 0.25),
      });
      const footTxt = 'Tunjukkan label resi & segel paket sebelum membuka - SAPAPA.ID';
      const footSize = Math.max(5.4, 5.7 * scaleY);
      const footW = stampFontBold.widthOfTextAtSize(footTxt, footSize);
      pg.drawText(footTxt, {
        x: Math.max(marginX + 6, marginX + (boxW - footW) / 2),
        y: boxY + Math.round(4.2 * scaleY),
        size: footSize,
        font: stampFontBold,
        color: rgb(0, 0, 0),
      });
    } catch {
      // ignore
    }
  }
}

export async function insertPicklistCoverPages(params: {
  mergedPdf: PDFDocument;
  picklistSummary: ThermalPicklistRow[];
  mergedCount: number;
  channelLabel: string;
  allowReprint: boolean;
  sortBySku: boolean;
  docSize?: 'A6' | 'A5';
}): Promise<number> {
  const { mergedPdf, picklistSummary, mergedCount, channelLabel, allowReprint, sortBySku, docSize = 'A6' } = params;
  if (mergedCount <= 0 || picklistSummary.length === 0) return 0;

  let added = 0;
  try {
    const fontBold = await mergedPdf.embedFont(StandardFonts.HelveticaBold);
    const fontReg = await mergedPdf.embedFont(StandardFonts.Helvetica);
    const pageW = docSize === 'A5' ? 419.53 : 283.46;
    const pageH = docSize === 'A5' ? 595.28 : 425.2;
    const rowsPerPage = docSize === 'A5' ? 24 : 15;
    const totalPcs = picklistSummary.reduce((s, r) => s + r.total_qty, 0);
    const wibNow = new Date(Date.now() + 7 * 3600 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 16);

    const coverChunks: Array<ThermalPicklistRow[]> = [];
    for (let i = 0; i < picklistSummary.length; i += rowsPerPage) {
      coverChunks.push(picklistSummary.slice(i, i + rowsPerPage));
    }

    for (let cIdx = 0; cIdx < coverChunks.length; cIdx++) {
      const pg = mergedPdf.insertPage(cIdx, [pageW, pageH]);
      added += 1;

      pg.drawRectangle({
        x: 0,
        y: pageH - 42,
        width: pageW,
        height: 42,
        color: rgb(0.06, 0.09, 0.16),
      });
      pg.drawText(
        safePdfAscii(
          allowReprint
            ? `PICKLIST CETAK ULANG - ${channelLabel}`
            : `PICKLIST AMBIL RAK - ${channelLabel}`
        ),
        {
          x: 12,
          y: pageH - 19,
          size: 10.0,
          font: fontBold,
          color: rgb(1, 1, 1),
        }
      );
      pg.drawText(
        safePdfAscii(
          `${wibNow} WIB | ${mergedCount} Pkt | ${totalPcs} Pcs${sortBySku ? ' | URUT SKU' : ''} (${cIdx + 1}/${coverChunks.length})`
        ),
        {
          x: 12,
          y: pageH - 33,
          size: 7.2,
          font: fontReg,
          color: rgb(0.82, 0.86, 0.94),
        }
      );

      let y = pageH - 56;
      pg.drawText('BARANG / SKU / WARNA', { x: 12, y, size: 7.5, font: fontBold, color: rgb(0.25, 0.3, 0.4) });
      pg.drawText('RAK', { x: pageW - 92, y, size: 7.5, font: fontBold, color: rgb(0.25, 0.3, 0.4) });
      pg.drawText('QTY', { x: pageW - 46, y, size: 7.5, font: fontBold, color: rgb(0.25, 0.3, 0.4) });
      y -= 5;
      pg.drawLine({ start: { x: 10, y }, end: { x: pageW - 10, y }, thickness: 0.8, color: rgb(0.75, 0.78, 0.84) });
      y -= 13;

      for (const row of coverChunks[cIdx]) {
        const titleLine = safePdfAscii(row.product_name || row.sku || '-').slice(0, 32);
        const varTxt = safePdfAscii(
          row.variant_label || [row.color, row.size].filter((x) => x && x !== '-').join(', ')
        );
        const skuHint = safePdfAscii(row.sku || '');
        const subLine = [
          varTxt,
          skuHint && skuHint.toLowerCase() !== titleLine.toLowerCase() ? `SKU: ${skuHint}` : '',
        ]
          .filter(Boolean)
          .join(' | ')
          .slice(0, 38);
        const rackTxt = safePdfAscii(row.rack_location || '-').slice(0, 9);

        pg.drawText(`[ ] ${titleLine}`, { x: 12, y, size: 8, font: fontBold, color: rgb(0.06, 0.09, 0.16) });
        pg.drawText(rackTxt, { x: pageW - 92, y, size: 7.5, font: fontReg, color: rgb(0.2, 0.25, 0.35) });
        pg.drawText(`${row.total_qty} pcs`, { x: pageW - 48, y, size: 8.5, font: fontBold, color: rgb(0.06, 0.09, 0.16) });

        y -= 9;
        pg.drawText(safePdfAscii(`${subLine} (${row.package_count} pkt)`).slice(0, 42), {
          x: 24,
          y,
          size: 6.5,
          font: fontReg,
          color: rgb(0.4, 0.45, 0.55),
        });
        y -= 4;
        pg.drawLine({ start: { x: 10, y }, end: { x: pageW - 10, y }, thickness: 0.35, color: rgb(0.88, 0.9, 0.94) });
        y -= 10;
      }

      pg.drawText(
        safePdfAscii('Urutan label resi di halaman berikutnya 100% mengikuti urutan SKU di atas.'),
        { x: 12, y: 12, size: 6.5, font: fontReg, color: rgb(0.35, 0.4, 0.5) }
      );
    }
  } catch {
    // ignore
  }
  return added;
}

/**
 * Generator PDF Picklist Ambil Rak TERPISAH ukuran A4 Portrait (rapi dicetak di printer A4
 * maupun dibaca langsung di HP/tablet tim picker gudang — tidak membuang stiker thermal A6!).
 */
export async function buildStandalonePicklistPdfBytes(params: {
  picklistSummary: ThermalPicklistRow[];
  mergedCount: number;
  channelLabel: string;
  allowReprint?: boolean;
  sortBySku?: boolean;
  actorName?: string;
  batchLabel?: string;
  createdAtIso?: string;
}): Promise<{ bytes: Uint8Array; pageCount: number; totalPcs: number }> {
  const {
    picklistSummary,
    mergedCount,
    channelLabel,
    allowReprint = false,
    sortBySku = true,
    actorName = 'Tim Gudang',
    batchLabel,
    createdAtIso,
  } = params;

  const doc = await PDFDocument.create();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await doc.embedFont(StandardFonts.Helvetica);

  const pageW = 595.28; // A4 Portrait
  const pageH = 841.89;
  const marginX = 32;
  const contentW = pageW - marginX * 2;
  const rowsPerPage = 24;

  const sorted = [...picklistSummary].sort((a, b) =>
    `${a.rack_location || 'ZZZ'}|${a.product_name || a.sku}|${a.variant_label || a.color}|${a.size}`.localeCompare(
      `${b.rack_location || 'ZZZ'}|${b.product_name || b.sku}|${b.variant_label || b.color}|${b.size}`,
      'id',
      { numeric: true }
    )
  );
  const totalPcs = sorted.reduce((s, r) => s + Math.max(0, Number(r.total_qty || 0)), 0);
  const totalUniqueSku = sorted.length;

  const baseMs = createdAtIso && Number.isFinite(Date.parse(createdAtIso))
    ? Date.parse(createdAtIso)
    : Date.now();
  const wibDateStr = new Date(baseMs + 7 * 3600 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 16);

  const isShopee = channelLabel.toUpperCase().includes('SHOPEE');
  const headerBg = isShopee ? rgb(0.76, 0.27, 0.08) : rgb(0.08, 0.09, 0.12);

  const chunks: ThermalPicklistRow[][] = [];
  if (sorted.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < sorted.length; i += rowsPerPage) {
      chunks.push(sorted.slice(i, i + rowsPerPage));
    }
  }

  for (let pIdx = 0; pIdx < chunks.length; pIdx++) {
    const pg = doc.addPage([pageW, pageH]);

    // Header bar
    const headerH = 74;
    pg.drawRectangle({
      x: 0,
      y: pageH - headerH,
      width: pageW,
      height: headerH,
      color: headerBg,
    });

    const titleText = safePdfAscii(
      allowReprint
        ? `PICKLIST AMBIL RAK [CETAK ULANG] - ${channelLabel.toUpperCase()}`
        : `PICKLIST AMBIL RAK - ${channelLabel.toUpperCase()}`
    );
    pg.drawText(titleText, {
      x: marginX,
      y: pageH - 30,
      size: 16,
      font: fontBold,
      color: rgb(1, 1, 1),
    });

    const metaLine = safePdfAscii(
      `${wibDateStr} WIB  |  Operator: ${actorName}${batchLabel ? `  |  ${batchLabel}` : ''}  |  Hal. ${pIdx + 1}/${chunks.length}`
    );
    pg.drawText(metaLine, {
      x: marginX,
      y: pageH - 50,
      size: 9.2,
      font: fontReg,
      color: rgb(0.92, 0.94, 0.97),
    });

    // Ringkasan KPI bar
    const kpiY = pageH - headerH - 40;
    pg.drawRectangle({
      x: marginX,
      y: kpiY,
      width: contentW,
      height: 28,
      color: rgb(0.96, 0.96, 0.95),
      borderColor: rgb(0.84, 0.82, 0.78),
      borderWidth: 0.8,
    });
    const kpiText = safePdfAscii(
      `MARKETPLACE: ${channelLabel.toUpperCase()}    |    TOTAL PAKET: ${mergedCount} PKT    |    TOTAL AMBIL: ${totalPcs} PCS    |    TOTAL VARIAN: ${totalUniqueSku} SKU${sortBySku ? '    |    URUT RAK/SKU' : ''}`
    );
    pg.drawText(kpiText, {
      x: marginX + 10,
      y: kpiY + 10,
      size: 8.8,
      font: fontBold,
      color: rgb(0.11, 0.11, 0.11),
    });

    // Table Header
    let y = kpiY - 22;
    pg.drawRectangle({
      x: marginX,
      y: y - 5,
      width: contentW,
      height: 20,
      color: rgb(0.14, 0.15, 0.18),
    });

    const colCheckX = marginX + 8;
    const colNoX = marginX + 34;
    const colSkuX = marginX + 60;
    const colRackX = marginX + 365;
    const colPkgX = marginX + 432;
    const colQtyX = marginX + 482;

    pg.drawText('CEK', { x: colCheckX, y: y + 1, size: 8.2, font: fontBold, color: rgb(1, 1, 1) });
    pg.drawText('NO', { x: colNoX, y: y + 1, size: 8.2, font: fontBold, color: rgb(1, 1, 1) });
    pg.drawText('NAMA PRODUK MARKETPLACE / VARIASI & SKU', {
      x: colSkuX,
      y: y + 1,
      size: 8.2,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    pg.drawText('RAK', { x: colRackX, y: y + 1, size: 8.2, font: fontBold, color: rgb(1, 1, 1) });
    pg.drawText('PAKET', { x: colPkgX, y: y + 1, size: 8.2, font: fontBold, color: rgb(1, 1, 1) });
    pg.drawText('QTY PCS', { x: colQtyX, y: y + 1, size: 8.2, font: fontBold, color: rgb(1, 1, 1) });

    y -= 26;
    const rowH = 26;

    const rows = chunks[pIdx];
    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const globalNo = pIdx * rowsPerPage + rIdx + 1;

      if (rIdx % 2 === 1) {
        pg.drawRectangle({
          x: marginX,
          y: y - 6,
          width: contentW,
          height: rowH,
          color: rgb(0.975, 0.975, 0.97),
        });
      }

      // Checkbox
      pg.drawRectangle({
        x: colCheckX + 2,
        y: y + 1,
        width: 11,
        height: 11,
        borderColor: rgb(0.25, 0.27, 0.32),
        borderWidth: 1,
        color: rgb(1, 1, 1),
      });

      pg.drawText(String(globalNo), {
        x: colNoX,
        y: y + 4,
        size: 9,
        font: fontReg,
        color: rgb(0.32, 0.34, 0.38),
      });

      const mainNameText = safePdfAscii(row.product_name || row.sku || '-').slice(0, 48);
      const varPart = safePdfAscii(
        row.variant_label ||
          [row.color, row.size].filter((x) => x && x !== '-').join(', ')
      );
      const skuPart = safePdfAscii(row.sku || '');
      const subParts = [
        varPart ? `Variasi: ${varPart}` : '',
        skuPart && skuPart.toLowerCase() !== mainNameText.toLowerCase() ? `SKU: ${skuPart}` : '',
      ].filter(Boolean);
      const subText = subParts.join('  |  ').slice(0, 62);

      pg.drawText(mainNameText, {
        x: colSkuX,
        y: y + 7,
        size: 9.5,
        font: fontBold,
        color: rgb(0.06, 0.07, 0.1),
      });
      if (subText) {
        pg.drawText(subText, {
          x: colSkuX,
          y: y - 3,
          size: 7.8,
          font: fontReg,
          color: rgb(0.38, 0.4, 0.46),
        });
      }

      pg.drawText(safePdfAscii(row.rack_location || '-').slice(0, 10), {
        x: colRackX,
        y: y + 4,
        size: 9,
        font: fontReg,
        color: rgb(0.2, 0.22, 0.26),
      });

      pg.drawText(`${row.package_count} pkt`, {
        x: colPkgX,
        y: y + 4,
        size: 9,
        font: fontReg,
        color: rgb(0.2, 0.22, 0.26),
      });

      pg.drawText(`${row.total_qty} pcs`, {
        x: colQtyX,
        y: y + 3,
        size: 11,
        font: fontBold,
        color: rgb(0.06, 0.07, 0.1),
      });

      pg.drawLine({
        start: { x: marginX, y: y - 6 },
        end: { x: pageW - marginX, y: y - 6 },
        thickness: 0.45,
        color: rgb(0.86, 0.86, 0.88),
      });

      y -= rowH;
    }

    // Total bar di halaman terakhir
    if (pIdx === chunks.length - 1) {
      const totY = Math.max(48, y - 6);
      pg.drawRectangle({
        x: marginX,
        y: totY,
        width: contentW,
        height: 24,
        color: rgb(0.93, 0.95, 0.98),
        borderColor: rgb(0.65, 0.72, 0.82),
        borderWidth: 0.8,
      });
      pg.drawText(
        safePdfAscii(`TOTAL AMBIL RAK (${channelLabel.toUpperCase()})`),
        {
          x: colSkuX,
          y: totY + 8,
          size: 9.5,
          font: fontBold,
          color: rgb(0.08, 0.12, 0.22),
        }
      );
      pg.drawText(`${mergedCount} pkt`, {
        x: colPkgX,
        y: totY + 8,
        size: 9.5,
        font: fontBold,
        color: rgb(0.08, 0.12, 0.22),
      });
      pg.drawText(`${totalPcs} pcs`, {
        x: colQtyX,
        y: totY + 7,
        size: 11.5,
        font: fontBold,
        color: rgb(0.08, 0.12, 0.22),
      });
    }

    // Footer
    pg.drawText(
      safePdfAscii(
        'SAPAOPSHUB · File Picklist terpisah dari File Resi A6. Urutan resi mengikuti urutan SKU di atas.'
      ),
      {
        x: marginX,
        y: 22,
        size: 7.5,
        font: fontReg,
        color: rgb(0.45, 0.48, 0.54),
      }
    );
  }

  const bytes = await doc.save();
  return { bytes, pageCount: chunks.length, totalPcs };
}
