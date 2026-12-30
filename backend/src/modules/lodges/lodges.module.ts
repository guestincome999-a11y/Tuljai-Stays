import { Module } from '@nestjs/common';

import { BookingAvailabilityModule } from '../bookings/booking-availability.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentProvidersModule } from '../payments/providers/providers.module';
import { RealtimeModule } from '../realtime/realtime.module';


import { AdminFinanceWorkspaceController } from './admin-finance-workspace.controller';
import { AdminFinanceWorkspaceService } from './admin-finance-workspace.service';
import { LodgeCommissionFinanceController } from './commission-finance.controller';
import { LodgeCommissionFinanceService } from './commission-finance.service';
import { CommissionPaymentService } from './commission-payment.service';
import { LodgeCommissionController } from './commission.controller';
import { LodgeCommissionService } from './commission.service';
import { FinanceTrashController } from './finance-trash.controller';
import { FinanceTrashService } from './finance-trash.service';
import { LodgeAccessService } from './lodge-access.service';
import { LodgesController } from './lodges.controller';
import { LodgesService } from './lodges.service';
import { OwnerFinanceController } from './owner-finance.controller';
import { OwnerFinanceService } from './owner-finance.service';
import { SettlementAccountController } from './settlement-account.controller';
import { SettlementAccountService } from './settlement-account.service';

@Module({
  imports: [BookingAvailabilityModule, NotificationsModule, RealtimeModule, PaymentProvidersModule],
  controllers: [
    AdminFinanceWorkspaceController,
    FinanceTrashController,
    LodgesController,
    LodgeCommissionController,
    LodgeCommissionFinanceController,
    OwnerFinanceController,
    SettlementAccountController,
  ],
  providers: [
    AdminFinanceWorkspaceService,
    FinanceTrashService,
    CommissionPaymentService,
    OwnerFinanceService,
    SettlementAccountService,
    LodgesService,
    LodgeAccessService,
    LodgeCommissionService,
    LodgeCommissionFinanceService,
  ],
  exports: [
    CommissionPaymentService,
    LodgesService,
    LodgeAccessService,
    LodgeCommissionService,
    LodgeCommissionFinanceService,
  ],
})
export class LodgesModule {}
