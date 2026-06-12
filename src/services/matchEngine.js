/**
 * matchEngine.js
 *
 * Core three-way matching logic.
 *
 * Called after every document upload to recompute the match state for
 * a given poNumber. Persists the result in the MatchResult collection
 * (upsert). Designed to be idempotent — safe to call multiple times
 * as documents arrive out of order.
 *
 * ─── Matching Rules ───────────────────────────────────────────────────────────
 *
 *  1. All three document types (PO, GRN, Invoice) must be present.
 *     → status: 'insufficient_documents'  if any is missing
 *
 *  2. No duplicate POs for the same poNumber.
 *     → mismatch reason: 'duplicate_po'   if more than one PO found
 *
 *  3. Every GRN item must map to a PO item.
 *     → mismatch reason: 'grn_item_missing_in_po:<code>'
 *
 *  4. Every Invoice item must map to a PO item (via description + price).
 *     → mismatch reason: 'invoice_item_missing_in_po:<code>'
 *
 *  5. Total GRN received qty must NOT exceed PO ordered qty per item.
 *     → mismatch reason: 'grn_qty_exceeds_po_qty:<code>'
 *
 *  6. Total invoiced qty must NOT exceed PO ordered qty per item.
 *     → mismatch reason: 'invoice_qty_exceeds_po_qty:<code>'
 *
 *  7. Total invoiced qty must NOT exceed total GRN received qty per item.
 *     → mismatch reason: 'invoice_qty_exceeds_grn_qty:<code>'
 *
 *  8. No invoice date must be earlier than the PO date.
 *     → mismatch reason: 'invoice_date_before_po_date:<invoiceNumber>'
 *
 *  If all rules pass:
 *    - All PO items fully received AND fully invoiced → 'matched'
 *    - Otherwise → 'partially_matched'
 *
 * ─── Item Code Mapping ────────────────────────────────────────────────────────
 *
 *  PO/GRN use numeric item codes (e.g. "11423").
 *  Invoices use alphanumeric vendor codes (e.g. "FG-P-F-0503").
 *
 *  Alignment algorithm (per invoice item):
 *    1. Price compatibility: |invoice.rate - po.unitBaseCost| ≤ 0.05
 *    2. Description similarity: Jaro-Winkler(normalise(a), normalise(b)) > 0.60
 *       (when price matches — description is a confirmation, not a gate)
 *    3. Best candidate = highest similarity among price-compatible items.
 *    4. Fallback (no price-compatible item): highest similarity item if score > 0.85.
 *
 *  Scores are logged to console for debugging.
 */

const Document   = require('../models/Document');
const MatchResult = require('../models/MatchResult');
const { similarity } = require('../utils/textSimilarity');

// ─── Thresholds ───────────────────────────────────────────────────────────────

const PRICE_DELTA_THRESHOLD       = 0.05;   // 5 cents absolute tolerance
const SIM_THRESHOLD_WITH_PRICE    = 0.60;   // when price also matches (description = confirmation)
const SIM_THRESHOLD_WITHOUT_PRICE = 0.85;   // fallback (price doesn't match — description must be very strong)

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * mapInvoiceItemToPO(invoiceItem, poItems)
 *
 * Returns the best-matching PO item for the given invoice item, or null.
 * Logs a score table to the console.
 */
