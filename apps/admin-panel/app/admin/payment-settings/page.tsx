'use client';

import { PaymentManagement } from '../../../src/components/finance/PaymentManagement';
import { PermissionGate } from '../../../src/components/PermissionGate';

export default function PaymentSettingsPage() {
  return (
    <PermissionGate permission="settings.manage">
      <div className="page-stack">
        <h2>Payment Settings</h2>
        <PaymentManagement />
      </div>
    </PermissionGate>
  );
}
