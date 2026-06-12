const mongoose = require('mongoose');

// ─── Per-item match breakdown ──────────────────────────────────────────────────

const invoiceItemMappedSchema = new mongoose.Schema(
  {
    invoiceNumber:   { type: String },
    invoiceItemCode: { type: String },
    quantity:        { type: Number },
  },
  { _id: false }
);

const matchedItemSchema = new mongoose.Schema(
  {
    poItemCode:              { type: String },
    description:             { type: String },
    poQuantity:              { type: Number },
    totalReceivedQuantity:   { type: Number },
    totalInvoicedQuantity:   { type: Number },
    invoiceItemsMapped:      { type: [invoiceItemMappedSchema], default: [] },

    // Per-item status: 'matched' | 'partially_matched' | 'mismatch'
    status: {
      type: String,
      enum: ['matched', 'partially_matched', 'mismatch'],
    },
  },
  { _id: false }
);

// ─── Main MatchResult Schema ───────────────────────────────────────────────────

const matchResultSchema = new mongoose.Schema(
  {
    poNumber: {
      type:     String,
      required: true,
      unique:   true,
      index:    true,
    },

    // Overall match status
    status: {
      type:    String,
      required: true,
      enum:    [
        'insufficient_documents', // one or more of PO/GRN/Invoice missing
        'matched',                // all quantities align perfectly
        'partially_matched',      // no violations, but quantities < PO qty
        'mismatch',               // one or more rule violations detected
      ],
    },

    // Summary of document IDs participating in this match
    documents: {
      po: {
        id:         { type: mongoose.Schema.Types.ObjectId, ref: 'Document' },
        poDate:     { type: String },
        vendorName: { type: String },
        createdAt:  { type: Date },
      },
      grns: [
        {
          id:        { type: mongoose.Schema.Types.ObjectId, ref: 'Document' },
          grnNumber: { type: String },
          grnDate:   { type: String },
          createdAt: { type: Date },
          _id:       false,
        },
      ],
      invoices: [
        {
          id:            { type: mongoose.Schema.Types.ObjectId, ref: 'Document' },
          invoiceNumber: { type: String },
          invoiceDate:   { type: String },
          createdAt:     { type: Date },
          _id:           false,
        },
      ],
    },

    // Item-level breakdown
    itemMatching: { type: [matchedItemSchema], default: [] },

    // Human-readable list of rule violations
    mismatchReasons: { type: [String], default: [] },
  },
  { timestamps: true }
);

const MatchResult = mongoose.model('MatchResult', matchResultSchema);

module.exports = MatchResult;
