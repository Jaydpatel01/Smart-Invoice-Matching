/**
 * geminiService.js
 *
 * Uses the Google Gemini API (gemini-2.0-flash) with structured JSON output
 * (responseSchema) to parse PDF documents into typed data objects.
 *
 * Each document type has its own schema and prompt so that Gemini always
 * returns well-formed, predictable JSON regardless of the PDF's visual layout.
 */

const genAI = require('../config/gemini');

// ─── Response Schemas (passed directly to Gemini) ────────────────────────────

const PO_SCHEMA = {
  type: 'OBJECT',
  properties: {
    poNumber: { type: 'STRING', description: 'Purchase Order number' },
    poDate: { type: 'STRING', description: 'PO issue date in YYYY-MM-DD format if possible' },
    vendorName: { type: 'STRING', description: 'Supplier / vendor name' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          itemCode: { type: 'STRING', description: 'Numeric or alphanumeric item / SKU code' },
          description: { type: 'STRING', description: 'Full item description as printed' },
          quantity: { type: 'NUMBER', description: 'Ordered quantity (numeric)' },
          unitBaseCost: { type: 'NUMBER', description: 'Unit cost / rate before taxes' },
        },
        required: ['itemCode', 'description', 'quantity', 'unitBaseCost'],
      },
    },
  },
  required: ['poNumber', 'poDate', 'vendorName', 'items'],
};

const GRN_SCHEMA = {
  type: 'OBJECT',
  properties: {
    grnNumber: { type: 'STRING', description: 'Goods Receipt Note number' },
    poNumber: { type: 'STRING', description: 'Purchase Order reference number on this GRN' },
    grnDate: { type: 'STRING', description: 'GRN date in YYYY-MM-DD format if possible' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          itemCode: { type: 'STRING', description: 'Numeric item / SKU code' },
          description: { type: 'STRING', description: 'Full item description as printed' },
          receivedQuantity: { type: 'NUMBER', description: 'Quantity actually received' },
          expectedQuantity: { type: 'NUMBER', description: 'Quantity expected per PO; use receivedQuantity if not shown' },
        },
        required: ['itemCode', 'description', 'receivedQuantity', 'expectedQuantity'],
      },
    },
  },
  required: ['grnNumber', 'poNumber', 'grnDate', 'items'],
};

const INVOICE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    invoiceNumber: { type: 'STRING', description: 'Invoice number' },
    poNumber: { type: 'STRING', description: 'Purchase Order reference number on this invoice' },
    invoiceDate: { type: 'STRING', description: 'Invoice date in YYYY-MM-DD format if possible' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          itemCode: { type: 'STRING', description: 'Vendor / supplier alphanumeric item code' },
          description: { type: 'STRING', description: 'Full item description as printed' },
          quantity: { type: 'NUMBER', description: 'Invoiced quantity' },
          rate: { type: 'NUMBER', description: 'Unit rate / price before taxes' },
        },
        required: ['itemCode', 'description', 'quantity', 'rate'],
      },
    },
  },
  required: ['invoiceNumber', 'poNumber', 'invoiceDate', 'items'],
};

// ─── Per-type prompt text ─────────────────────────────────────────────────────

const PROMPTS = {
  po:
    'You are a document parsing assistant. Extract all data from this Purchase Order PDF. ' +
    'Return a JSON object matching the schema exactly. ' +
    'For dates, use YYYY-MM-DD format. ' +
    'unitBaseCost is the per-unit cost before any taxes or discounts. ' +
    'Include every line item in the items array.',

  grn:
    'You are a document parsing assistant. Extract all data from this Goods Receipt Note (GRN) PDF. ' +
    'Return a JSON object matching the schema exactly. ' +
    'For dates, use YYYY-MM-DD format. ' +
    'receivedQuantity is the quantity physically received. ' +
    'If expectedQuantity is not printed, set it equal to receivedQuantity. ' +
    'Include every line item in the items array.',

  invoice:
    'You are a document parsing assistant. Extract all data from this Invoice / Tax Invoice PDF. ' +
    'Return a JSON object matching the schema exactly. ' +
    'For dates, use YYYY-MM-DD format. ' +
    'rate is the per-unit price before any taxes. ' +
    'The item codes on an invoice are typically alphanumeric vendor codes — extract them as-is. ' +
    'Include every line item in the items array.',
};

const SCHEMAS = { po: PO_SCHEMA, grn: GRN_SCHEMA, invoice: INVOICE_SCHEMA };

// ─── Main parse function ──────────────────────────────────────────────────────

/**
 * parseDocument(pdfBuffer, documentType) → parsedData object
 *
 * @param {Buffer} pdfBuffer      - Raw PDF file bytes
 * @param {'po'|'grn'|'invoice'} documentType
 * @returns {Promise<Object>}     - Structured parsed data
 */
async function parseDocument(pdfBuffer, documentType) {
  const schema = SCHEMAS[documentType];
  const prompt = PROMPTS[documentType];

  if (!schema || !prompt) {
    throw new Error(`Unknown documentType: "${documentType}". Must be "po", "grn", or "invoice".`);
  }

  console.log(`\n📄  [GeminiService] Parsing ${documentType.toUpperCase()} PDF (${pdfBuffer.length} bytes)…`);

  const response = await genAI.models.generateContent({
    model: 'gemini-3.1-flash-lite',
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: pdfBuffer.toString('base64'),
            },
          },
          { text: prompt },
        ],
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: schema,
    },
  });

  const rawText = response.text;

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `[GeminiService] Failed to parse Gemini response as JSON: ${err.message}\n` +
      `Raw response: ${rawText}`
    );
  }

  console.log(`✅  [GeminiService] Parsed ${documentType.toUpperCase()} successfully:`);
  console.log(JSON.stringify(parsed, null, 2));

  return parsed;
}

module.exports = { parseDocument };
