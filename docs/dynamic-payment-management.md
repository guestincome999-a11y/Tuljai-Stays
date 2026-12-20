# Dynamic payment management

Finance now shows independent full-online, pay-at-lodge and partial-payment switches, partial advance settings, cancellation policy and audit history. Settings are versioned, validated by the server and enforced at checkout.

Partial bookings preserve their accepted price and policy snapshot. Existing payment recovery, protected holds and atomic prepaid booking commits remain in place. Lodge collection records the remaining balance using the existing receipt and commission ledger. Finance monitoring excludes active finance-trash records.

The migration adds payment snapshots and replaces the existing atomic commit function in place. Existing online and pay-at-lodge settings are preserved; partial payments start disabled. Mobile clients require an initial updated app release; subsequent configuration changes refresh at startup, checkout, foreground and periodic polling.

Validation: backend suite 245 passed, 4 external-database tests skipped; admin 9 passed and production build passed; owner 51 passed; shared configuration synchronization 2 passed; all four application TypeScript checks passed. Pilgrim baseline has 10 existing failures in unrelated catalogue, booking-action, festival and startup tests; the payment-resolution suite retains its existing bounded recovery behavior. The new 13-test embedded PostgreSQL suite covers configuration combinations, policy consent, partial captures, delayed recovery, cancellation and balance collection.
