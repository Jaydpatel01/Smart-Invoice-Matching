# Three-Way Match Engine

A Node.js + Express backend that uses **Google Gemini** to parse PDF documents (Purchase Orders, Goods Receipt Notes, and Invoices) and performs automated **three-way matching** at the item level.

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Folder Structure](#folder-structure)
3. [Data Models](#data-models)
4. [Gemini Parsing Service](#gemini-parsing-service)
5. [Item-Level Matching Logic](#item-level-matching-logic)
6. [Out-of-Order Upload Handling](#out-of-order-upload-handling)
7. [API Endpoints](#api-endpoints)
8. [Setup & Running Locally](#setup--running-locally)
9. [Running the Test Script](#running-the-test-script)
10. [Assumptions & Design Decisions](#assumptions--design-decisions)

---

## Architecture Overview

```
Client (Postman / Frontend)
        │
        │  multipart/form-data (PDF + documentType)
        ▼
┌─────────────────────────────┐
│       Express API Server    │
│  POST /api/documents/upload │
│  GET  /api/documents/:id    │
│  GET  /api/match/:poNumber  │
└──────────┬──────────────────┘
           │
           ▼
┌─────────────────────────────┐          ┌──────────────────────┐
│      Gemini Service         │◄─────────│  Google Gemini API   │
│  (PDF → structured JSON)    │          │  gemini-3.1-flash    │
└──────────┬──────────────────┘          └──────────────────────┘
           │
           ▼
┌─────────────────────────────┐
│      Match Engine           │
│  (Three-way validation)     │
└──────────┬──────────────────┘
           │
           ▼
┌─────────────────────────────┐
│         MongoDB             │
│  documents  matchresults    │
└─────────────────────────────┘
```

---

## Folder Structure

```
Assignment/
├── Reference_documents/         # Sample PDFs (PO, GRN, Invoice)
├── src/
│   ├── config/
│   │   ├── db.js                # MongoDB connection
│   │   └── gemini.js            # Gemini SDK client
│   ├── controllers/
│   │   ├── documentController.js
│   │   └── matchController.js
│   ├── models/
│   │   ├── Document.js          # Stores parsed PO/GRN/Invoice data
│   │   └── MatchResult.js       # Stores computed match outcomes
│   ├── routes/
│   │   ├── documentRoutes.js
│   │   └── matchRoutes.js
│   ├── services/
│   │   ├── geminiService.js     # PDF → JSON via Gemini
│   │   └── matchEngine.js       # Core matching logic
│   ├── utils/
│   │   └── textSimilarity.js    # Jaro-Winkler description similarity
│   ├── scratch/
│   │   └── test_match.js        # Out-of-order upload integration test
│   ├── app.js                   # Express app setup
│   └── server.js                # Entry point
├── postman_collection.json       # Import into Postman for manual testing
├── .env.example                 # Environment variable template
├── .gitignore
├── package.json
└── README.md
```

---

## Data Models

### Document (`src/models/Document.js`)

Stores the raw parsed JSON for each uploaded document.

| Field              | Type    | Description                                 |
|--------------------|---------|---------------------------------------------|
| `documentType`     | String  | `"po"`, `"grn"`, or `"invoice"`             |
| `poNumber`         | String  | Denormalised PO reference (indexed)         |
| `parsedData`       | Mixed   | Structured JSON extracted by Gemini         |
| `originalFilename` | String  | Original PDF filename                       |
| `createdAt`        | Date    | Auto-set by Mongoose timestamps             |

**Compound index**: `{ poNumber: 1, documentType: 1 }` for fast lookups.

**parsedData shape by document type:**

```
PO:      { poNumber, poDate, vendorName, items: [{ itemCode, description, quantity, unitBaseCost }] }
GRN:     { grnNumber, poNumber, grnDate, items: [{ itemCode, description, receivedQuantity, expectedQuantity }] }
Invoice: { invoiceNumber, poNumber, invoiceDate, items: [{ itemCode, description, quantity, rate }] }
```

### MatchResult (`src/models/MatchResult.js`)

Stores the computed three-way match outcome for each PO (one document per `poNumber`, upserted on every upload).

| Field             | Type   | Description                                                             |
|-------------------|--------|-------------------------------------------------------------------------|
| `poNumber`        | String | Unique key (indexed)                                                    |
| `status`          | String | `insufficient_documents` \| `matched` \| `partially_matched` \| `mismatch` |
| `documents`       | Object | Summary of participating PO, GRN(s), Invoice(s) with their IDs         |
| `itemMatching`    | Array  | Per-PO-item breakdown (see below)                                       |
| `mismatchReasons` | Array  | Human-readable list of all rule violations                              |

---

## Gemini Parsing Service

**File**: `src/services/geminiService.js`

The service uses `gemini-2.0-flash` with `responseMimeType: "application/json"` and a `responseSchema` per document type. This forces Gemini to return well-typed, structured JSON rather than free-form text.

**Steps:**
1. Convert PDF `Buffer` → base64 string.
2. Build a `contents` array with the PDF as `inlineData` and a targeted prompt.
3. Call `genAI.models.generateContent()` with the schema.
4. Parse the JSON response and return the typed object.
5. Log the full parsed result to the console for debugging.

Each document type has its own schema (PO, GRN, Invoice) and prompt that instructs Gemini how to handle edge cases (e.g., missing `expectedQuantity` in GRN → use `receivedQuantity`).

---

## Item-Level Matching Logic

**File**: `src/services/matchEngine.js`

### The Item Code Problem

PO and GRN documents use **numeric item codes** (e.g., `"11423"`). Invoice documents use **alphanumeric vendor codes** (e.g., `"FG-P-F-0503"`). These codes cannot be directly compared.

### Alignment Algorithm (Invoice → PO)

For each invoice line item, the engine scores every PO item:

```
score = Jaro-Winkler(normalise(invoice.description), normalise(poItem.description))
priceCompatible = |invoice.rate - poItem.unitBaseCost| ≤ 0.05
```

**Selection rules:**
1. **Primary**: Pick the PO item with the highest `score > 0.75` that is also `priceCompatible`.
2. **Fallback**: If no price-compatible item exists, pick the highest `score > 0.85` regardless of price (and log a warning).
3. **No match**: If no item passes either threshold, flag `invoice_item_missing_in_po`.

All scores are printed to the console during matching for easy debugging.

### Normalisation

`textSimilarity.normalise()` applies:
- Lowercase
- Strip punctuation
- Remove stop-words (`the`, `a`, `and`, …)
- Remove unit tokens (`g`, `kg`, `pcs`, `pieces`, …)
- Alphabetically sort remaining tokens (neutralises word-order differences)

### Validation Rules

| # | Rule | Mismatch Reason |
|---|------|-----------------|
| 1 | All three document types must be present | `status: insufficient_documents` |
| 2 | Only one PO per `poNumber` | `duplicate_po` |
| 3 | Every GRN item must align with a PO item | `grn_item_missing_in_po:<code>` |
| 4 | Every Invoice item must align with a PO item | `invoice_item_missing_in_po:<code>` |
| 5 | Total GRN received qty ≤ PO ordered qty | `grn_qty_exceeds_po_qty:<code>` |
| 6 | Total invoiced qty ≤ PO ordered qty | `invoice_qty_exceeds_po_qty:<code>` |
| 7 | Total invoiced qty ≤ Total GRN received qty | `invoice_qty_exceeds_grn_qty:<code>` |
| 8 | Invoice date ≥ PO date | `invoice_date_before_po_date:<invoiceNumber>` |

### Status Determination

```
Any validation failure          → "mismatch"
All pass, all quantities match  → "matched"
All pass, some qty < PO qty     → "partially_matched"
Missing PO / GRN / Invoice      → "insufficient_documents"
```

---

## Out-of-Order Upload Handling

The match engine is **fully idempotent**:

- `runMatch(poNumber)` is called after **every** document upload.
- It always queries the database fresh, fetches all documents currently available, and recomputes the match from scratch.
- If only 1 or 2 documents are available, it saves `status: "insufficient_documents"` and waits.
- When the final document arrives, the next `runMatch` call will find all three and produce the correct final status.

This means uploading in any order (PO → GRN → Invoice, Invoice → PO → GRN, etc.) always converges to the same correct final state.

---

## API Endpoints

### POST `/api/documents/upload`

Upload a PDF document. The document is parsed by Gemini and stored. The match engine runs automatically.

**Request**: `multipart/form-data`

| Field          | Type   | Required | Description                          |
|----------------|--------|----------|--------------------------------------|
| `file`         | File   | ✅       | PDF file (max 20 MB)                 |
| `documentType` | String | ✅       | `"po"`, `"grn"`, or `"invoice"`      |

**Response 201:**
```json
{
  "success": true,
  "message": "Document uploaded and parsed successfully.",
  "document": {
    "id": "664abc...",
    "documentType": "po",
    "poNumber": "CI4PO05788",
    "parsedData": {
      "poNumber": "CI4PO05788",
      "poDate": "2026-03-17",
      "vendorName": "M/s AFP",
      "items": [
        {
          "itemCode": "11423",
          "description": "psm Cheesy Spicy Veg Momos 24.0 Pieces",
          "quantity": 50,
          "unitBaseCost": 220.762
        }
      ]
    },
    "originalFilename": "PO.pdf",
    "createdAt": "2026-06-11T07:00:00.000Z"
  }
}
```

**Error Responses:**
- `400` — missing file, invalid documentType, or non-PDF file
- `422` — Gemini could not extract a PO number from the document
- `500` — Gemini API or server error

---

### GET `/api/documents/:id`

Retrieve a previously uploaded and parsed document by its MongoDB ID.

**Response 200:**
```json
{
  "success": true,
  "document": {
    "id": "664abc...",
    "documentType": "grn",
    "poNumber": "CI4PO05788",
    "parsedData": { ... },
    "originalFilename": "GRN.pdf",
    "createdAt": "2026-06-11T07:05:00.000Z"
  }
}
```

**Error Responses:**
- `400` — invalid ID format
- `404` — document not found

---

### GET `/api/match/:poNumber`

Retrieve the current three-way match result for a PO number.

**Response 200:**
```json
{
  "success": true,
  "poNumber": "CI4PO05788",
  "status": "matched",
  "documents": {
    "po": {
      "id": "664abc...",
      "poDate": "2026-03-17",
      "vendorName": "M/s AFP",
      "createdAt": "2026-06-11T07:00:00.000Z"
    },
    "grns": [
      {
        "id": "664def...",
        "grnNumber": "CI4000020234",
        "grnDate": "2026-03-24",
        "createdAt": "2026-06-11T07:05:00.000Z"
      }
    ],
    "invoices": [
      {
        "id": "664ghi...",
        "invoiceNumber": "IN25MH2504251",
        "invoiceDate": "2026-03-24",
        "createdAt": "2026-06-11T07:10:00.000Z"
      }
    ]
  },
  "itemMatching": [
    {
      "poItemCode": "11423",
      "description": "psm Cheesy Spicy Veg Momos 24.0 Pieces",
      "poQuantity": 50,
      "totalReceivedQuantity": 50,
      "totalInvoicedQuantity": 50,
      "invoiceItemsMapped": [
        {
          "invoiceNumber": "IN25MH2504251",
          "invoiceItemCode": "FG-P-F-0503",
          "quantity": 50
        }
      ],
      "status": "matched"
    }
  ],
  "mismatchReasons": [],
  "updatedAt": "2026-06-11T07:10:05.000Z"
}
```

**Possible `status` values:**

| Status                   | Meaning                                                         |
|--------------------------|-----------------------------------------------------------------|
| `insufficient_documents` | One or more of PO / GRN / Invoice has not been uploaded yet    |
| `matched`                | All items fully match across all three documents               |
| `partially_matched`      | No violations, but some quantities are less than PO quantities |
| `mismatch`               | One or more validation rules failed (see `mismatchReasons`)    |

---

## Setup & Running Locally

### Prerequisites

- Node.js ≥ 18
- MongoDB running locally (or a MongoDB Atlas URI)
- A Google Gemini API key

### Steps

```bash
# 1. Clone the repository
cd c:/Users/jaypa/Projects/Assignment

# 2. Install dependencies
npm install

# 3. Create your .env file
copy .env.example .env
# Edit .env and set:
#   MONGODB_URI=mongodb://localhost:27017/three_way_match
#   GEMINI_API_KEY=your_actual_api_key

# 4. Start the server (development with auto-reload)
npm run dev

# 5. Server is now running at http://localhost:3000
```

### Import the Postman Collection

1. Open Postman → Import → File → select `postman_collection.json`
2. Set the `baseUrl` collection variable to `http://localhost:3000`
3. Upload PO, GRN, Invoice via the Upload requests
4. Copy the `poNumber` from any upload response
5. Set the `poNumber` collection variable and run "Get Match Result"

---

## Running the Test Script

The test script in `src/scratch/test_match.js` uploads the sample PDFs in **three different orders** and asserts the final match status is consistent:

- **Order 1**: PO → GRN → Invoice
- **Order 2**: Invoice → GRN → PO
- **Order 3**: GRN → Invoice → PO

```bash
# Make sure the server is running first
npm run dev

# In a separate terminal
node src/scratch/test_match.js
```

To test strict order-isolation, clear the database between runs:
```bash
mongosh three_way_match --eval "db.documents.deleteMany({}); db.matchresults.deleteMany({});"
```

---

## Assumptions & Design Decisions

| Decision | Rationale |
|---|---|
| **Gemini `responseSchema` (structured output)** | Forces Gemini to return valid, typed JSON every time — no regex scraping of free-text responses |
| **Item code mapping via description + price** | PO/GRN use numeric codes, Invoices use vendor codes; direct code matching is impossible. Jaro-Winkler on normalised descriptions + price delta ≤ 0.05 is deterministic and debuggable |
| **Idempotent match engine** | Called on every upload; always recomputes from DB state. This makes out-of-order uploads trivially safe — no special queuing or ordering logic needed |
| **Memory storage for uploads** | PDF bytes are never written to disk — passed directly to Gemini. Reduces I/O and avoids leftover files |
| **`partially_matched` status** | Preserves the distinction between "something is wrong" (mismatch) and "we're still waiting for more shipments/invoices" (partially_matched) |
| **Multiple GRNs and Invoices per PO** | The engine aggregates quantities across all GRNs and Invoices for a PO, enabling partial deliveries and split invoicing |
| **Price tolerance of ≤ 0.05** | Accounts for floating-point rounding differences in PDF extraction. Items priced identically in both documents will always match |

---

## Tradeoffs

- **No Queue/Message Broker**: Currently, parsing and matching happen synchronously within the request lifecycle. In a high-throughput production environment, PDF parsing should be offloaded to a background worker (e.g., BullMQ) to avoid blocking the HTTP thread or timing out on large PDFs.
- **In-Memory Uploads (`multer.memoryStorage()`)**: This keeps disk clean and removes the need for a temp file cleanup mechanism, but it would crash the Node process if many large PDFs (e.g. 100MB+) were uploaded simultaneously.
- **Hardcoded Prompts & Models**: The Gemini prompt and model (`gemini-3.1-flash`) are hardcoded. A better architecture would abstract the LLM provider so that changes in prompt strategy or switching to another LLM could be done via configuration.

---

## What I Would Improve With More Time

1. **OCR Pre-processing Fallback**: If Gemini struggles with scanned, low-quality PDFs, I would add a traditional OCR step (like Tesseract or Google Cloud Vision) before sending the raw text to the LLM.
2. **Webhooks / Async Polling**: Instead of returning the match result instantly (which requires the client to poll or guess when parsing finishes), I would implement a Webhook or WebSockets to notify the client when a document has finished processing and matching.
3. **Fuzzy Searching Improvements**: Replace the custom Jaro-Winkler normalisation logic with a dedicated vector database or embedding-based similarity search to make item matching virtually foolproof against varying vendor abbreviations.
4. **Authentication and RBAC**: Secure the API endpoints so only authorized systems (like an ERP) can upload documents or query match results.
5. **Unit and E2E Tests**: Add a test suite (Jest/Mocha) to automatically verify edge cases like floating-point price mismatches, missing items, and duplicate uploads without relying on manual Postman checks.

---

## Example Outputs

### Sample Parsed JSON (PO)
```json
{
  "poNumber": "CI4PO05788",
  "poDate": "2026-03-17",
  "vendorName": "M/s AFP",
  "items": [
    {
      "itemCode": "11423",
      "description": "Cheesy Spicy Veg Momos 24.0 Pieces",
      "quantity": 50,
      "unitBaseCost": 220.76
    }
  ]
}
```

### Sample Match Result
```json
{
  "success": true,
  "poNumber": "CI4PO05788",
  "status": "partially_matched",
  "documents": {
    "po": {
      "id": "6a2a6e3d...",
      "poDate": "2026-03-17"
    },
    "grns": [...],
    "invoices": [...]
  },
  "itemMatching": [
    {
      "poItemCode": "18003",
      "description": "Meatigo Chicken Curry Cut Skinless Frozen 450.0 g",
      "poQuantity": 120,
      "totalReceivedQuantity": 30,
      "totalInvoicedQuantity": 30,
      "invoiceItemsMapped": [
        {
          "invoiceNumber": "IN25MH2504251",
          "invoiceItemCode": "FG-M-F-0620",
          "quantity": 30
        }
      ],
      "status": "partially_matched"
    }
  ],
  "mismatchReasons": []
}
```
