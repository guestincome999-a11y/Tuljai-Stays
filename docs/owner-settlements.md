# Owner settlements

Lodge owners can add a bank account, a UPI ID, or both in **Account → Settlement Account**. The registered account belongs to the owner login. The admin popup uses the assigned payment recipient for the selected lodge. Where the lodge has a primary owner configured, that person must have an active owner assignment. With no configured primary, a single active owner assignment can receive settlements.

In **Finance → Owner Settlements** or **Revenue**, select the lodge and open **Record Owner Settlement**. Use its registered details to make the transfer, then enter the amount, date, transaction reference and any remarks. Confirm the transfer before recording it. The existing revenue ledger applies commission and allocates the settlement to eligible bookings. The owner receives an in-app notification when the settlement is recorded as paid.

## Deployment

1. Provision a random 32-byte key encoded as 64 hexadecimal characters in the backend secret `SETTLEMENT_ACCOUNT_ENCRYPTION_KEY`. All backend replicas must share the same active key. Keep a protected backup under the same access controls as the other backend secrets.
2. Apply `20261227120000_owner_settlement_accounts` using `npm run db:deploy`. Verify with `npm --workspace @tuljai/backend exec -- prisma migrate status`. For an empty database, the existing migrations `20260819090000_sync_online_payment_setting` and `20260821123000_add_review_owner_responses` have known bootstrap issues. The feature migration does not modify either migration.
3. Deploy the backend before the Admin Panel and Owner App. Use HTTPS for interactive sessions. Existing settlements keep their original values and may have incomplete destination information if it was unavailable when recorded.

Accounts and snapshots use AES-256-GCM with an authenticated context tied to the record. During rotation, add the old key to the backend-only `SETTLEMENT_ACCOUNT_PREVIOUS_KEYS` list on every replica before changing the active key. Historical snapshots remain encrypted with their original key, so keep the keys needed to read them. Account edits create a new revision. An admin whose dialog shows an older revision must refresh and reconcile the transfer destination before recording it. Reveal requests record the actor, lodge where applicable, account revision and timestamp.

## API

All paths are under `/api`.

