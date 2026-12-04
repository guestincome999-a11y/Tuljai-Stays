import { PaymentAttemptsView } from '../../../../src/components/finance/PaymentAttemptsView';
import { PermissionGate } from '../../../../src/components/PermissionGate';

export default function AdminPaymentAttemptsPage() {
  return (
    <PermissionGate permission="finance.view">
      <PaymentAttemptsView />
    </PermissionGate>
  );
}
