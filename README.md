# CivicTrack — Backend API

Demo backend for the CivicTrack transparency platform: provinces, districts,
local levels (palikas), wards and former VDC areas across all of Nepal, with a
staff workspace (measurements, bills, documents, citizen questions, published
updates) for ward/municipality staff and a contractor workspace (progress
submissions, bill claims, payments, engineer queries) for contracted firms.

Built with Node.js + TypeScript + Express + SQLite (better-sqlite3).
The database seeds itself on first start from `src/seed-data.json`
(regenerate it from the frontend demo datasets with `npm run seed:export`,
which reads `../civictrack-frontend/src/data/*`, so that folder needs to sit
next to this one).

## Run

```bash
npm install
npm run dev     # tsx watch on http://127.0.0.1:4317
# or: npm start (tsx, no watch) · npm run build (tsc → dist/)
```

Environment: `PORT` (default 4317), `DB_PATH` (default `data/civictrack.db`),
`JWT_SECRET` (dev default — set a real secret outside local development).

To reset demo data: stop the server, delete `data/civictrack.db*`, start again.

## Demo accounts

All passwords are demo-only (`ward7demo`):

| Email | Name | Role |
| --- | --- | --- |
| `maharjan@palika.gov.np` | S. Maharjan | Ward Engineer, Suryabinayak Ward 7 |
| `rshrestha@palika.gov.np` | R. Shrestha | Ward Secretary, Suryabinayak Ward 7 |
| `accounts@palika.gov.np` | Accounts Section | Accounts |
| `kshrestha@shresthanirman.com.np` | K. Shrestha | Contractor, Shrestha Nirman Sewa Pvt. Ltd. |

## API summary

Public (no auth):

- `GET /api/health`
- `GET /api/provinces` · `GET /api/budget` (province allocations + national totals)
- `GET /api/palikas?province=&district=&q=`
- `GET /api/contracts?q=&province=&district=&palika=&ward=&sector=&status=&page=&pageSize=`
  → `{ data, total, page, pageSize, pageCount }`
- `GET /api/contracts/:id` — contract + payments
- `GET /api/explorer/featured-ward` — Ward 7 office + Suryabinayak wards
- `GET /api/explorer/former-vdc?q=` — former-VDC/area lookup

Auth:

- `POST /api/auth/login` `{ email, password }` → `{ token, user }` (JWT, 7 days)
- `GET /api/auth/me` (Bearer token)

Staff (Bearer token required):

- `GET /api/staff/dashboard?palika=&ward=` — KPIs + sign-off queue
- `GET /api/staff/contracts` — same envelope/filters as the public register
- `GET|POST /api/staff/published` · `POST /api/staff/publish` `{ contractId, type, note }`
- `GET|POST /api/staff/measurements` — POST computes the total from submitted items
- `GET /api/staff/bills` · `POST /api/staff/bills/:id/verify` `{ voucher, confirmed }`
  → moves the bill to Paid bills (net of 5% retention) and writes the audit entry
- `GET /api/staff/documents` · `PATCH /api/staff/documents/:id` `{ visibility }`
  → becoming PUBLIC writes a DOCUMENT entry to the published log
- `GET /api/staff/questions` · `POST /api/staff/questions/:id/reply` `{ reply }`
  → marks ANSWERED and writes a REPLY entry

Contractor (Bearer token required; only the signed-in firm's own data):

- `GET /api/contractor/dashboard` — KPIs + the "needs you today" queue
- `GET /api/contractor/contracts` — contracts awarded to the firm
- `POST /api/contractor/progress` `{ contractId, work, quantity }`
  → a submission that stays private until the ward engineer verifies it
- `GET /api/contractor/bills` · `POST /api/contractor/bills/rb-4/claim` `{ items, note }`
  → claims the measured bill; nothing is paid until the engineer verifies
- `GET /api/contractor/payments` — paid bills with voucher numbers + the open claim
- `GET /api/contractor/queries` · `POST /api/contractor/queries/:id/reply` `{ reply }`
- `GET /api/contractor/profile` — company details, PAN and documents

Dates use the demo BS calendar (`2082-02-14` = "today" in the seeded workspace).
The frontend (`civictrack-frontend`) talks to this API first and falls back to
its bundled demo datasets when the API is unreachable.
