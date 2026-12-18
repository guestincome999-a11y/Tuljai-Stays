# Strict Razorpay payment recovery

The backend owns the payment decision. A failed SDK callback describes one attempt; a timeout, missing webhook or elapsed hold does not authorize another payment.

## Root cause and replacement

Previously, failed gateway attempts could update a collection while leaving its intent pending. Foreground polling could stop at a failed callback, while the worker skipped recovery-required intents permanently. Hold expiry ignored unresolved payments. Admin bank-pending actions released inventory and the status endpoint described those transactions as expired.

Reconciliation now verifies the Razorpay order ID, amount, currency, amount paid, attempt count and all returned payment relationships. Missing attempts, contradictory states, timeout-related failures and API errors remain protected. Captured orders allocate the original reservation once. All conclusively failed attempts resolve immediately; a never-attempted order can expire after ten minutes only following a complete unpaid gateway check.

## Application states

| Application state | Persisted representation | Checkout |
| --- | --- | --- |
| CREATED | PENDING / GATEWAY_CREATED | Same unresolved obligation blocked |
| PENDING | PENDING | Blocked |
| AUTHORIZED | PENDING / GATEWAY_AUTHORIZED | Blocked; capture settings remain authoritative |
| SUCCESS | CONFIRMED | Existing booking lifecycle |
| FAILED | FAILED / GATEWAY_VERIFIED_UNPAID | Fresh checkout allowed |
| EXPIRED | EXPIRED / GATEWAY_VERIFIED_UNPAID | Fresh checkout allowed |
| RECONCILIATION_REQUIRED | RECOVERY_REQUIRED | Blocked and monitored |
| REFUNDED | REFUNDED | Fresh checkout allowed |

SUCCESS is not downgraded by stale or duplicate events. A failure decision and inventory release share one database transaction. Payment history remains intact. A new captured/authorized event received during a failed snapshot forces another check.

## Persistence, concurrency and late success

Migration `20261218090000_strict_payment_recovery` adds hold protection, expiring reconciliation leases, a durable webhook processing cursor, and REFUNDED to the existing status constraint. Prepared legacy unresolved holds are protected, and earlier unverified terminal attempts are rechecked. The migration is additive; no database reset is used.

The existing scheduler runs on startup and every 30 seconds. It resumes pending event references and unresolved intents, uses PostgreSQL claims and expiring leases across processes, and retains bounded backoff. Unresolved work survives app/server restarts. Definitive terminal states stop ordinary polling; the existing signed webhook endpoint remains active for late outcomes.

Room/date and payer locks serialize preparation of the same obligation. Protected inventory participates in availability even after its timestamp expires. Normal hold release and booking expiry cannot release unresolved payments. Admin actions use gateway reconciliation and cannot manually invent capture or release bank-pending funds.

Late captures retry the original reservation under the inventory lock and source-lock uniqueness. A reservation whose dates have passed, whose room is unavailable, or which would duplicate a newer confirmed replacement is recorded in the existing cancellation/refund ledger with a full refund. No untracked refund POST is used. Existing refund workers, audit records and durable notifications handle delivery and intervention.

Both checkout implementations retain payment references and restore them from the authenticated backend when local storage is stale or missing. Recovery is scoped to the selected lodge, room type and stay dates. Unrelated unresolved payments remain protected and saved without blocking a different stay. Foreground polling is bounded and resumes on app foreground. SDK failure stays pending until the backend explicitly returns `newCheckoutAllowed`. Verified failure, expiry or refund clears only the resolved local reference and releases the active checkout state. In-flight responses cannot overwrite newer orders.

## Verification and release

Required checks: backend and pilgrim typechecks/lint, focused payment/QR/app recovery tests, backend suite, disposable PostgreSQL booking/refund tests, Prisma validation, Expo configuration, and affected production builds. The new storage tests cover restart, empty/stale SecureStore, offline retention and stale cleanup races. PostgreSQL tests cover competing preparations, inventory protection, unlock after verified failure, late capture allocation, full refund queueing and the refunded status constraint.

The broad pilgrim suite has ten pre-existing failures reproduced against untouched origin/main (booking-list tests, catalogue/festival test harnesses and startup restoration). Record these separately from the focused payment checks; they are not silently skipped or changed by this fix.

## Android live acceptance record

Authorized device: Samsung SM-M426B, pilgrim app 0.2.3. Lodge: Maharashtra Seva Dharamshala, Seva Twin Room. Check-in 18 December 2026; checkout 19 December 2026. Hard total charge limit: INR 2. Listed base price was INR 1; verify the final quote and availability before payment. The user enters bank authentication privately on the phone.

After the new backend deployment and matching Expo update are verified:

