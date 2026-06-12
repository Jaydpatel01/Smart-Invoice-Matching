/**
 * test_match.js
 *
 * Integration test for the Three-Way Match Engine.
 *
 * Uploads the sample PO, GRN, and Invoice PDFs in THREE different orders
 * and asserts that the final match status is the same regardless of order.
 *
 * ─── Prerequisites ────────────────────────────────────────────────────────────
 *   1. Server must be running:  npm run dev
 *   2. A clean MongoDB state (no prior documents for the test PO number).
 *      You can clear it with:
 *        mongosh three_way_match --eval "db.documents.deleteMany({}); db.matchresults.deleteMany({});"
 *
 * ─── Usage ───────────────────────────────────────────────────────────────────
 *   node src/scratch/test_match.js
 *
 * ─── Output ──────────────────────────────────────────────────────────────────
 *   Prints pass/fail for each upload order and the final statuses.
 *   Exits with code 0 if all three orders produce the same match status.
 *   Exits with code 1 if any assertion fails.
 */

const fs   = require('fs');
const path = require('path');
const http = require('http');

// ─── Config ───────────────────────────────────────────────────────────────────

const BASE_URL   = process.env.TEST_BASE_URL || 'http://localhost:3000';
const DOCS_DIR   = path.resolve(__dirname, '../../Reference_documents');

const FILES = {
  po:      { filePath: path.join(DOCS_DIR, 'PO.pdf'),      documentType: 'po' },
  grn:     { filePath: path.join(DOCS_DIR, 'GRN.pdf'),     documentType: 'grn' },
  invoice: { filePath: path.join(DOCS_DIR, 'Invoice.pdf'), documentType: 'invoice' },
};

// The three orders to test
const ORDERS = [
  { name: 'Order 1: PO → GRN → Invoice', sequence: ['po', 'grn', 'invoice'] },
  { name: 'Order 2: Invoice → GRN → PO', sequence: ['invoice', 'grn', 'po'] },
  { name: 'Order 3: GRN → Invoice → PO', sequence: ['grn', 'invoice', 'po'] },
];

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

/**
 * postMultipart(url, filePath, documentType) → Promise<{statusCode, body}>
 *
 * Sends a multipart/form-data POST with the PDF file.
 * Uses only Node built-ins (no axios/node-fetch) so the script works without
 * extra dependencies beyond the main project.
 */
