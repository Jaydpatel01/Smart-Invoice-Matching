/**
 * documentController.js
 *
 * Handles:
 *   POST /api/documents/upload  — parse PDF via Gemini, store, trigger match
 *   GET  /api/documents/:id     — return stored document by MongoDB _id
 */

const Document      = require('../models/Document');
const { parseDocument } = require('../services/geminiService');
const { runMatch }  = require('../services/matchEngine');

// ─── POST /api/documents/upload ───────────────────────────────────────────────

const uploadDocument = async (req, res) => {
  try {
    // Multer stores the file in memory as req.file
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'No file uploaded. Attach a PDF under the "file" form field.',
      });
    }

    const documentType = (req.body.documentType || '').toLowerCase().trim();
    if (!['po', 'grn', 'invoice'].includes(documentType)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid documentType. Must be "po", "grn", or "invoice".',
      });
    }

    if (req.file.mimetype !== 'application/pdf') {
      return res.status(400).json({
        success: false,
        message: 'Only PDF files are accepted.',
      });
    }

    // ── Parse with Gemini ──────────────────────────────────────────────────────
    const parsedData = await parseDocument(req.file.buffer, documentType);

    // All three document types carry poNumber in parsedData
    // (GRN and Invoice reference the originating PO number directly)
    const poNumber = parsedData.poNumber ? String(parsedData.poNumber).trim() : null;

    if (!poNumber) {
      return res.status(422).json({
        success: false,
        message:
          'Could not extract a PO number from this document. ' +
          'Make sure the document contains a visible Purchase Order reference.',
      });
    }

    // ── Store document ─────────────────────────────────────────────────────────
    const doc = await Document.create({
      documentType,
      poNumber,
      parsedData,
      originalFilename: req.file.originalname,
    });

    console.log(`💾  [DocumentController] Saved ${documentType.toUpperCase()} document ${doc._id} for PO ${poNumber}`);

    // ── Trigger match engine (non-blocking on error, always updates state) ────
    try {
      await runMatch(poNumber);
    } catch (matchErr) {
      console.error(`⚠️  [DocumentController] Match engine error for PO ${poNumber}: ${matchErr.message}`);
      // Don't fail the upload — the document is saved; match will retry on next upload
    }

    // ── Respond ────────────────────────────────────────────────────────────────
    return res.status(201).json({
      success:  true,
      message:  'Document uploaded and parsed successfully.',
      document: {
        id:               doc._id,
        documentType:     doc.documentType,
        poNumber:         doc.poNumber,
        parsedData:       doc.parsedData,
        originalFilename: doc.originalFilename,
        createdAt:        doc.createdAt,
      },
    });
  } catch (err) {
    console.error(`❌  [DocumentController] Upload error: ${err.message}`);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error during document upload.',
    });
  }
};

// ─── GET /api/documents/:id ───────────────────────────────────────────────────

const getDocument = async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id).lean();
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    return res.json({
      success:  true,
      document: {
        id:               doc._id,
        documentType:     doc.documentType,
        poNumber:         doc.poNumber,
        parsedData:       doc.parsedData,
        originalFilename: doc.originalFilename,
        createdAt:        doc.createdAt,
        updatedAt:        doc.updatedAt,
      },
    });
  } catch (err) {
    // CastError means the :id is not a valid ObjectId
    if (err.name === 'CastError') {
      return res.status(400).json({ success: false, message: 'Invalid document ID format.' });
    }
    console.error(`❌  [DocumentController] getDocument error: ${err.message}`);
    return res.status(500).json({ success: false, message: 'Internal server error.' });
  }
};

module.exports = { uploadDocument, getDocument };
