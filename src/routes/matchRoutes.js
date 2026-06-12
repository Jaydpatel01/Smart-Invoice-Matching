const express = require('express');
const { getMatchResult } = require('../controllers/matchController');

const router = express.Router();

// GET /api/match/:poNumber
router.get('/:poNumber', getMatchResult);

module.exports = router;
