# Checkout reliability and release notes

## Production findings

- Four warm-path `prepaid_hold` samples in Render on 26 December took **10.526–15.286 s** inside the application handler. Hold acquisition took **1.941–4.029 s**. The order stage took **6.320–11.393 s**. The Razorpay POST adjacent to the 6.320 s order stage took **286 ms**. The previous order stage included repeated pricing and availability queries, two interactive transactions, and several order-idempotency writes. Its duration measured application and database work as well as gateway time.
- Render runs one Free instance in Oregon with `/api/health` configured. The connected Supabase database is in Singapore. Sequential database round trips are consistent with the observed latency. The available CPU and memory samples showed headroom. The evidence supports application and database work as the source of the observed warm-path delay. A sleeping Free service can add separate wake-up latency. [Render Free services](https://render.com/docs/free)
- The read-only Supabase preflight found **zero live holds**, **one expired hold still marked payment-protected**, **five unresolved payment attempts**, and the original one-intent-per-lock index. The app used mode-specific hold keys, waited for release before switching, and restored previous payments before checkout. The backend counted protected holds past expiry, ran gateway reconciliation inside `createPrepaidHold`, and rejected fresh holds when it found a protected or booking-first pending attempt.

## Checkout and reconciliation

| Step                | Previous flow                                                                                  | Updated flow                                                                                                                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open checkout       | Restore pending payment, check availability and price, then prepare an order in the background | Render the cached lodge and booking summary and load payment settings and room quotes independently. A single quote per room provides both availability and price.                                                                                                   |
| Change payment mode | Change the hold key, await release, and acquire again                                          | Update the selected method and displayed amount locally. The next checkout request reuses the valid reservation for the same stay.                                                                                                                                   |
| Tap Pay             | Depending on the route, wait for preflight or a previous attempt                               | Claim or reuse inventory, create or reuse the selected order, freeze validated guest details, and open Razorpay. The server prices the stay. A changed amount is displayed for review before opening payment.                                                        |
| Resolve payment     | Status requests reconciled against Razorpay in the request                                     | SDK callbacks show provisional feedback immediately. Confirmation validates the stored order, callback signature, captured status, currency, and amount. Status requests read verified local state. Webhooks and the recovery scheduler handle independent recovery. |
| Confirm or refund   | Financial state was coupled to the single order on the hold                                    | An order retains its mode, amount, currency, policy, configuration, and attempt identifiers. The first eligible capture consumes the reservation. A second capture or a capture that cannot be allocated enters the existing refund workflow.                        |

Both mobile routes use the existing `POST /bookings/lock`, `POST /bookings`, `POST /payments/prepaid/hold`, `POST /payments/prepaid/prepare`, and `POST /payments/prepaid/confirm` contracts. The prepare request can identify its exact order. Previous payments are accessible from the explicit status action using `GET /payments/pending-reference` and `GET /payments/orders/:orderId/status`. The signed webhook remains `POST /payments/razorpay/webhook`. Pay at Lodge keeps owner approval and writes its notification to the existing delivery queue. Partial booking retains the advance, balance, cancellation policy, and commission set-off snapshot. [Razorpay webhook handling](https://razorpay.com/docs/webhooks)

## Inventory and payment lifetime

- The checkout reserves one room, the quantity supported by the current booking contract. A pilgrim has at most one active checkout. Same-lodge, same-room-type and same-date requests reuse it. A new selection replaces the old reservation in the same transaction if inventory is available. A failed replacement leaves the original valid reservation intact.
- A hold uses the configured booking TTL, with a five-minute default. A successfully bound prepaid order can extend it to the configured prepaid TTL, measured from the hold's creation, with a fifteen-minute default. The original clock applies through mode changes and failed or abandoned gateway attempts. Expired reservations stop counting immediately and the sweeper marks them expired. Preparing a payment protects the hold from explicit release until its scheduled expiry.
- When an older client has an unpaid booking-first reservation for overlapping dates, a new checkout for that room type expires the provisional booking and records the transition. The payment intent stays available for verification. A late capture cannot take a live hold from the new checkout.
- Late captures can use the original reservation or revalidate capacity under the room-type lock after expiry. If another checkout with the same stay has taken over, the room is unavailable, or the original booking was already consumed or cancelled, the gateway payment is routed through the existing verified allocation or refund policy. The winning booking keeps ownership of its lock. A verified gateway outcome determines whether a payment has failed.
- Callback and webhook processing use the persisted order and the same atomic booking commit. The order, payment, booking source lock, webhook event, refund collection, and ledger constraints protect against duplicate processing. Refund reconciliation remains asynchronous.

## Database migration

`backend/prisma/migrations/20261226120000_checkout_attempts/migration.sql` runs in one transaction. It adds order snapshots and verification metadata to `payment_intents`, adds the internal `checkout_requests` request-key table, and replaces the legacy unique lock-code index on `payment_intents` with per-attempt keys. It adds the partial unique active-hold constraint and an index for active room-type inventory. It backfills existing order terms from the matching legacy hold and closes duplicate or already-expired holds while retaining financial records. It adds the `acquire_checkout_hold` and `bind_checkout_order` functions and updates `commit_prepaid_booking`. The checkout functions use invoker privileges and are restricted to the backend database role.

## Changed areas

- `backend/prisma` contains the schema and migration. `backend/src/modules/bookings` contains hold acquisition, availability, booking and delivery changes.
- `backend/src/modules/payments` contains order snapshots, callback, webhook, recovery and refund changes. Auth and settings modules contain timing and configuration read changes.
- `apps/pilgrim-app/src/v2` and `apps/pilgrim-app/src/pilgrim-ui` contain both checkout routes. Shared payment state, API calls, and configuration caching live under `apps/pilgrim-app/src/features/bookings` and `apps/pilgrim-app/src/settings`.
- Backend and pilgrim regression suites cover checkout preparation, recovery, expiry, races and financial transitions. Admin and owner client contracts remain compatible.

<details>
<summary>Changed file paths</summary>

- `apps/pilgrim-app/scripts/payment-preparation.test.mjs`
- `apps/pilgrim-app/scripts/payment-resolution.test.mjs`
- `apps/pilgrim-app/src/auth/secure-token-store.ts`
- `apps/pilgrim-app/src/features/bookings/api/bookings-api.ts`
- `apps/pilgrim-app/src/features/bookings/payment-outcome.ts`
- `apps/pilgrim-app/src/features/bookings/useCheckoutRequest.ts`
- `apps/pilgrim-app/src/features/bookings/usePaymentResolution.ts`
- `apps/pilgrim-app/src/features/bookings/useReadyPayment.ts`
- `apps/pilgrim-app/src/features/bookings/useStayPrice.ts`
- `apps/pilgrim-app/src/pilgrim-ui/PilgrimAppProvider.tsx`
- `apps/pilgrim-app/src/pilgrim-ui/screens/PilgrimCheckoutScreen.tsx`
- `apps/pilgrim-app/src/pilgrim-ui/useRoomAvailability.ts`
- `apps/pilgrim-app/src/settings/usePaymentConfiguration.ts`
- `apps/pilgrim-app/src/v2/core/booking.ts`
- `apps/pilgrim-app/src/v2/core/razorpay.ts`
- `apps/pilgrim-app/src/v2/core/useAvailability.ts`
- `apps/pilgrim-app/src/v2/core/usePrepaidHold.ts`
- `apps/pilgrim-app/src/v2/features/booking/BookingScreen.tsx`
- `backend/prisma/migrations/20261226120000_checkout_attempts/migration.sql`
- `backend/prisma/schema.prisma`
- `backend/scripts/booking-integration.test.mjs`
- `backend/scripts/dynamic-payments.test.mjs`
- `backend/scripts/payment-regression.test.mjs`
- `backend/scripts/strict-payment-recovery.test.mjs`
- `backend/src/modules/auth/guards/jwt-auth.guard.ts`
- `backend/src/modules/auth/strategies/jwt-auth.strategy.ts`
- `backend/src/modules/bookings/booking-availability.service.ts`
- `backend/src/modules/bookings/booking-delivery.service.ts`
- `backend/src/modules/bookings/booking-locks.service.ts`
- `backend/src/modules/bookings/bookings.controller.ts`
- `backend/src/modules/bookings/bookings.service.ts`
- `backend/src/modules/bookings/dto/booking.dto.ts`
- `backend/src/modules/notifications/notification-events.service.ts`
- `backend/src/modules/payments/payment-attempts-admin.service.ts`
- `backend/src/modules/payments/payment-provider.ts`
- `backend/src/modules/payments/payment-recovery-scheduler.service.ts`
- `backend/src/modules/payments/payments.controller.ts`
- `backend/src/modules/payments/payments.service.ts`
- `backend/src/modules/payments/providers/razorpay.provider.ts`
- `backend/src/modules/payments/refunds.service.ts`
- `backend/src/modules/settings/payment-configuration.ts`
- `backend/src/modules/settings/settings.service.ts`
- `docs/checkout-reliability.md`

</details>

## Measure after rollout

Filter Render application logs by `checkout_authentication`, `checkout_inventory`, `checkout_hold_transaction`, `checkout_order_preparation`, `razorpay_order_creation`, `checkout_order_saved`, `checkout_preparation`, and `checkout_payment_status`. The mobile `checkout_screen_opened` correlation ID prefixes the request key sent with checkout. Join the request logs by `correlationId` and pivot to `orderId` for gateway, callback, payment verification, booking confirmation and reconciliation. Compare the Razorpay POST duration with the encompassing order-preparation and checkout durations. Keep warm and post-idle data separate. Measure screen commit and mode-switch latency on a physical device. The local database and mocked gateway results do not establish production p95.

## Verification results

| Check           | Result                                                                                                                                                                                                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prisma          | Schema validation, local `migrate deploy`, and `migrate status` passed.                                                                                                                                                                                                                                    |
| Backend         | Typecheck, lint and build passed. The final full suite passed 331 tests. The one test gated by a separate database variable passed in the dedicated PostgreSQL cash-collection run. The 154 focused checkout checks also passed. An initial owner finance timeout cleared on the isolated and full reruns. |
| Pilgrim         | Typecheck, lint, Android JavaScript export, and 24 focused checkout tests passed. The full suite reported 59 passes and 10 failures. The same 10 failures reproduced on unmodified `main` in booking actions, catalogue and session coverage.                                                              |
| Admin and owner | Admin typecheck, production build and nine tests passed. Owner typecheck and 51 tests passed.                                                                                                                                                                                                              |

Local service-stage measurements with PostgreSQL and a mocked Razorpay provider were **132 ms p95** across 25 successful preparations and **198 ms p95** across 11 local payment-status reads. The mode-switch integration completed its sequence in **139 ms**. These runs did not include production network traffic, a real Razorpay payment, or physical-device rendering. Production checkout p95, status p95, and both device targets still need measurement during staging and rollout.

## Deployment

1. Verify the migration and payment flows on a staging Supabase database with the existing Render settings and Razorpay test credentials. Confirm the Render runtime role can call the checkout functions and that the signed payment and refund webhooks point to that backend.
2. Deploy the backend with the existing Render build, migration and health check commands. The configured build runs `npm run db:deploy`. Use the configured Prisma connection for migrations. Avoid manually replaying this migration in the Supabase SQL editor. Verify it appears in Prisma migration history. [Prisma with Supabase](https://supabase.com/docs/guides/database/prisma)
3. Test the last-room case with two pilgrim accounts. Exercise all three modes, callback and webhook ordering, retry, cancellation and a refund in Razorpay test mode. Check the booking, QR, notification, advance, lodge balance and settlement records before releasing the client.
4. Publish the pilgrim JavaScript update to a preview channel first. Promote a verified update to production for compatible builds on the existing runtime. `appVersion` currently resolves to `0.2.3`. A compatible installed build with Razorpay already included can apply the Expo update. A build on an incompatible runtime or without updates enabled needs a replacement APK. [Expo runtime compatibility](https://docs.expo.dev/eas-update/runtime-versions/)
5. After shared holds have collected multiple attempts, rollback must retain a backend version and schema that support them. Production rollout and Expo publication are pending.
