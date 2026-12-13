# Heron Grants

Multi-tenant grant application, PDF extraction, workflow, peer review, and disbursement platform built with Node.js, TypeScript, Express, MySQL 8, Redis, MinIO (S3), Mailpit, Nginx, and React.

## Architecture Overview

- **Reverse Proxy (`nginx`)**: Single entry point on port `8080` (`http://localhost:8080`), round-robin load-balancing `/api/*`, `/healthz`, and `/readyz` across `api1` and `api2` (identifying each via `X-Served-By`), SSE-friendly (`proxy_buffering off` on `/api/events`), and serving the React frontend (`web`).
- **API Nodes (`api1`, `api2`)**: Stateless Express TypeScript containers running idempotent MySQL migrations on startup via a MySQL advisory lock (`GET_LOCK`).
- **Background Worker (`worker`)**: BullMQ worker processing PDF extraction (`extract-application`), transactional emails (`send-email` -> Mailpit), HMAC-SHA256 webhooks (`deliver-webhook`), and streaming CSV exports (`export-csv` -> MinIO S3).
- **Infrastructure**: MySQL 8 (`mysql`), Redis 7 (`redis`), MinIO + bucket initializer (`minio`, `minio-init`), Mailpit SMTP + web UI (`mailpit`).

---

## Setup & Startup (Docker Only)

All commands run via Docker Compose with no host Node or `make` required. `.env` edits are optional—`docker-compose.yml` has working defaults out of the box (you can optionally inspect `.env.example`).

1. **Build and start the full stack:**

```bash
docker compose up -d --build
```

2. **Wait for services to become healthy:**

```bash
docker compose ps
```

3. **Run the idempotent database seed (2 organisations, all roles, applicants, rounds, rules, applications in every state, and API keys):**

```bash
docker compose exec -T api1 npm run seed
```

> Copy the **API keys** printed in the `seed` output for Org 1 and Org 2 if you plan to call `/api/v1/*` directly (you can also generate new keys anytime in the Admin UI under **API Keys**).

4. **Load 200,000 applications into Organisation 1 (scale test):**

```bash
docker compose exec -T api1 npm run seed:large
```

5. **Run the automated test suite inside Docker:**

```bash
docker compose exec -T api1 npm test
```

---

## Service URLs & Endpoints

- **Web Application**: http://localhost:8080
- **Health / Readiness**: http://localhost:8080/healthz and http://localhost:8080/readyz
- **OpenAPI / Swagger UI**: http://localhost:8080/api/docs (raw spec at `backend/openapi.yaml` and http://localhost:8080/api/openapi.yaml)
- **Mailpit Web UI (captured emails)**: http://localhost:8025
- **MinIO Console**: http://localhost:9001 (`minioadmin` / `minioadmin`)

---

## Demo User Logins

All seeded users share the demo password: `Password123!`

| Organisation | Role | Email | Timezone | Notes |
| --- | --- | --- | --- | --- |
| Heron Foundation (Org 1) | Admin | `admin@heron.org` | `Europe/London` | Full admin, IBAN reveal, rules, reports, audit, API keys |
| Heron Foundation (Org 1) | Officer | `officer@heron.org` | `Europe/London` | Upload PDFs, correct values, write-only IBAN, eligibility |
| Heron Foundation (Org 1) | Reviewer | `reviewer1@heron.org` | `Europe/London` | Has conflict on *Meadowside Wetland Conservation* |
| Heron Foundation (Org 1) | Reviewer | `reviewer2@heron.org` | `Europe/London` | Can claim & submit reviews |
| Atlantic Civic Trust (Org 2) | Admin | `admin@atlantic.org` | `America/New_York` | Isolated second tenant |
| Atlantic Civic Trust (Org 2) | Officer | `officer@atlantic.org` | `America/New_York` | Isolated second tenant |
| Atlantic Civic Trust (Org 2) | Reviewer | `reviewer@atlantic.org` | `America/New_York` | Isolated second tenant |

---

## Useful Verification Commands

**Confirm round-robin load balancing across `api1` and `api2`:**

