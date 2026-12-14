/**
 * Unified quotation pricing calculation helper.
 *
 * Standardized rules across backend & frontend:
 * - Line Amount = (Qty * MRP Excl. GST) - Item Discount
 * - Subtotal    = Sum of all line items' net post-discount Amount
 * - GST         = Computed on Subtotal
 * - Grand Total = Subtotal + GST
 */
export function calculateQuotationPricing(rawItems = [], fallbackGstPercent = 18) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  const defaultGst = Number.isFinite(Number(fallbackGstPercent))
    ? Math.max(0, Math.min(28, Number(fallbackGstPercent)))
    : 18;

  let rawGrossTotal = 0;
  let rawDiscountTotal = 0;
  let rawNetTotal = 0;
  let rawGstTotal = 0;
  const gstRates = new Set();

  const items = list.map((item) => {
    const qty = Math.max(1, Number(item?.quantity ?? item?.qty) || 1);

    let mrp = Math.max(0, Number(item?.mrp ?? item?.unitPrice ?? item?.rate) || 0);
    const explicitNet = Number(item?.amount ?? item?.netAmount);
    if (mrp === 0 && Number.isFinite(explicitNet) && explicitNet > 0) {
      mrp = explicitNet / qty;
    }

    const lineGross = qty * mrp;

    let discountPercent = Number(item?.discountPercent ?? item?.discountPct ?? item?.discValue);
    let lineDiscount = 0;

    if (item?.discType === 'amount') {
      lineDiscount = Math.max(0, Math.min(lineGross, Number(item?.discValue ?? item?.discountAmount) || 0));
      discountPercent = lineGross > 0 ? Number(((lineDiscount / lineGross) * 100).toFixed(2).replace(/\.?0+$/, '')) : 0;
    } else if (Number.isFinite(discountPercent) && discountPercent > 0) {
      discountPercent = Math.max(0, Math.min(100, discountPercent));
      lineDiscount = lineGross * (discountPercent / 100);
    } else if (Number.isFinite(Number(item?.discountAmount)) && Number(item.discountAmount) > 0) {
      lineDiscount = Math.max(0, Math.min(lineGross, Number(item.discountAmount)));
      discountPercent = lineGross > 0 ? Number(((lineDiscount / lineGross) * 100).toFixed(2).replace(/\.?0+$/, '')) : 0;
    } else {
      discountPercent = 0;
      lineDiscount = 0;
    }

    const lineNet = Math.max(0, lineGross - lineDiscount);

    const rawGstVal = item?.gstPercent ?? item?.gstPct;
    const parsedGst = (rawGstVal !== undefined && rawGstVal !== null && rawGstVal !== '')
      ? Number(rawGstVal)
      : defaultGst;
    const gstPercent = Number.isFinite(parsedGst) ? Math.max(0, Math.min(28, parsedGst)) : defaultGst;
    gstRates.add(gstPercent);

    const lineGst = lineNet * (gstPercent / 100);
    const roundedNet = Math.round(lineNet);
    const roundedGst = Math.round(lineGst);

    rawGrossTotal += lineGross;
    rawDiscountTotal += lineDiscount;
    rawNetTotal += lineNet;
    rawGstTotal += lineGst;

    return {
      description: item?.description || item?.productName || 'Genset Equipment',
      productId: item?.productId || null,
      quantity: qty,
      mrp,
      unitPrice: mrp,
      discountPercent,
      discountPct: discountPercent,
      discountAmount: Math.round(lineDiscount),
      gstPercent,
      gstPct: gstPercent,
      gstAmount: roundedGst,
      amount: roundedNet,
      netAmount: roundedNet,
      total: roundedNet + roundedGst
    };
  });

  const grossSubtotal = Math.round(rawGrossTotal);
  const discountTotal = Math.round(rawDiscountTotal);
  const subtotal = Math.round(rawNetTotal);
  const gstPercent = gstRates.size === 1 ? [...gstRates][0] : defaultGst;
  const gstAmount = gstRates.size === 1
    ? Math.round(subtotal * (gstPercent / 100))
    : Math.round(rawGstTotal);
  const grandTotal = subtotal + gstAmount;
  const discountPercent = grossSubtotal > 0
    ? Number(((discountTotal / grossSubtotal) * 100).toFixed(1).replace(/\.0$/, ''))
    : 0;

  return {
    items,
    grossSubtotal,
    subtotal,
    discountTotal,
    discountPercent,
    taxableTotal: subtotal,
    gstPercent,
    gstAmount,
    grandTotal
  };
}

