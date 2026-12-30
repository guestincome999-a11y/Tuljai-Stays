import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';

import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { AdminFinanceWorkspaceService } from './admin-finance-workspace.service';
import { AdminFinanceQueryDto } from './dto/admin-finance-query.dto';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminFinanceWorkspaceController {
  public constructor(private readonly finance: AdminFinanceWorkspaceService) {}

  @Get('admin/finance/bookings')
  public bookings(@Query() query: AdminFinanceQueryDto) {
    return this.finance.bookings(query);
  }

  @Get('admin/finance/bookings/:id')
  public booking(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.booking(id);
  }

  @Get('admin/finance/journal')
  public journal(@Query() query: AdminFinanceQueryDto) {
    return this.finance.journal(query);
  }

  @Get('admin/finance/trend')
  public trend(@Query() query: AdminFinanceQueryDto) {
    return this.finance.trend(query);
  }

  @Get('admin/finance/owner-payouts')
  public payouts(@Query() query: AdminFinanceQueryDto) {
    return query.tab === 'COMPLETED'
      ? this.finance.completedPayouts(query)
      : this.finance.pendingPayouts(query);
  }

  @Get('admin/finance/owner-payouts/total')
  public payoutTotal() {
    return this.finance.payoutTotal();
  }
}
