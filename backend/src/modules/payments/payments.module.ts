import { Module } from '@nestjs/common';

import { BookingsModule } from '../bookings/bookings.module';
import { LodgesModule } from '../lodges/lodges.module';
import { NotificationsModule } from '../notifications/notifications.module';

import { FinanceAdminController } from './finance-admin.controller';
import { FinanceAdminService } from './finance-admin.service';
import { PaymentAttemptsAdminController } from './payment-attempts-admin.controller';
import { PaymentAttemptsAdminService } from './payment-attempts-admin.service';
import { PaymentNotificationsService } from './payment-notifications.service';
import { PaymentRecoverySchedulerService } from './payment-recovery-scheduler.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentProvidersModule } from './providers/providers.module';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';

@Module({
  imports: [BookingsModule, NotificationsModule, PaymentProvidersModule, LodgesModule],
  controllers: [
    FinanceAdminController,
    PaymentAttemptsAdminController,
    PaymentsController,
    RefundsController,
  ],
  providers: [
    FinanceAdminService,
    PaymentAttemptsAdminService,
    RefundsService,
    PaymentsService,
    PaymentNotificationsService,
    PaymentRecoverySchedulerService,
  ],
  exports: [PaymentsService, PaymentNotificationsService, PaymentProvidersModule],
})
export class PaymentsModule {}
