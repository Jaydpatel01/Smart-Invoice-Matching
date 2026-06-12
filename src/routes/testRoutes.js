/**
 * testRoutes.js
 *
 * Test-only routes for integration testing. These are mounted ONLY when
 * NODE_ENV=test. Never expose these in production.
 *
 * DELETE /api/test/reset/:poNumber
 *   Deletes all Document and MatchResult records for a given PO number.
 *   Used by test_match.js to clean state between upload-order runs.
 */

const express = require('express');
const Document    = require('../models/Document');
const MatchResult = require('../models/MatchResult');

const router = express.Router();

router.delete('/reset/:poNumber', async (req, res) => {
  try {
    const { poNumber } = req.params;
    if (!poNumber) {
      return res.status(400).json({ success: false, message: 'poNumber is required.' });
    }

    const docsResult  = await Document.deleteMany({ poNumber });
    const matchResult = await MatchResult.deleteMany({ poNumber });

    console.log(`🧹  [TestRoutes] Reset PO ${poNumber}: deleted ${docsResult.deletedCount} docs, ${matchResult.deletedCount} match results`);

    return res.json({
      success: true,
      message: `Deleted all records for PO ${poNumber}.`,
      deletedDocuments:    docsResult.deletedCount,
      deletedMatchResults: matchResult.deletedCount,
    });
  } catch (err) {
    console.error(`❌  [TestRoutes] Reset error: ${err.message}`);
    return res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

module.exports = router;