/**
 * Normalizes a persisted quotation document (new or legacy) so item rows always
 * expose mrp, discountPercent, discountAmount, amount, and summary exposes
 * post-discount subtotal, gstPercent, gstAmount, and grandTotal without NaN/₹0.
 */
export function normalizeQuotationRecord(quoteDoc) {
  if (!quoteDoc || typeof quoteDoc !== 'object') return quoteDoc;
  const rawItems = Array.isArray(quoteDoc.items) ? quoteDoc.items : [];
  if (rawItems.length === 0) {
    const subtotal = Math.max(0, Number(quoteDoc.subtotal) || 0);
    const gstPercent = Number.isFinite(Number(quoteDoc.gstPercent)) ? Number(quoteDoc.gstPercent) : 18;
    const storedTax = (Number(quoteDoc.gstAmount) || 0) || ((Number(quoteDoc.cgst) || 0) + (Number(quoteDoc.sgst) || 0) + (Number(quoteDoc.igst) || 0));
    const grandTotal = Number(quoteDoc.grandTotal) || (subtotal + storedTax);
    return {
      ...quoteDoc,
      grossSubtotal: Number(quoteDoc.grossSubtotal) || (subtotal + (Number(quoteDoc.discountTotal) || 0)),
      subtotal,
      discountTotal: Number(quoteDoc.discountTotal) || 0,
      discountPercent: Number(quoteDoc.discountPercent) || 0,
      gstPercent,
      gstAmount: storedTax,
      grandTotal
    };
  }

  const calc = calculateQuotationPricing(rawItems, quoteDoc.gstPercent ?? 18);
  const items = rawItems.map((orig, idx) => ({
    ...(orig && typeof orig.toObject === 'function' ? orig.toObject() : orig),
    ...calc.items[idx]
  }));

  const hasNewFormatItems = rawItems.some((it) => it && (it.amount != null || it.netAmount != null));
  const storedTax = (Number(quoteDoc.gstAmount) || 0) || ((Number(quoteDoc.cgst) || 0) + (Number(quoteDoc.sgst) || 0) + (Number(quoteDoc.igst) || 0));

  const subtotal = hasNewFormatItems && Number(quoteDoc.subtotal) > 0
    ? Number(quoteDoc.subtotal)
    : calc.subtotal;
  const gstPercent = Number.isFinite(Number(quoteDoc.gstPercent))
    ? Number(quoteDoc.gstPercent)
    : calc.gstPercent;
  const gstAmount = storedTax > 0 ? storedTax : calc.gstAmount;
  const grandTotal = Number(quoteDoc.grandTotal) > 0
    ? Number(quoteDoc.grandTotal)
    : (subtotal + gstAmount);

  const normalizedRevision = Math.max(1, Number(quoteDoc.revision) || 1);
  const normalizedRevisions = Array.isArray(quoteDoc.revisions)
    ? quoteDoc.revisions.map((r, i) => ({
        ...(r && typeof r.toObject === 'function' ? r.toObject() : r),
        revision: (r?.revision != null && Number(r.revision) > 0) ? Number(r.revision) : (i + 1)
      }))
    : [];

  return {
    ...quoteDoc,
    revision: normalizedRevision,
    revisions: normalizedRevisions,
    items,
    grossSubtotal: Number(quoteDoc.grossSubtotal) > 0 ? Number(quoteDoc.grossSubtotal) : calc.grossSubtotal,
    subtotal,
    discountTotal: Number(quoteDoc.discountTotal) || calc.discountTotal,
    discountPercent: Number(quoteDoc.discountPercent) || calc.discountPercent,
    gstPercent,
    gstAmount,
    grandTotal
  };
}
