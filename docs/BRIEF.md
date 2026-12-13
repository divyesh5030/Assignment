# Heron Grants — Practical Specification

> Note: A separate brief file was not supplied in the starter workspace, so this document preserves the full functional and technical specification from the assignment prompt as the project's `docs/BRIEF.md`.

## Hard Constraints
- Every command in `README.md` runs in order on clean Ubuntu 24.04 with Docker Engine 27 + Compose v2 (no Node, no make on the host).
- At least two API containers (`api1`, `api2`) behind one entry point (`nginx`), plus one `worker` container.
- Liveness endpoint (`/healthz`) and readiness endpoint (`/readyz`, checking MySQL, Redis, and S3/MinIO storage) used by nginx and Compose healthchecks.
- Stack: Node.js + TypeScript + Express + MySQL 8 (backend); React + TypeScript (frontend); Redis.
- Compose services: `nginx`, `api1`, `api2`, `worker`, `web`, `mysql`, `redis`, `minio` (+ bucket init), `mailpit`.
- Storage via `@aws-sdk/client-s3` against MinIO. All config via env vars (`.env.example`; Compose works with no manual edits).
- PDF extraction runs locally (no external services/API keys, no OCR).
- Idempotent `seed` command: 2 organisations, each with Officer, Reviewer, Admin, applicants, funding rounds (one closed), review rules, and applications in every state including late and conflicts.
- `seed:large`: 200,000 applications into the first organisation in under 10 minutes via batched multi-row MySQL inserts reusing one stored PDF object.

## Core Functional Requirements

### Phase 1: Skeleton & Multi-Tenancy
- `nginx` round-robin to `api1`/`api2`, SSE-friendly (`proxy_buffering off`), `X-Served-By` header.
- Automatic idempotent migrations on API startup coordinated via a MySQL advisory lock (`GET_LOCK`).
- `/healthz` and `/readyz`.
- Config validation via `zod`.
- Auth: email + password (bcrypt), per-user IANA timezone, roles `Officer`, `Reviewer`, `Admin`.
- Multi-tenant guard: every domain table has `org_id`, and all queries pass through a caller-org-scoped helper.

### Phase 2: Core Data
- Applicants (`name`, `type`: `Charity` | `Social enterprise` | `Community group` | `School`, `iban`).
- IBAN encrypted at rest with AES-256-GCM (key from env). Officers can write IBAN but never read it back; only Admins can read it, and reading it is audited. Updating IBAN emails all Admins in the org and writes an audit row.
- Funding rounds (`name`, `budget`, `closing_date`, `closing_time`).
- Org settings (`timezone`, `currency`, `default_closing_time` defaulting to `17:00`).
- PDF upload (PDF only, `%PDF-` magic-byte check, max 10 MB) to S3/MinIO; creates application in `Submitted` and records `received_at` (UTC).

### Phase 3: PDF Extraction Worker
- Pipeline: fetch PDF -> extract text -> normalise -> find fields -> parse -> score confidence -> classify programme -> save -> publish realtime event.
- Extracted fields: `applicant_name`, `charity_number`, `project_title`, `amount_requested` (+ `currency`), `project_start_date`, `duration_months`, `contact_email`, `suggested_programme` (`Education`, `Health`, `Environment`, `Arts and culture`, `Community`, `Other`).
- Confidence `0` to `1` per field. Extracted and user-corrected values stored separately; worker never overwrites user corrections.
- Processing status per application: `queued`, `processing`, `done`, `failed` (with reason).
- Loose label dictionary, amounts (`£`, `$`, `€`, `GBP`, spaces, commas, decimals), dates (ISO, month-name formats, ordinal dates, day-first `dd/mm/yyyy` with lower confidence), duration (`18 months`, `18 mths`, `1.5 years`, `2 years`, or computed from start + end dates), wrapped titles, next-line values, two fields on one line, repeated headers/footers, multiple emails, blank page failure (`"no text found"`), missing = `null` with confidence `0`.

### Phase 4: Workflow, Rules, Reviews
- States: `Submitted`, `Eligibility`, `In review`, `Scored`, `Awarded`, `Declined` (final), `Disbursed` (final). Invalid transitions rejected; every transition audited and published.
- Officer picks up application (or Admin assigns Officer), sends to review or declines as ineligible with reason. Nobody can review an application they sent to review.
- Rules engine: ordered rules with conditions (`amount`, `programme`, `applicant_type`, `applicant`), operators (`equals`, `not_equals`, `greater_than`, `less_than`, `is_one_of`), `AND`/`OR` combination. Outcomes: require `1..4` reviews from group (`all_reviewers`, `all_admins`, `named_users`) with priority (`Low`, `Normal`, `High`, `Urgent`), or decline automatically with reason. First match wins; default 2 reviews from any Reviewers at Normal.
- Review places: `SELECT ... FOR UPDATE` claim; scores `Impact` (50%), `Feasibility` (30%), `Value for money` (20%) integers 0–10; weighted sum; final score = average rounded half up to 2 decimals without floating-point errors. Hidden peer reviews until own submission. When all required places submitted -> `Scored` + email sending Officer.
- Admin can reassign pending review.
- Conflicts of interest: reviewers maintain applicant conflict list; cannot view/review conflicted applications (hidden in lists, 403/404 on direct access). Conflict declared after reviewing (before `Awarded`/`Declined`) voids that review and creates a replacement place.
- Award (Admin): `amount <= requested`; transaction locks round row and verifies budget not exceeded. Decline with reason. Disburse with payment reference (Admin or RW API key); final.
- Closing: round closing date + closing time in org timezone converted to UTC. `received_at >= closing` is late; cannot send late apps to review unless Admin accepts with audited reason.

### Phase 5: List, Realtime, Optimistic Locking
- Filterable/sortable list with keyset/cursor pagination fast at 200k rows and late badge.
- Detail view: extracted/corrected values, presigned PDF URL, reviews (visibility rules), history.
- Live updates via SSE backed by Redis pub/sub across API containers; Redis TTL heartbeat presence.
- Optimistic locking via application `version` field returning `409` with current state on mismatch.

### Phase 6: Public API, Webhooks, Email
- API keys (Admin-created, shown once, stored hashed, `read` or `write`, revocable), accepted via `Authorization: Bearer ...` or `X-API-Key`.
- `GET /api/v1/applications`, `GET /api/v1/applications/:id`, `POST /api/v1/applications`, `POST /api/v1/applications/:id/payment`.
- Per-key Redis rate limit (60 req/min) returning `429` with `Retry-After`.
- `backend/openapi.yaml` served at `/api/docs`.
- Webhooks (`application.status_changed`, `application.awarded`, `application.disbursed`) delivered from worker with HMAC-SHA256 signature, exponential backoff retries, delivery log.
- Queued emails to Mailpit: review group notification, scored notification to sending Officer, IBAN change notification to Admins.

### Phase 7: Reports, Export, Audit
- Admin reports with date filters: round ranking (tied ranks shared), budget use per round by programme, average days received to decision, pending reviews per reviewer.
- Background CSV export streaming directly to S3 without buffering full dataset in memory.
- Admin audit history across applications, reviews, conflicts, rules, API keys, bank accounts (never plain IBAN; records `api_key_id` for public API calls).

### Phase 8: Frontend
- Role-aware React + TypeScript UI with all pages, loading/empty/error states, live SSE updates, presence, 409 conflict banner.

### Phase 9: Seed, Scale, Docs
- `seed`, `seed:large`, complete `README.md`.
