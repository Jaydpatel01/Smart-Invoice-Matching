const mongoose = require('mongoose');

// ─── Sub-schemas ───────────────────────────────────────────────────────────────

const poItemSchema = new mongoose.Schema(
  {
    itemCode:     { type: String, required: true },
    description:  { type: String, required: true },
    quantity:     { type: Number, required: true },
    unitBaseCost: { type: Number, required: true },
  },
  { _id: false }
);

const grnItemSchema = new mongoose.Schema(
  {
    itemCode:          { type: String, required: true },
    description:       { type: String, required: true },
    receivedQuantity:  { type: Number, required: true },
    expectedQuantity:  { type: Number, required: true },
  },
  { _id: false }
);

const invoiceItemSchema = new mongoose.Schema(
  {
    itemCode:    { type: String, required: true },
    description: { type: String, required: true },
    quantity:    { type: Number, required: true },
    rate:        { type: Number, required: true },
  },
  { _id: false }
);

// ─── Parsed Data sub-schemas ───────────────────────────────────────────────────

const poParsedDataSchema = new mongoose.Schema(
  {
    poNumber:   { type: String, required: true },
    poDate:     { type: String },
    vendorName: { type: String },
    items:      { type: [poItemSchema], default: [] },
  },
  { _id: false }
);

const grnParsedDataSchema = new mongoose.Schema(
  {
    grnNumber: { type: String, required: true },
    poNumber:  { type: String, required: true },
    grnDate:   { type: String },
    items:     { type: [grnItemSchema], default: [] },
  },
  { _id: false }
);

const invoiceParsedDataSchema = new mongoose.Schema(
  {
    invoiceNumber: { type: String, required: true },
    poNumber:      { type: String, required: true },
    invoiceDate:   { type: String },
    items:         { type: [invoiceItemSchema], default: [] },
  },
  { _id: false }
);

// ─── Main Document Schema ──────────────────────────────────────────────────────

const documentSchema = new mongoose.Schema(
  {
    documentType: {
      type:     String,
      required: true,
      enum:     ['po', 'grn', 'invoice'],
      lowercase: true,
    },

    // Denormalised for fast lookup — populated from parsedData on save
    poNumber: {
      type:     String,
      required: true,
      index:    true,
    },

    // Raw extracted JSON keyed by document type.
    // We store as Mixed so the shape can vary by type.
    parsedData: {
      type:     mongoose.Schema.Types.Mixed,
      required: true,
    },

    // Original filename (from Multer)
    originalFilename: { type: String },
  },
  { timestamps: true }
);

// Compound index to enable quick look-ups of all docs for a PO
documentSchema.index({ poNumber: 1, documentType: 1 });

const Document = mongoose.model('Document', documentSchema);

module.exports = Document;
