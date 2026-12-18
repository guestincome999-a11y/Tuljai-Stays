import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { safeDatabaseDiagnostics } from '../../shared/filters/database-diagnostics';
import { CommissionPaymentService } from '../lodges/commission-payment.service';

import { PaymentsService } from './payments.service';
import { RefundsService } from './refunds.service';

@Injectable()
export class PaymentRecoverySchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly logger = new Logger(PaymentRecoverySchedulerService.name);
  public constructor(
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
    private readonly commission: CommissionPaymentService,
  ) {}
  public onModuleInit(): void {
    // Every cycle reads the database even when idle, which counts toward Render bandwidth.
    // Webhooks and the app's own status checks reconcile immediately, so 30s is plenty here.
    const cycle = () => {
      if (this.running) return;
      this.running = true;
      void Promise.allSettled([
        this.payments.reconcilePending(),
        this.refunds.reconcilePending(),
        this.commission.reconcilePending(),
      ])
        .then((results) => {
          results.forEach((result, index) => {
            if (result.status === 'rejected')
              this.logger.error({
                operation: 'payment_recovery_cycle_failed',
                worker: ['payments', 'refunds', 'commission'][index],
                ...safeDatabaseDiagnostics(result.reason),
              });
          });
        })
        .finally(() => {
          this.running = false;
        });
    };
    this.timer = setInterval(cycle, 30_000);
    cycle();
  }
  public onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
