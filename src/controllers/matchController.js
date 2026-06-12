/**
 * matchController.js
 *
 * Handles:
 *   GET /api/match/:poNumber  — return the latest match result for a PO
 */

const MatchResult = require('../models/MatchResult');
const { runMatch } = require('../services/matchEngine');

// ─── GET /api/match/:poNumber ─────────────────────────────────────────────────

const getMatchResult = async (req, res) => {
  try {
    const { poNumber } = req.params;

    if (!poNumber || poNumber.trim() === '') {
      return res.status(400).json({ success: false, message: 'poNumber is required.' });
    }

    // Try to fetch a cached result first
    let result = await MatchResult.findOne({ poNumber: poNumber.trim() }).lean();

    if (!result) {
      // No cached result — run match now (handles case where documents exist
      // but the match hasn't been computed yet, e.g. after a server restart)
      try {
        result = await runMatch(poNumber.trim());
        result = result ? result.toObject() : null;
      } catch (matchErr) {
        console.error(`⚠️  [MatchController] Match engine error: ${matchErr.message}`);
      }
    }

    if (!result) {
      return res.status(404).json({
        success: false,
        message: `No documents found for PO number "${poNumber}". Please upload the relevant documents first.`,
      });
    }

    return res.json({
      success:         true,
      poNumber:        result.poNumber,
      status:          result.status,
      documents:       result.documents,
      itemMatching:    result.itemMatching,
      mismatchReasons: result.mismatchReasons,
      updatedAt:       result.updatedAt,
    });
  } catch (err) {
    console.error(`❌  [MatchController] getMatchResult error: ${err.message}`);
    return res.status(500).json({ success: false, message: 'Internal server error.' });
  }
};

module.exports = { getMatchResult };