```bash
for i in 1 2 3 4; do curl -s -D - http://localhost:8080/healthz -o /dev/null | grep -i x-served-by; done
```

**Call Public API v1 (replace `<KEY>` with the Org 1 key printed by `seed`):**

```bash
curl -H "Authorization: Bearer <KEY>" http://localhost:8080/api/v1/applications
```

---

## Notes & Design Decisions

1. **Specification Source (`docs/BRIEF.md`)**: No separate brief document or pre-existing sample PDFs were included in the starter directory, so the assignment prompt specification was saved verbatim/summarised in `docs/BRIEF.md` and five representative PDFs were generated into `samples/` (`backend/scripts/generateSamples.ts`) covering clean layouts, repeated headers/footers, wrapped titles, two-column lines, next-line values, odd dates, missing fields, and blank pages.
2. **What was prioritised**:
   - Strict multi-tenant isolation (`TenantDb` enforces `org_id` across every table and rejects unscoped queries), AES-256-GCM IBAN encryption with role-gated audited Admin reads, integer minor-unit money (`BIGINT`) and `Decimal.js` half-up score rounding, transactional round-budget row locking (`FOR UPDATE`), keyset cursor pagination + composite indexes for 200k-row performance, streaming S3 CSV export via `PassThrough` + `@aws-sdk/lib-storage`, and Redis-backed SSE + presence + BullMQ queues across `api1`/`api2`/`worker`.
3. **What was left out / simplified**:
   - No OCR for scanned image-only PDFs (per constraint, blank/non-text PDFs fail cleanly with `"no text found"`).
   - Fixed-window 1-minute Redis rate limiter (`60 req/min` per API key, configurable via `PUBLIC_API_RATE_LIMIT_PER_MIN`, returning HTTP `429` with `Retry-After`) was chosen over token-bucket for predictable reset semantics and zero Lua complexity.
   - Users are scoped globally by unique email (`uq_users_email`) so login requires only email + password without an organisation slug.
4. **PDF Extraction Layouts Supported & Not Supported**:
   - **Supported**: Digital text PDFs with inline `Label: value` / `Label - value`, two-column / side-by-side fields on one line (via coordinate x-gap detection in `pdfjs-dist`), value on the line immediately following a label, wrapped multi-line project titles/applicant names, repeated headers/footers across multi-page documents, `£`/`$`/`€`/`GBP` amounts with spaces/commas/decimals, ISO / month-name / ordinal / day-first `dd/mm/yyyy` dates (day-first ambiguous dates receive lower confidence), explicit duration (`months`/`mths`/`years`) or computed from start+end dates, and contact-labelled email prioritization.
   - **Not supported**: Scanned raster PDFs (no OCR), arbitrary multi-paragraph narrative forms without field labels, and rotated vertical tables.
5. **Verification Scope (Ubuntu 24.04 Docker & Host)**:
   - **Full Docker Compose Verification (Ubuntu 24.04 CI)**: Verified via `.github/workflows/docker-verify.yml` on `ubuntu-24.04` running `docker compose up -d --build` with zero `.env` edits across all 9 services (`nginx`, `api1`, `api2`, `worker`, `web`, `mysql`, `redis`, `minio`, `mailpit`), `/readyz` readiness, Nginx round-robin `X-Served-By` (`api1`/`api2`), `docker compose exec -T api1 npm test` (8 files / 31 tests), `npm run seed`, live E2E workflow (cross-tenant `404`, worker PDF extraction, MinIO presigned PDF/CSV downloads, Mailpit email delivery, optimistic locking `409`, round budget refusal `409`, late-submission admin gate, and Redis `429` with `Retry-After`), and `npm run seed:large` loading 200,000 Org 1 applications in ~27s with MySQL `EXPLAIN` confirming `idx_apps_org_received_id` (~6ms keyset list query).
   - **Host Checks**: Backend `tsc` / `vitest` and frontend TypeScript + Vite production build passed locally on Windows (where Docker/WSL is absent), alongside an interactive visual UI check on a local preview server (`Swagger UI` and live `/api` flows were verified inside the Ubuntu 24.04 Docker stack).