1. Reopen the app and confirm the new update and live API are used.
2. Check lodge/room, dates, availability, guest/ID validation and final total.
3. Make one live booking within the authorized limit; record only order/payment/booking support references.
4. Verify capture, one booking and one receipt, confirmation, QR eligibility, My Bookings, owner/admin visibility and notifications where accessible.
5. Background and reopen the app; verify confirmed state persists and no stale payment lock remains.
6. Inspect both checkout implementations without making an additional charge. Use automated fixtures for bank/network/late-capture failures that cannot be forced safely on a live account.
7. Do not cancel a confirmed live booking until the user specifies whether they intend to keep it or cancel it after testing.

Do not describe this acceptance run as completed until its observed results are recorded. Deployment IDs, commit hash, final test totals and the device outcome belong in the delivery report.

## Device findings during live acceptance

The phone restored historical order `order_U73PzeCgT6Qk4X`; a backend check safely expired it as unpaid and displayed support reference `110091`, allowing a fresh checkout. The next account-wide recovery lookup selected another historical order (`order_TX3WHxtDZEubjR`, reference `110008`) requiring reconciliation. This exposed the need to scope recovery to the selected stay. The follow-up preserves that historical payment and its hold, while matching recovery to the requested lodge, room type and dates. Database and storage regressions cover both matching and unrelated obligations. No live charge was made during these observations.

## Completed live payment and pass-loading follow-up

The user completed a live INR 1 PhonePe payment. Booking TJS-2026-17467E was confirmed for Maharashtra Seva Dharamshala / Seva Twin Room, 18–19 December 2026, one adult. My Bookings displayed one matching confirmed stay; the detail screen showed Paid / Total paid INR 1 and the lodge contact details became available. Live availability decreased from 11 to 10 rooms. The user requested that this booking remain active; no cancellation or additional payment is authorized for this acceptance run.

Device testing exposed a separate pass-loading delay: the detail action awaited a full account/catalogue refresh before fetching QR metadata, and history enrichment repeated three lodge lookups for every historical booking. The pass follow-up fetches the selected booking QR directly, shares lodge lookups within each history request, keeps stable QR loading across unchanged booking snapshots, validates payload identity/state/expiry, and turns an 18-second hang into a retryable state. Explicit pass links retain their requested booking identity. Safe database diagnostics log only SQLSTATE/category and the failing recovery worker; raw SQL/guest/payment data remain excluded. The UI still requires backend-authorized QR metadata.

The follow-up passed 58 focused backend payment/QR tests and 29 app payment/QR/pass-loading tests, plus backend and pilgrim typechecks and builds. Final physical QR/restart results are recorded in the delivery artifact after deployment; a paid/confirmed booking alone is not recorded as a completed QR display test.

## Fast checkout and direct outcomes

The first live payment took 7,930 ms in callback confirmation, including a roughly 6-second sequential database transaction. The app painted its verification outcome on every successful SDK callback and a realtime hint could not bypass that wait. These were application delays, separate from the bank's payment processing time.

The review screen now completes guest validation, intent protection and recovery-reference persistence before enabling Pay. The enabled action opens the native SDK without a backend request or payment-button spinner. Changed guest inputs invalidate readiness immediately; preparations run serially so an older request cannot overwrite the final details. A verified never-attempted order can resume the same order after reopening; this does not permit a second order for a pending payment.

Migration `20261218160000_fast_prepaid_commit` commits inventory allocation, booking/guest/history, collection, intent, audit and confirmation jobs in one database call and returns the committed response in that call. It preserves the lodge/type inventory lock order, source-lock uniqueness, exact prepared guest snapshot, amount/currency/owner validation, late-capacity checks and rollback. The functions are invoker functions and execution is revoked from PUBLIC/anonymous/authenticated API roles. Guest ID ownership is checked during preparation; the commit accepts only that exact persisted snapshot.

Signed captured webhooks can take this direct commit path without another gateway read. Callback and worker paths use the same atomic operation. After commit the backend publishes `payment:resolved` only to the authenticated payer's user room. Both app realtime implementations consume it immediately, without polling or loading account history. Verified failure/expiry is published only after the authoritative gateway check and atomic release. A failed SDK callback alone never grants another checkout.

Normal SDK completion remains on the review view during its short confirmation request; the generic pending outcome is deferred for 1.5 seconds and is cancelled by a verified result. SDK failure/cancellation starts an immediate authoritative read. Genuine pending, authorized, unavailable or contradictory results keep their recovery screen and protected inventory. There is no artificial success or arbitrary success timer. Bank, network and webhook delivery latency still prevent an unconditional one-second guarantee; the repeated live test records actual timings in the delivery artifact.
