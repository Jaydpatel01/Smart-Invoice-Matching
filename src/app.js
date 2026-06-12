const express = require('express');
const cors    = require('cors');

const documentRoutes = require('./routes/documentRoutes');
const matchRoutes    = require('./routes/matchRoutes');

const app = express();

// ─── Middleware ────────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/documents', documentRoutes);
app.use('/api/match',     matchRoutes);

// Test-only reset route (never available in production)
if (process.env.NODE_ENV !== 'production') {
  const testRoutes = require('./routes/testRoutes');
  app.use('/api/test', testRoutes);
  console.log('⚠️   Test routes enabled (DELETE /api/test/reset/:poNumber)');
}

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── 404 handler ──────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ success: false, message: 'Route not found.' });
});

// ─── Global error handler ─────────────────────────────────────────────────────
// Catches Multer errors (e.g. file too large) and other middleware errors
app.use((err, _req, res, _next) => {
  console.error(`❌  [App] Unhandled error: ${err.message}`);

  // Multer-specific errors
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ success: false, message: 'File too large. Maximum size is 20 MB.' });
  }
  if (err.name === 'MulterError') {
    return res.status(400).json({ success: false, message: err.message });
  }

  const status = err.status || err.statusCode || 500;
  res.status(status).json({ success: false, message: err.message || 'Internal server error.' });
});

module.exports = app;
