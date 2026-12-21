# Dynamic payment management

Finance now shows independent full-online, pay-at-lodge and partial-payment switches, partial advance settings, cancellation policy and audit history. Settings are versioned, validated by the server and enforced at checkout.

Partial checkout shows the advance, the remaining lodge balance and a Pay button. The Pilgrim app displays the configured advance policy in Terms & Conditions. The server verifies the policy version against the held order and records the policy source on the booking. Only older clients that submit an explicit checkbox response record acceptance. Voluntary pilgrim cancellations retain the advance in either flow.

Existing payment recovery, protected holds and atomic prepaid booking commits remain in place. Lodge collection records the remaining balance using the existing receipt and commission ledger. Finance monitoring excludes active finance-trash records.

The migration adds payment snapshots and replaces the existing atomic commit function in place. Existing online and pay-at-lodge settings are preserved; partial payments start disabled. Mobile clients require an initial updated app release; subsequent configuration changes refresh at startup, checkout, foreground and periodic polling.

The embedded PostgreSQL suite in `backend/scripts/dynamic-payments.test.mjs` covers payment modes, current and legacy checkout, partial captures, delayed recovery, cancellation and balance collection. The Pilgrim tests in `apps/pilgrim-app/scripts/booking-terms.test.mjs` check policy placement in both versions of Terms & Conditions, including admin-published terms.
