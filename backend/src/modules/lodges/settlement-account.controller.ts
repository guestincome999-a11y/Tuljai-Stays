import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser, OwnerSettlementContext } from '@tuljai/types';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { LodgeCommissionFinanceService } from './commission-finance.service';
import {
  RevealSettlementAccountDto,
  UpdateSettlementAccountDto,
} from './dto/settlement-account.dto';
import { SettlementAccountService } from './settlement-account.service';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class SettlementAccountController {
  public constructor(
    private readonly accounts: SettlementAccountService,
    private readonly finance: LodgeCommissionFinanceService,
  ) {}

  @Roles('OWNER')
  @Get('owner/settlement-account')
  @Header('Cache-Control', 'no-store')
  public async ownerAccount(@CurrentUser() user: AuthenticatedUser) {
    return { account: await this.accounts.getOwnerAccount(this.ownerId(user)) };
  }

  @Roles('OWNER')
  @Patch('owner/settlement-account')
  @Header('Cache-Control', 'no-store')
  public saveOwnerAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateSettlementAccountDto,
  ) {
    return this.accounts.updateOwnerAccount(this.ownerId(user), dto);
  }

  @Roles('OWNER')
  @Post('owner/settlement-account/reveal')
  @Header('Cache-Control', 'no-store')
  public revealOwnerAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RevealSettlementAccountDto,
  ) {
    return this.accounts.revealAccountNumber(this.ownerId(user), dto.accountRevision);
  }

  private ownerId(user: AuthenticatedUser) {
    if (!user.roles.includes('OWNER')) throw new ForbiddenException('Owner access is required.');
    return user.id;
  }

  @Roles('ADMIN')
  @Get('admin/lodges/:id/settlement-account')
  @Header('Cache-Control', 'no-store')
  public async adminAccount(
    @Param('id', ParseUUIDPipe) lodgeId: string,
  ): Promise<OwnerSettlementContext> {
    const [destination, { revenue, requiresReview }] = await Promise.all([
      this.accounts.adminAccount(lodgeId),
      this.finance.revenueSettlementPosition(lodgeId),
    ]);
    const previouslySettled = revenue.revenueSettled;
    const outstanding = revenue.balancePayable;
    return {
      ...destination,
      totalPayable: new Prisma.Decimal(previouslySettled).add(outstanding).toFixed(2),
      previouslySettled,
      outstanding,
      requiresReview,
      automaticPayoutAvailable: false,
    };
  }

  @Roles('ADMIN')
  @Post('admin/lodges/:id/settlement-account/reveal')
  @Header('Cache-Control', 'no-store')
  public revealAdminAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) lodgeId: string,
    @Body() dto: RevealSettlementAccountDto,
  ) {
    return this.accounts.revealAccountNumber(user.id, dto.accountRevision, lodgeId);
  }

  @Roles('ADMIN')
  @Post('admin/lodges/:id/settlement-account/remind')
  public remindOwner(@Param('id', ParseUUIDPipe) lodgeId: string) {
    return this.accounts.remindOwner(lodgeId);
  }
}
