import type { PropsWithChildren } from 'react';

import { FinanceStyles } from '../../../src/components/finance/FinanceStyles';
import { PermissionGate } from '../../../src/components/PermissionGate';

export default function FinanceLayout({ children }: PropsWithChildren) {
  return (
    <PermissionGate permission="finance.view">
      <FinanceStyles />
      {children}
    </PermissionGate>
  );
}
