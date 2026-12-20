# Owner revenue, commission and availability release

Prepared 20 December 2026. The existing Owner Test app was updated in place and checked on the connected phone. Commission Deducted and Commission Pending have equal dimensions and aligned titles, amounts and dates. Production has not been migrated or deployed; the primary Owner app has not been replaced.

## Release source

Use `C:\Users\Admin\.codex\worktrees\owner-finance-live\Tuljai-Stays`, branch `codex/owner-finance-live-compatible-20261220`, based on deployed commit `dcce04f8496c4dfd64069217ff798e2fd765b4f9`.

The original D:\Tuljai-Stays branch is older than production and contains extensive existing work. It was used for the isolated phone prototype; do not deploy that tree. The candidate preserves live prepaid outcomes, payment recovery, commission checkout/reconciliation, masked bank references, finance exports, admin payment attempts, schema and migration history. Original-workspace changes were retained.

Render inspection selected the user-specified Tuljai Stays workspace. Service `srv-dcigat4ipgvc73913ip0` deploys main automatically and runs Prisma migrations during build. No production push, deploy, environment change or database mutation occurred.

## Behavior

- Revenue Receivable reflects previous settlements. Receivable Bookings counts only positive remaining positions; tapping either tile opens the corresponding paginated list with partial-settlement details. Settled bookings remain in history.
- Equal commission cards show deductions and total pending commission. Existing checkout remains supported: its collectible amount includes eligible unpaid lodge-collected commission, keeping online commission awaiting deduction separate.
- Admin aggregates, booking breakdowns and owner balances use the same journal-derived financial source. Details include receipts, commission, refunds, reversals, adjustments, payout references and journal entries.
- Date rows and bookings have separate pagination totals. Date exports do not repeat days per booking. Cancelled receipts do not inflate eligible owner revenue.
- Availability offers date/type dropdowns. Protected platform reservations open the correct read-only booking. Services and database guards prevent conflicting manual inventory changes while retaining legitimate check-in/out workflows.

## Migration and accounting

Migration: `backend/prisma/migrations/20261219120000_auditable_lodge_finance/migration.sql`.

It adds an immutable integer-paise journal, booking payout allocations, linked audited adjustments, shared financial view, source journaling, reconciliation, allocation/inventory guards and Data API restrictions. Schema, triggers and backfill commit atomically through explicit BEGIN/COMMIT. PostgreSQL transaction opt-in is documented in [Prisma migration guidance](https://www.prisma.io/blog/prisma-migrate-dx-primitives). The live Prisma schema remains unchanged; new structures use parameterized raw SQL.

Existing commission snapshots and verified payment/refund records remain authoritative. Eligible online receivable is receipts minus processed refunds and commission, plus commission already paid separately, minus payouts/debit adjustments, plus credits. Lodge-collected cash does not become a TJS payout. Cancellation reverses eligible commission; retained cancelled funds require review. Cancellation after payout produces a linked recovery position.

Historical payouts without booking evidence still reduce the lodge balance but trigger review. No booking allocations or cancellation-fee policies are invented. Source drift, missing references, excess refunds, over-allocation, recovery and retained cancelled funds also trigger review. Discrepancies block new settlements/commission orders; existing gateway reconciliation remains usable. Unverified owner amounts show Under review.

Server authorization restricts owners to their assigned lodge and corrections to admins. Financial writes and audits commit together. UUIDs make retries idempotent and reject conflicting payloads. Writers share a lodge advisory lock before booking locks. Direct Data API access is restricted; the Nest connection must retain intended backend/table-owner privileges.

## Verification

| Check | Result |
| --- | --- |
| Backend main suite | 231 passed, 4 skipped, 0 failed (235 tests) |
| Ledger and gateway focused suites | 54 passed |
| Native finance/refund integration | 41 passed, no skips/failures |
| Owner application tests | 51 passed |
| Admin application tests | 4 passed |
| Backend/owner/admin TypeScript and changed-source lint | Passed |
| Backend and admin production builds | Passed |
| Primary Owner native release build | Passed, 833 tasks, 2m 32s |
| Existing Owner Test | Updated in place and checked on phone |

The main suite skips native PostgreSQL groups without TEST_DATABASE_URL. Booking/payment checks passed separately; final native finance/refund tests cover concurrency, refunds, cancellation, idempotency, bank references, eligible exports and day pagination. Focused runs overlap the main suite. Historical migration fixtures retain existing accommodations for seed data and a repeated review-response migration; this is not a byte-for-byte historic-chain replay.

After the final atomicity change, the ledger suite passed all 23 tests and native finance/refund passed all 41. Logs are outside the repository in the parent owner-finance-live directory.

Actual HTTP checks against the compiled candidate and isolated native PostgreSQL verified owner/admin agreement: an earlier ₹400 payout leaves ₹2,300 across two receivable bookings (₹500/₹1,800). A ₹600 settlement with idempotent retry leaves ₹1,700 on one booking. Commission deducted/pending remains ₹300/₹150. Cross-lodge/admin access returns 403; protected-room writes return 409. Evidence: candidate `outputs/finance-device/api-verification.json` and `settlement-verification.json`.

Phone prototype checks covered login, receivable count/list/partial settlement, correct read-only booking navigation, date/type dropdowns and equal commission cards. Manual inventory add/remove used authenticated HTTP, with availability observed on the phone; both form mutations were not performed through UI. No real charge, bank transfer or refund occurred.

Phone evidence in D:\Tuljai-Stays\outputs\finance-device includes commission-tiles-final.png, commission-alignment-verification.json, receivable-after-settlement.png, availability-booking-002-readonly.png and manual-inventory-verification.json. Text bounds confirm matching title/amount/date positions; card dimensions were verified visually. No separate Finance Test package was installed.

## Promotion status

Final APK: `outputs/Tuljai-Stays-Owner-0.1.3-Release.apk` in both workspaces. Package com.tuljaistays.owner, version 0.1.3/code29, original release signing certificate, production Render API, no local HTTP test URL. Not installed against the old backend.

The installed Owner Test uses isolated local data. Final candidate compatibility/pagination changes passed API tests and production builds; primary-app acceptance against the deployed candidate is pending.

Authorize the live financial migration/deploy before promotion. Recheck upstream, backup and backend-role readiness, deploy compatible backend/admin, verify health and read-only reconciliation, then update primary in place without clearing its data. Remove only com.tuljaistays.owner.performance from user0 after primary acceptance. Other profiles/packages remain untouched.

Production-snapshot rehearsal, backup/role validation and live migration are pending. Backfill takes locks; production duration has not been measured. Legacy reconciliation requires authorized review rather than guessed repairs.
