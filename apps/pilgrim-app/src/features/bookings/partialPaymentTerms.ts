import type { PaymentConfiguration } from '@tuljai/types';

export const partialPaymentHeading = 'Partial Booking Advance — Non-Refundable Policy';

// Mirror the initial server policy for offline access to Terms & Conditions.
export function partialPaymentTerms(configuration?: PaymentConfiguration | null) {
  return (
    configuration?.paymentPolicyText.trim() ||
    'The booking advance paid to confirm your reservation is non-refundable. In case of cancellation by the pilgrim, the advance amount will not be refunded. The remaining booking balance is payable directly at the lodge upon arrival.'
  );
}