function mapInvoiceItemToPO(invoiceItem, poItems) {
  console.log(`\n  🔍  Mapping invoice item "${invoiceItem.itemCode}" — "${invoiceItem.description}" (rate: ${invoiceItem.rate})`);

  const scored = poItems.map((poItem) => {
    const descSim      = similarity(invoiceItem.description, poItem.description);
    const priceDelta   = Math.abs(invoiceItem.rate - poItem.unitBaseCost);
    const priceCompat  = priceDelta <= PRICE_DELTA_THRESHOLD;

    return { poItem, descSim, priceDelta, priceCompat };
  });

  // Log all scores for debugging
  scored.forEach(({ poItem, descSim, priceDelta, priceCompat }) => {
    const priceTag = priceCompat ? '✓price' : '✗price';
    console.log(
      `      PO item "${poItem.itemCode}" — "${poItem.description}" | ` +
      `sim=${descSim.toFixed(4)}  Δprice=${priceDelta.toFixed(4)}  [${priceTag}]`
    );
  });

  // Primary: price-compatible candidates above similarity threshold
  const priceCompatible = scored.filter(
    (s) => s.priceCompat && s.descSim > SIM_THRESHOLD_WITH_PRICE
  );

  if (priceCompatible.length > 0) {
    const best = priceCompatible.reduce((a, b) => (a.descSim >= b.descSim ? a : b));
    console.log(`      ✅  Mapped to PO item "${best.poItem.itemCode}" via price+description (sim=${best.descSim.toFixed(4)})`);
    return best.poItem;
  }

  // Fallback: any candidate with very high description similarity
  const fallback = scored
    .filter((s) => s.descSim > SIM_THRESHOLD_WITHOUT_PRICE)
    .reduce((a, b) => (!a || b.descSim > a.descSim ? b : a), null);

  if (fallback) {
    console.log(
      `      ⚠️   Mapped to PO item "${fallback.poItem.itemCode}" via description ONLY (sim=${fallback.descSim.toFixed(4)}) — price mismatch ignored`
    );
    return fallback.poItem;
  }

  console.log(`      ❌  No PO item found for invoice item "${invoiceItem.itemCode}"`);
  return null;
}

/**
 * mapGRNItemToPO(grnItem, poItems)
 *
 * GRN items share the same numeric item codes as PO items, so we first
 * attempt exact itemCode match, then fall back to description similarity.
 */
function mapGRNItemToPO(grnItem, poItems) {
  // Coerce both sides to String — Gemini may return itemCode as a number
  const exact = poItems.find((p) => String(p.itemCode) === String(grnItem.itemCode));
  if (exact) return exact;

  // Fallback: description similarity
  const fallback = poItems
    .map((p) => ({ poItem: p, score: similarity(grnItem.description, p.description) }))
    .filter((s) => s.score > SIM_THRESHOLD_WITH_PRICE)
    .reduce((a, b) => (!a || b.score > a.score ? b : a), null);

  return fallback ? fallback.poItem : null;
}

// ─── Main Engine ──────────────────────────────────────────────────────────────

/**
 * runMatch(poNumber)
 *
 * Fetches all documents for the poNumber, runs validation rules,
 * and upserts the MatchResult document.
 *
 * @param {string} poNumber
 * @returns {Promise<MatchResult document>}
 */