function postMultipart(url, filePath, documentType) {
  return new Promise((resolve, reject) => {
    const fileBuffer  = fs.readFileSync(filePath);
    const filename    = path.basename(filePath);
    const boundary    = '----FormBoundary' + Math.random().toString(36).slice(2);

    const CRLF = '\r\n';
    const bodyParts = [];

    // documentType field
    bodyParts.push(
      `--${boundary}${CRLF}` +
      `Content-Disposition: form-data; name="documentType"${CRLF}${CRLF}` +
      `${documentType}${CRLF}`
    );

    // file field
    bodyParts.push(
      `--${boundary}${CRLF}` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"${CRLF}` +
      `Content-Type: application/pdf${CRLF}${CRLF}`
    );

    const preamble = Buffer.from(bodyParts.join(''));
    const epilogue = Buffer.from(`${CRLF}--${boundary}--${CRLF}`);
    const body     = Buffer.concat([preamble, fileBuffer, epilogue]);

    const parsed = new URL(url);
    const options = {
      hostname: parsed.hostname,
      port:     parsed.port || 80,
      path:     parsed.pathname,
      method:   'POST',
      headers:  {
        'Content-Type':   `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
      },
    };

    const req = http.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(raw) });
        } catch {
          resolve({ statusCode: res.statusCode, body: raw });
        }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/**
 * deleteJSON(url) → Promise<{statusCode, body}>
 */
function deleteJSON(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const options = {
      hostname: parsed.hostname,
      port:     parsed.port || 80,
      path:     parsed.pathname,
      method:   'DELETE',
    };

    const req = http.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(raw) });
        } catch {
          resolve({ statusCode: res.statusCode, body: raw });
        }
      });
    });

    req.on('error', reject);
    req.end();
  });
}

/**
 * getJSON(url) → Promise<{statusCode, body}>
 */
function getJSON(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const options = {
      hostname: parsed.hostname,
      port:     parsed.port || 80,
      path:     parsed.pathname,
      method:   'GET',
    };

    const req = http.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(raw) });
        } catch {
          resolve({ statusCode: res.statusCode, body: raw });
        }
      });
    });

    req.on('error', reject);
    req.end();
  });
}

// ─── Database cleanup ─────────────────────────────────────────────────────────

/**
 * cleanupPO(poNumber)
 *
 * Calls DELETE /api/test/reset/:poNumber to wipe all documents and match
 * results for a given PO before starting the next order run.
 */
async function cleanupPO(poNumber) {
  console.log(`\n🧹  Cleaning up PO ${poNumber} from DB…`);
  const { statusCode, body } = await deleteJSON(`${BASE_URL}/api/test/reset/${poNumber}`);
  if (statusCode !== 200 || !body.success) {
    throw new Error(`Cleanup failed (HTTP ${statusCode}): ${JSON.stringify(body)}`);
  }
  console.log(`    Deleted ${body.deletedDocuments} documents, ${body.deletedMatchResults} match results.`);
}

// ─── Test runner ──────────────────────────────────────────────────────────────

async function runOrder(orderConfig, poNumberOverride) {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`🧪  ${orderConfig.name}`);
  console.log(`${'─'.repeat(60)}`);

  let poNumber = poNumberOverride;
  let uploadedDocIds = [];

  for (const docKey of orderConfig.sequence) {
    const { filePath, documentType } = FILES[docKey];
    console.log(`\n  ⬆️   Uploading ${documentType.toUpperCase()} (${path.basename(filePath)})…`);

    const { statusCode, body } = await postMultipart(
      `${BASE_URL}/api/documents/upload`,
      filePath,
      documentType
    );

    if (statusCode !== 201 || !body.success) {
      console.error(`  ❌  Upload failed (HTTP ${statusCode}):`, JSON.stringify(body, null, 2));
      throw new Error(`Upload of ${documentType} failed in ${orderConfig.name}`);
    }

    console.log(`  ✅  Uploaded. Document ID: ${body.document.id}, PO: ${body.document.poNumber}`);
    uploadedDocIds.push(body.document.id);

    if (!poNumber) {
      poNumber = body.document.poNumber;
    }
  }

  // Fetch match result
  console.log(`\n  🔍  Fetching match result for PO: ${poNumber}…`);
  const { statusCode: mStatus, body: mBody } = await getJSON(`${BASE_URL}/api/match/${poNumber}`);

  if (mStatus !== 200 || !mBody.success) {
    console.error(`  ❌  Match fetch failed (HTTP ${mStatus}):`, JSON.stringify(mBody, null, 2));
    throw new Error(`Match fetch failed in ${orderConfig.name}`);
  }

  console.log(`  📊  Match status: ${mBody.status.toUpperCase()}`);
  if (mBody.mismatchReasons && mBody.mismatchReasons.length > 0) {
    console.log(`  ⚠️   Mismatch reasons:`);
    mBody.mismatchReasons.forEach((r) => console.log(`        • ${r}`));
  }

  return { status: mBody.status, poNumber, uploadedDocIds };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('\n' + '═'.repeat(60));
  console.log('🏁  Three-Way Match Engine — Out-of-Order Upload Test');
  console.log('═'.repeat(60));
  console.log(`\nBase URL: ${BASE_URL}`);
  console.log('Documents:', DOCS_DIR);

  // Verify files exist
  for (const [key, { filePath }] of Object.entries(FILES)) {
    if (!fs.existsSync(filePath)) {
      console.error(`❌  File not found: ${filePath}`);
      console.error(`    Make sure ${key.toUpperCase()}.pdf is in Reference_documents/`);
      process.exit(1);
    }
  }

  const results = [];
  let poNumber  = null;

  // Each order is tested against a CLEAN database state.
  // Before each order (except the first), we delete all records for the
  // PO number discovered in Order 1, so the engine truly starts fresh.

  for (const [idx, orderConfig] of ORDERS.entries()) {
    try {
      // Clean up before Order 2 and 3 so each order truly tests order-independence
      if (idx > 0 && poNumber) {
        await cleanupPO(poNumber);
      }

      const result = await runOrder(orderConfig, null);
      if (!poNumber) poNumber = result.poNumber;
      results.push({ order: orderConfig.name, status: result.status });
    } catch (err) {
      console.error(`\n❌  FAILED: ${orderConfig.name}`);
      console.error(`    ${err.message}`);
      results.push({ order: orderConfig.name, status: 'ERROR', error: err.message });
    }
  }

  // Final cleanup
  if (poNumber) {
    try { await cleanupPO(poNumber); } catch (_) { /* best-effort */ }
  }

  // ── Summary & assertions ─────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(60));
  console.log('📋  Test Summary');
  console.log('═'.repeat(60));

  results.forEach(({ order, status, error }) => {
    const icon = status === 'ERROR' ? '❌' : '✅';
    console.log(`  ${icon}  ${order}`);
    console.log(`       Final status: ${status}${error ? ` — ${error}` : ''}`);
  });

  const statuses    = results.map((r) => r.status).filter((s) => s !== 'ERROR');
  const allSame     = statuses.length > 0 && statuses.every((s) => s === statuses[0]);
  const hasErrors   = results.some((r) => r.status === 'ERROR');

  console.log('\n' + '─'.repeat(60));

  if (!hasErrors && allSame) {
    console.log(`\n✅  ASSERTION PASSED: All upload orders produced status = "${statuses[0]}"`);
    console.log('    The engine is order-independent. ✓\n');
    process.exit(0);
  } else {
    if (hasErrors) {
      console.log('\n❌  ASSERTION FAILED: One or more upload orders encountered errors.\n');
    } else {
      console.log(`\n❌  ASSERTION FAILED: Upload orders produced DIFFERENT statuses: ${statuses.join(', ')}`);
      console.log('    Investigate the mismatch reasons printed above.\n');
    }
    process.exit(1);
  }
})();
