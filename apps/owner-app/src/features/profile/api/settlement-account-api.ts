import type { SettlementAccount, UpdateSettlementAccount } from '@tuljai/types';

import { apiClient } from '../../../api/client';

const path = '/owner/settlement-account';

export function getSettlementAccount() {
  return apiClient.get<{ account: SettlementAccount | null }>(path);
}

export function updateSettlementAccount(input: UpdateSettlementAccount) {
  return apiClient.patch<SettlementAccount>(path, input);
}

export function revealSettlementAccountNumber(accountRevision: string) {
  return apiClient.post<{ accountNumber: string }>(`${path}/reveal`, { accountRevision });
}