| Method and path                                                  | Purpose                                                                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /owner/settlement-account`                                  | Read the authenticated owner's account with a masked bank number.                                                                      |
| `PATCH /owner/settlement-account`                                | Add or update bank or UPI details, using the current account revision.                                                                 |
| `POST /owner/settlement-account/reveal`                          | Reveal the authenticated owner's bank number and record access.                                                                        |
| `GET /admin/lodges/:id/settlement-account`                       | Load the registered recipient, eligible manual methods and current revenue balances.                                                   |
| `POST /admin/lodges/:id/settlement-account/reveal`               | Reveal and audit access to the registered bank number for the selected lodge.                                                          |
| `POST /admin/lodges/:id/settlement-account/remind`               | Send a deduplicated in-app reminder when the owner has no account.                                                                     |
| `POST /admin/lodges/:id/revenue/settlements`                     | Existing write route. Requires a confirmed transfer, manual method, transaction reference, date, account revision and idempotency key. |
| `GET /owner/lodges/:id/finance`                                  | Existing Revenue route. Adds paged settlement history via `settlementPage`.                                                            |
| `GET /owner/lodges/:id/finance/settlements/:settlementId`        | Existing receipt route. Includes status and the original masked destination.                                                           |
| `GET /owner/lodges/:id/finance/settlements/:settlementId/export` | Existing export route. Uses the recorded status and original masked destination.                                                       |
| `GET /admin/lodges/:id/commission/report`                        | Existing lodge finance report. Includes settlement status and history.                                                                 |

## Razorpay

This version supports manual bank and UPI transfers. Automatic payouts and genuine account verification are unavailable in the existing integration. The Owner App labels supplied accounts **Added**. The Admin Panel reports that automatic payouts are unavailable.

A future automatic flow requires an activated RazorpayX account, payout credentials on the backend, allowlisted server IPs, a supported source account and beneficiary fund accounts, payout idempotency and verified webhook reconciliation. A reversal of an already paid provider payout will require linked, compensating ledger entries. Genuine verification requires access to the relevant provider validation product and confirmation of its result. Customer payment credentials and payment receipts cannot confirm an owner payout. [RazorpayX Payouts](https://razorpay.com/docs/api/x/payouts) · [RazorpayX Account Validation](https://razorpay.com/docs/x/fund-account-validation/)

## Verification

- Prisma schema validation passed. Prisma applied the new migration on PostgreSQL after the test database was prepared around the two pre-existing bootstrap issues. Migration status reported up to date. The settlement suite also applied the migration with existing records and duplicate legacy references.
- Backend regression suite reported 337 passed and 2 skipped. The seven-test settlement HTTP and PostgreSQL suite passed after the final backend changes.
- The Admin Panel and Owner App suites passed all 60 tests. Workspace typecheck, affected workspace lint, the Nest and Next.js production builds, shared types build and Expo Android production export passed.
- Chrome with the running backend verified missing details and the reminder, owner bank and UPI entry, masked display and audited reveal, admin copying for account number, IFSC and UPI, partial bank and full UPI settlements, payable balance changes and owner history.
- Non-paid payout statuses were tested with database fixtures. Live RazorpayX payouts, genuine verification and native-device UI were outside the completed verification.

## Changed files

- `apps/admin-panel/app/admin/finance/page.tsx`
- `apps/admin-panel/app/admin/revenue/bookings/page.tsx`
- `apps/admin-panel/app/admin/revenue/page.tsx`
- `apps/admin-panel/src/api/admin-bi-api.ts`
- `apps/admin-panel/src/components/finance/LodgeRevenueLedger.tsx`
- `apps/admin-panel/src/components/finance/RevenueSettlementPanel.module.css`
- `apps/admin-panel/src/components/finance/RevenueSettlementPanel.tsx`
- `apps/admin-panel/src/components/finance/SettlementsView.tsx`
- `apps/admin-panel/src/hooks/useSettlementRefresh.ts`
- `apps/owner-app/app/(app)/_layout.tsx`
- `apps/owner-app/app/(app)/settlement-account.tsx`
- `apps/owner-app/src/features/profile/api/settlement-account-api.ts`
- `apps/owner-app/src/features/profile/screens/ProfileScreen.tsx`
- `apps/owner-app/src/features/profile/screens/SettlementAccountScreen.tsx`
- `apps/owner-app/src/features/reports/api/owner-finance-api.ts`
- `apps/owner-app/src/features/reports/screens/OwnerFinanceScreen.tsx`
- `apps/owner-app/src/owner-ui/translations.ts`
- `backend/.env.example`
- `backend/package.json`
- `backend/prisma/migrations/20261227120000_owner_settlement_accounts/migration.sql`
- `backend/prisma/schema.prisma`
- `backend/scripts/dynamic-payments.test.mjs`
- `backend/scripts/finance-database.test.mjs`
- `backend/scripts/finance-ledger.test.mjs`
- `backend/scripts/owner-settlements.test.mjs`
- `backend/scripts/refunds.test.mjs`
- `backend/scripts/settlement-test-fixture.mjs`
- `backend/src/modules/lodges/commission-finance.controller.ts`
- `backend/src/modules/lodges/commission-finance.service.ts`
- `backend/src/modules/lodges/dto/financial-query.dto.ts`
- `backend/src/modules/lodges/dto/revenue-settlement.dto.ts`
- `backend/src/modules/lodges/dto/settlement-account.dto.ts`
- `backend/src/modules/lodges/lodges.module.ts`
- `backend/src/modules/lodges/owner-finance.controller.ts`
- `backend/src/modules/lodges/owner-finance.service.ts`
- `backend/src/modules/lodges/settlement-account.controller.ts`
- `backend/src/modules/lodges/settlement-account.service.ts`
- `backend/src/modules/lodges/settlement-encryption.ts`
- `backend/src/modules/lodges/settlement-history.ts`
- `backend/src/modules/notifications/notifications.service.ts`
- `docs/owner-settlements.md`
- `packages/types/src/index.ts`
- `packages/types/src/operations.ts`
- `packages/types/src/owner-finance.ts`
- `packages/types/src/settlement-account.ts`
