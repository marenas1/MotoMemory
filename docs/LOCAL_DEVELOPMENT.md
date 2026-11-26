# Local Development

This document is the operator runbook for the current MotoMemory application:
live guest reads, a process-wide owner/read-only runtime boundary, private
Supabase PostgreSQL, and private Supabase Storage for the manual PDF.

## Confirmed tools

The project uses Node.js 20.9 or newer and npm. Manual ingestion also uses
Poppler and a local CPU Docling environment. Tesseract remains useful for the
separate legacy capability script.

Create the Docling environment with Python 3.13 and uv:

```bash
uv venv --python 3.13 ~/.local/share/motomemory/docling
uv pip install --python ~/.local/share/motomemory/docling/bin/python --index-strategy unsafe-best-match \
  --index https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple \
  'docling-slim[format-pdf,models-local,feat-ocr-rapidocr,cli]==2.153.0' \
  rtree scipy onnxruntime
```

Docling downloads its free local models on first use. The PDF is processed
locally. The environment lives outside the project tree; production ingestion hosts need
the same dependencies and local model files. `MOTOMEMORY_DOCLING_COMMAND`
and `MOTOMEMORY_DOCLING_PYTHON` can point to a different installation.
Check the required tools before an ingestion run:

```bash
node --version
npm --version
pdftoppm -v
tesseract --version
~/.local/share/motomemory/docling/bin/docling --version
```

## Environment variables

Copy the committed template into the ignored local file:

```bash
cp .env.example .env.local
```

| Variable | Exposure | Use |
| --- | --- | --- |
| `DATABASE_URL` | Server-only secret | Private Supabase PostgreSQL connection |
| `SUPABASE_PROJECT_URL` | Server-only configuration | Supabase Storage base URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only secret | Private Storage operations for the manual PDF |
| `SUPABASE_STORAGE_BUCKET` | Server-only configuration | Private manual bucket; normally `manuals` |
| `MOTOMEMORY_DOCLING_COMMAND` | Server-only optional | Docling CLI path; defaults to `~/.local/share/motomemory/docling/bin/docling` |
| `MOTOMEMORY_DOCLING_PYTHON` | Server-only optional | Python in the same Docling environment |
| `MOTOMEMORY_RUNTIME_MODE` | Server-only configuration | `owner` for local editing; `readonly` for deployments; missing or invalid means `readonly` |
| `MOTOMEMORY_TRUSTED_CLIENT_IP_HEADER` | Server-only deployment configuration | Header overwritten by the trusted production proxy |
| `MOTOMEMORY_PUBLIC_SEARCH_PER_MINUTE` | Server-only public policy | Search limit; default `60` per minute per IP |
| `MOTOMEMORY_PUBLIC_QUESTION_PER_MINUTE` | Server-only public policy | Retrieval-only question limit; default `10` per minute per IP |
| `MOTOMEMORY_PUBLIC_PDF_PER_MINUTE` | Server-only public policy | PDF/HEAD/range limit; default `120` per minute per IP |
| `MOTOMEMORY_PUBLIC_THROTTLE_SECONDS` | Server-only public policy | Public abuse cooldown; default `300` seconds |
| `MOTOMEMORY_PUBLIC_THROTTLE_AFTER_VIOLATIONS` | Server-only public policy | Violations before public cooldown; default `3` |
| `MOTOMEMORY_APP_ORIGIN` | Server-only deployment configuration | Canonical public origin for same-origin checks when a proxy changes the request host; otherwise optional |
| `MOTOMEMORY_CLIENT_IP_MODE` | Local-only configuration | Deterministic local mode; production must use trusted proxy mode |
| `MOTOMEMORY_TEST_CLIENT_IP` | Local/unit-only configuration | Deterministic test address when no proxy is present |
| `MOTOMEMORY_ANSWER_PROVIDER` | Server-only configuration | Keep `unavailable` until an answer provider is evaluated |

Never add `NEXT_PUBLIC_` to database, Storage, or runtime-mode values.
The browser must not connect directly to PostgreSQL or private Storage. The
application does not use Google OAuth, Supabase Auth, email delivery, or an
account mapping for owner access. Local owner authority comes from the server
process runtime mode, not from a browser flag or credential.

## Runtime modes

The runtime mode is resolved from the server environment only. It never reads
a request header, query parameter, cookie, or body. Use explicit owner mode
only on the private local editing process:

```env
MOTOMEMORY_RUNTIME_MODE=owner
```

Use `readonly` for a deployed instance, or omit the variable to get the same
safe default:

```env
MOTOMEMORY_RUNTIME_MODE=readonly
```

Malformed values also fail closed to `readonly`, and production forces
`readonly` even if `owner` is configured. The mutation routes resolve this
mode independently on every request before repository, Storage, or OCR work.
The local owner UI is the normal editable UI; the deployed UI is the same live
read surface with mutation controls disabled and an explanatory read-only
message.

## Database and Storage setup

Create a private Supabase project, copy its server-side PostgreSQL connection
string into `DATABASE_URL`, and configure the three Storage variables. Apply
the versioned migrations in order using the Supabase SQL Editor or Supabase
CLI:

