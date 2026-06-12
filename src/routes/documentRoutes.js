const express = require('express');
const multer  = require('multer');

const { uploadDocument, getDocument } = require('../controllers/documentController');

const router = express.Router();

// Store uploads in memory — we pass the buffer directly to Gemini
const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 20 * 1024 * 1024 }, // 20 MB max
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are accepted.'), false);
    }
  },
});

// POST /api/documents/upload
router.post('/upload', upload.single('file'), uploadDocument);

// GET /api/documents/:id
router.get('/:id', getDocument);

module.exports = router;