async function runMatch(poNumber) {
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`🚀  [MatchEngine] Running match for PO: ${poNumber}`);
  console.log(`${'═'.repeat(60)}`);

  // ── 1. Fetch all documents for this PO ──────────────────────────────────────
  const allDocs = await Document.find({ poNumber }).lean();

  const poDoc      = allDocs.filter((d) => d.documentType === 'po');
  const grnDocs    = allDocs.filter((d) => d.documentType === 'grn');
  const invoiceDocs = allDocs.filter((d) => d.documentType === 'invoice');

  console.log(`\n📦  Found: ${poDoc.length} PO, ${grnDocs.length} GRN, ${invoiceDocs.length} Invoice`);

  // ── 2. Build document summary for MatchResult.documents ─────────────────────
  const documentsSummary = {
    po:       poDoc.length > 0
                ? { id: poDoc[0]._id, poDate: poDoc[0].parsedData.poDate, vendorName: poDoc[0].parsedData.vendorName, createdAt: poDoc[0].createdAt }
                : null,
    grns:      grnDocs.map((d) => ({ id: d._id, grnNumber: d.parsedData.grnNumber, grnDate: d.parsedData.grnDate, createdAt: d.createdAt })),
    invoices:  invoiceDocs.map((d) => ({ id: d._id, invoiceNumber: d.parsedData.invoiceNumber, invoiceDate: d.parsedData.invoiceDate, createdAt: d.createdAt })),
  };

  // ── 3. Check completeness ────────────────────────────────────────────────────
  if (poDoc.length === 0 || grnDocs.length === 0 || invoiceDocs.length === 0) {
    const missing = [
      poDoc.length === 0      && 'PO',
      grnDocs.length === 0    && 'GRN',
      invoiceDocs.length === 0 && 'Invoice',
    ].filter(Boolean);

    console.log(`⏳  Insufficient documents. Missing: ${missing.join(', ')}`);

    return MatchResult.findOneAndUpdate(
      { poNumber },
      {
        $set: {
          poNumber,
          status: 'insufficient_documents',
          documents: documentsSummary,
          itemMatching: [],
          mismatchReasons: [],
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }

  // ── 4. Duplicate PO check ────────────────────────────────────────────────────
  const mismatchReasons = [];

  if (poDoc.length > 1) {
    const reason = `duplicate_po: ${poDoc.length} PO documents found for ${poNumber}`;
    console.log(`❌  ${reason}`);
    mismatchReasons.push(reason);
  }

  const po     = poDoc[0].parsedData;
  const poItems = po.items || [];

  // ── 5. Aggregate GRN received quantities by PO item code ────────────────────
  // Map: poItemCode → totalReceivedQty
  const grnReceivedByCode = {};

  for (const grnDoc of grnDocs) {
    const grnItems = grnDoc.parsedData.items || [];
    for (const grnItem of grnItems) {
      const mappedPOItem = mapGRNItemToPO(grnItem, poItems);
      if (!mappedPOItem) {
        const reason = `grn_item_missing_in_po:${grnItem.itemCode} ("${grnItem.description}")`;
        console.log(`  ❌  ${reason}`);
        if (!mismatchReasons.includes(reason)) mismatchReasons.push(reason);
        continue;
      }
      const code = mappedPOItem.itemCode;
      grnReceivedByCode[code] = (grnReceivedByCode[code] || 0) + grnItem.receivedQuantity;
    }
  }

  console.log('\n📬  GRN received quantities by PO item code:');
  console.log(JSON.stringify(grnReceivedByCode, null, 2));

  // ── 6. Map Invoice items → PO items and accumulate invoiced quantities ───────
  // Map: poItemCode → { totalInvoicedQty, mappings[] }
  const invoiceDataByCode = {};

  for (const invoiceDoc of invoiceDocs) {
    const invItems = invoiceDoc.parsedData.items || [];
    for (const invItem of invItems) {
      const mappedPOItem = mapInvoiceItemToPO(invItem, poItems);
      if (!mappedPOItem) {
        const reason = `invoice_item_missing_in_po:${invItem.itemCode} ("${invItem.description}")`;
        if (!mismatchReasons.includes(reason)) mismatchReasons.push(reason);
        continue;
      }
      const code = mappedPOItem.itemCode;
      if (!invoiceDataByCode[code]) {
        invoiceDataByCode[code] = { totalInvoicedQty: 0, mappings: [] };
      }
      invoiceDataByCode[code].totalInvoicedQty += invItem.quantity;
      invoiceDataByCode[code].mappings.push({
        invoiceNumber:   invoiceDoc.parsedData.invoiceNumber,
        invoiceItemCode: invItem.itemCode,
        quantity:        invItem.quantity,
      });
    }
  }

  console.log('\n🧾  Invoice quantities by PO item code:');
  console.log(JSON.stringify(invoiceDataByCode, null, 2));

  // ── 7. Validate invoice dates ≥ PO date ─────────────────────────────────────
  if (po.poDate) {
    const poDateObj = new Date(po.poDate);
    for (const invDoc of invoiceDocs) {
      const invDate = invDoc.parsedData.invoiceDate;
      if (invDate && new Date(invDate) < poDateObj) {
        const reason = `invoice_date_before_po_date:${invDoc.parsedData.invoiceNumber} (invoice ${invDate} < PO ${po.poDate})`;
        console.log(`  ❌  ${reason}`);
        mismatchReasons.push(reason);
      }
    }
  }

  // ── 8. Per-item validation and breakdown ────────────────────────────────────
  let allFullyMatched = true;
  const itemMatching = [];

  for (const poItem of poItems) {
    const code               = poItem.itemCode;
    const poQty              = poItem.quantity;
    const totalReceivedQty   = grnReceivedByCode[code] || 0;
    const invData            = invoiceDataByCode[code] || { totalInvoicedQty: 0, mappings: [] };
    const totalInvoicedQty   = invData.totalInvoicedQty;

    console.log(
      `\n  📊  PO item "${code}" — "${poItem.description}" | ` +
      `PO qty=${poQty}, GRN received=${totalReceivedQty}, Invoiced=${totalInvoicedQty}`
    );

    let itemStatus = 'matched';

    // Rule 5: GRN qty must not exceed PO qty
    if (totalReceivedQty > poQty) {
      const reason = `grn_qty_exceeds_po_qty:${code} (received=${totalReceivedQty}, po=${poQty})`;
      console.log(`    ❌  ${reason}`);
      mismatchReasons.push(reason);
      itemStatus = 'mismatch';
    }

    // Rule 6: Invoice qty must not exceed PO qty
    if (totalInvoicedQty > poQty) {
      const reason = `invoice_qty_exceeds_po_qty:${code} (invoiced=${totalInvoicedQty}, po=${poQty})`;
      console.log(`    ❌  ${reason}`);
      mismatchReasons.push(reason);
      itemStatus = 'mismatch';
    }

    // Rule 7: Invoice qty must not exceed GRN received qty
    if (totalInvoicedQty > totalReceivedQty) {
      const reason = `invoice_qty_exceeds_grn_qty:${code} (invoiced=${totalInvoicedQty}, grn=${totalReceivedQty})`;
      console.log(`    ❌  ${reason}`);
      mismatchReasons.push(reason);
      itemStatus = 'mismatch';
    }

    // If any earlier rule flagged this item's code as unmappable, escalate to mismatch
    const codeHasPriorMismatch = mismatchReasons.some(
      (r) => r.includes(`grn_item_missing_in_po:${code}`) || r.includes(`invoice_item_missing_in_po:${code}`)
    );
    if (codeHasPriorMismatch && itemStatus !== 'mismatch') {
      itemStatus = 'mismatch';
    }

    // Partial check (only when no rule violation on this item)
    if (itemStatus === 'matched' && (totalReceivedQty < poQty || totalInvoicedQty < poQty)) {
      itemStatus = 'partially_matched';
      allFullyMatched = false;
      console.log(`    ⚠️   Item partially matched (qty < PO qty)`);
    }

    // If item is mismatch, it also means we are not fully matched globally
    if (itemStatus === 'mismatch') {
      allFullyMatched = false;
    }

    if (itemStatus === 'matched') {
      console.log(`    ✅  Item fully matched`);
    }

    itemMatching.push({
      poItemCode:            code,
      description:           poItem.description,
      poQuantity:            poQty,
      totalReceivedQuantity: totalReceivedQty,
      totalInvoicedQuantity: totalInvoicedQty,
      invoiceItemsMapped:    invData.mappings,
      status:                itemStatus,
    });
  }

  // ── 9. Determine overall status ──────────────────────────────────────────────
  let status;

  if (mismatchReasons.length > 0) {
    status = 'mismatch';
  } else if (allFullyMatched) {
    status = 'matched';
  } else {
    status = 'partially_matched';
  }

  console.log(`\n🏁  [MatchEngine] Final status for PO ${poNumber}: ${status.toUpperCase()}`);
  if (mismatchReasons.length > 0) {
    console.log('    Mismatch reasons:');
    mismatchReasons.forEach((r) => console.log(`      • ${r}`));
  }
  console.log(`${'═'.repeat(60)}\n`);

  // ── 10. Persist result ───────────────────────────────────────────────────────
  return MatchResult.findOneAndUpdate(
    { poNumber },
    {
      $set: {
        poNumber,
        status,
        documents:       documentsSummary,
        itemMatching,
        mismatchReasons,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

module.exports = { runMatch };
