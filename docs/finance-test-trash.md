# Confirmed test finance records in Trash

The owner requested reversible removal of only the test records causing the finance alerts, and explicitly chose to keep the other bookings. The selected scope is fourteen bookings and one old unallocated test payout for the affected lodge. The other twenty-three lodge bookings are outside this archive.

`finance_trash` records the original source IDs, reason, archive time and prior booking deletion state. Bookings use the existing soft-delete field so active booking lists omit them. Original payment collections, refunds, commission receipts, journal entries and the payout record are retained. No charge, refund or bank transfer is initiated.

The booking finance view and the active payout view exclude current Trash items. Owner/admin balances, receivable counts and settlement validation use those same sources. Commission-paid totals include allocations for active bookings, so a mixed historical receipt is not deleted or treated as fully active. Fully reversed commission charges are not falsely classified as current rule drift. Genuine source inconsistencies outside Trash continue to block settlement.

Admins can open **Trash** from the revenue ledger, view the archived records, and restore a record to active totals. Restore is authorized, audited, serialized with other financial writers and safe to retry. There is no permanent-delete operation. Restoring an unallocated historical payout may correctly reintroduce its reconciliation alert.

The operational archive script requires explicit lodge, booking and payout IDs on its database connection. It rejects active checked-in/pending stays, outstanding commission charges and payouts with linked allocations. Archive records and soft deletes commit atomically and retries do not duplicate audit records. The script contains no live source IDs.

Verification against a restricted recovery snapshot produced **₹11.00 receivable across eight bookings**, active commission paid ₹500.00, and VERIFIED reconciliation after archiving the selected records. All non-target bookings were unchanged. Archive retries, denied owner access and restoration were checked. The local snapshot and archive plan are outside version control under `C:\Users\Admin\.codex\backups\Tuljai-Stays\20261220-test-finance-trash`.

The permanent ledger regression also checks that an unrelated active booking remains payable and can receive a legitimate settlement after the test archive, then verifies restoration and source-payment preservation. The owner binary does not need a rebuild: the existing installed app reads the corrected server balance.