```text
supabase/migrations/001_phase1_schema.sql
supabase/migrations/002_phase1_seed.sql
supabase/migrations/003_phase1_mileage_function.sql
supabase/migrations/004_phase2_manual_schema.sql
supabase/migrations/005_phase2_ocr_ingestion.sql
supabase/migrations/006_phase2_maintenance_facts.sql
supabase/migrations/007_phase3_maintenance_history.sql
supabase/migrations/008_phase4_identity_and_showcase.sql
supabase/migrations/009_phase4_public_rate_limits.sql
supabase/migrations/010_phase4_owner_login_rate_limits.sql
supabase/migrations/011_seed_acquisition_checkup.sql
supabase/migrations/012_fix_public_rate_limit_function.sql
supabase/migrations/013_docling_manual_schedule.sql
supabase/migrations/014_manual_time_intervals.sql
supabase/migrations/015_time_rule_compatibility.sql
supabase/migrations/016_checkpoint_rule_compatibility.sql
```

Migrations `001`–`007` contain the live motorcycle, manual, OCR, facts, and
history state. Migration `009` provides public-read abuse counters. Migration
`010` is retained history for an earlier owner-login design and is dormant.
Migration `011` seeds the owner-reported general checkup at 18,000 miles for
active maintenance items without existing service history.
Migration `013` adds structured table schedules and checkpoint data without
removing existing records.
Migration `014` adds month-only service intervals without inventing a mileage
interval.
Migrations `015` and `016` mark month-only and fixed-checkpoint rules for
schedule-aware readers while hiding them from older deployed readers that
cannot interpret them. They appear in the updated app and are absent from the
older deployment until that deployment is updated. Their compatibility flags
represent active rules even though their legacy status is `disabled`.
Migration `008` is retained history from an earlier identity/projection design;
its legacy tables are dormant and the current application does not consult
them. Do not delete, rewrite, reorder, or reset applied migrations on the
owner’s database.

Migration `004` creates the private manual bucket and manual metadata tables.
The service-role key is used only by the server-side Storage adapter. Browser
PDF access goes through `/api/manual/file`, which does not expose the Storage
object key.

## Run the application

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). With
`MOTOMEMORY_RUNTIME_MODE=owner`, `/`, `/maintenance`, `/history`, and `/manual`
are the editable local owner workspace without a login step. The dashboard
shows the next item, `/maintenance` shows the full upcoming outlook, and
`/history` contains completed service records. With `readonly`, the same routes
remain live reads and all mutations return a stable `403` read-only response.

## Trusted client IP and public limits

The local resolver uses a deterministic RFC 5737 test address unless production
or trusted-proxy mode is selected. Production must configure a proxy that
overwrites the configured header with exactly one normalized address. The app
rejects comma-separated chains and arbitrary alternate caller-selected headers.

Initial public limits are 60 searches, 10 retrieval-only questions, and 120
PDF/HEAD/range requests per 60 seconds per trusted client IP. Violations return
`429` with numeric `Retry-After`; sustained offenders receive the configured
cooldown. These are server policies and can be tuned later.

## Manual and OCR acceptance

Keep the real scanned PDF outside the repository, for example:

```text
/absolute/path/to/owner/67-page-gs750-manual.pdf
```

The following legacy Tesseract capability command exercises selected pages;
it is not the Docling ingestion workflow:

```bash
npm run manual:capability -- /absolute/path/to/owner/67-page-gs750-manual.pdf \
  --sample-pages 1,34,67
```

The full acceptance command exercises every page and writes only temporary
render/OCR files:

```bash
npm run manual:ocr:acceptance -- /absolute/path/to/owner/67-page-gs750-manual.pdf \
  --all-pages
```

The application supports one active PDF. It preserves the original PDF while
OCR runs, reports page-level failures, retains both PDF page indexes and
printed-page labels, rejects byte-for-byte duplicate uploads, and allows the
owner to retry incomplete pages. Record page count, SHA-256, failed pages,
searchable pages, extracted facts, and retrieval evaluation outside Git using
the [Phase 2 acceptance template](./PHASE_2_ACCEPTANCE_RECORD_TEMPLATE.md).

Use **Reprocess manual** in owner mode to convert existing pages with Docling.
Pages already processed by the current engine are retained on retry; pages
from the previous engine are converted. If replacement of an existing page
fails, its previous page and chunks remain available and the document reports
a failed processing attempt. Source PDF page 28 and 29 symbol crops are
enabled only for the GS750 manual used in the evaluation, identified by its
SHA-256. Other documents use Docling without that manual-specific rule.

Schedule checkpoints are fixed mileage/month pairs from the manual, not a
repeating distance interval. The original in-service date is not known, so the
application cannot calculate the month-based due date. It reports a mileage
checkpoint as due or overdue when applicable; otherwise the combined status is
unknown. It does not invent checkpoints beyond the end of the manual table.
Time-only replacement intervals can calculate a due date from a recorded
service date; their due dates remain unknown until a dated service is recorded.

## Validation commands

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
PLAYWRIGHT_PORT=3100 npm run test:e2e
npm run build
git diff --check
```

Playwright local-owner checks require `MOTOMEMORY_OWNER_E2E=1` and a test
server using `MOTOMEMORY_RUNTIME_MODE=owner`; this variable only enables the
destructive-test safety gate and is not authentication. Tests needing a connected
database or manual explicitly skip when those values are absent. A sandbox may prevent the browser server from
binding a loopback port with `listen EPERM`; report that limitation rather than
claiming connected acceptance.

## Operating boundary

- Keep the local owner process private because `owner` enables mutations.
- Deploy with `readonly`; production also forces this safe mode.
- Change `MOTOMEMORY_RUNTIME_MODE` and restart the process when switching
  between local editing and deployed read-only operation.
- Do not store database credentials, service-role keys, PDFs, OCR output, or
  Storage URLs in Git, browser storage, tickets, or logs.
