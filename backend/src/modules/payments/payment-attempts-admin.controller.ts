import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import type {
  AdminPaymentAttemptActionResult,
  AdminPaymentAttemptDetail,
  AdminPaymentAttemptsPage,
  AuthenticatedUser,
} from '@tuljai/types';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import {
  KeepAttemptPendingDto,
  MarkAttemptFailedDto,
  MarkAttemptPaidDto,
} from './dto/payment-attempt.dto';
import { ATTEMPT_STATUSES, PaymentAttemptsAdminService } from './payment-attempts-admin.service';

function toPage(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '1', 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10_000) : 1;
}

function toPageSize(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '20', 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 50) : 20;
}

@Controller('admin/finance/payment-attempts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class PaymentAttemptsAdminController {
  public constructor(private readonly attempts: PaymentAttemptsAdminService) {}

  @Get()
  public list(
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<AdminPaymentAttemptsPage> {
    return this.attempts.list({
      page: toPage(page),
      pageSize: toPageSize(pageSize),
      search: search?.trim().slice(0, 80) || undefined,
      status: ATTEMPT_STATUSES.find((value) => value === status),
    });
  }

  @Get(':id')
  public detail(@Param('id', ParseUUIDPipe) id: string): Promise<AdminPaymentAttemptDetail> {
    return this.attempts.detail(id);
  }

  @Post(':id/mark-paid')
  public markPaid(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: MarkAttemptPaidDto,
  ): Promise<AdminPaymentAttemptActionResult> {
    return this.attempts.markPaid(id, user, body);
  }

  @Post(':id/mark-failed')
  public markFailed(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: MarkAttemptFailedDto,
  ): Promise<AdminPaymentAttemptActionResult> {
    return this.attempts.markFailed(id, user, body);
  }

  @Post(':id/keep-pending')
  public keepPending(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: KeepAttemptPendingDto,
  ): Promise<AdminPaymentAttemptActionResult> {
    return this.attempts.keepPending(id, user, body);
  }
}
