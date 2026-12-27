export type SettlementBankAccountType = 'SAVINGS' | 'CURRENT' | 'OTHER';
export type ManualSettlementMethod = 'BANK_TRANSFER' | 'UPI';
export type SettlementStatus = 'PENDING' | 'PROCESSING' | 'PAID' | 'FAILED' | 'REVERSED';

export interface SettlementAccount {
  revision: string;
  updatedAt: string;
  bank: {
    accountHolderName: string;
    bankName: string;
    accountLast4: string;
    ifsc: string;
    accountType: SettlementBankAccountType;
  } | null;
  upiId: string | null;
  hasProcessingPayout: boolean;
}

export interface UpdateSettlementAccount {
  revision: string | null;
  bank?: {
    accountHolderName: string;
    bankName: string;
    ifsc: string;
    accountType: SettlementBankAccountType;
    accountNumber?: string;
    confirmAccountNumber?: string;
  };
  upiId?: string;
}

export interface OwnerSettlementContext {
  lodgeName: string;
  ownerName: string | null;
  account: SettlementAccount | null;
  totalPayable: string;
  previouslySettled: string;
  outstanding: string;
  requiresReview: boolean;
  automaticPayoutAvailable: false;
}

export interface RecordOwnerSettlement {
  amount: number;
  paymentMethod: ManualSettlementMethod;
  reference: string;
  notes?: string;
  idempotencyKey: string;
  accountRevision: string;
  settlementDate: string;
  transferConfirmed: true;
}

export interface RevenueSettlementDestination {
  status: SettlementStatus;
  bankName: string | null;
  accountLast4: string | null;
  maskedUpiId: string | null;
  providerPayoutId: string | null;
}
