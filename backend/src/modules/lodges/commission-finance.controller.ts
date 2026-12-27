import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedUser } from '@tuljai/types';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { LodgeCommissionFinanceService } from './commission-finance.service';
import { CreateCommissionSettlementDto } from './dto/commission-settlement.dto';
import { FinancialAdjustmentDto } from './dto/financial-adjustment.dto';
import { FinancialQueryDto } from './dto/financial-query.dto';
import { CreateRevenueSettlementDto } from './dto/revenue-settlement.dto';

@Controller()
export class LodgeCommissionFinanceController {
  public constructor(private readonly financeService: LodgeCommissionFinanceService) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'FINANCE_ADMIN')
  @Get('admin/finance/payment-monitoring')
  public paymentMonitoring(@Query() query: FinancialQueryDto) {
    return this.financeService.paymentMonitoring(query.page, query.limit);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/finance/bookings/:id/adjustments')
  public adjustment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FinancialAdjustmentDto,
  ) {
    return this.financeService.createAdjustment(id, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/finance/lodge-revenue')
  public financialBreakdown(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FinancialQueryDto,
  ) {
    return this.financeService.financialPage(query, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/lodges/commission/overview')
  public adminOverview() {
    return this.financeService.listOverview();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/lodges/:id/commission/report')
  @Header('Cache-Control', 'no-store')
  public adminReport(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) lodgeId: string,
  ) {
    return this.financeService.getReport(lodgeId, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Get('owner/lodges/:id/commission/report')
  @Header('Cache-Control', 'no-store')
  public ownerReport(@CurrentUser() user: AuthenticatedUser, @Param('id') lodgeId: string) {
    return this.financeService.getReport(lodgeId, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/lodges/:id/commission/settlements')
  public createSettlement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lodgeId: string,
    @Body() dto: CreateCommissionSettlementDto,
  ) {
    return this.financeService.createSettlement(lodgeId, dto, user.id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/lodges/:id/revenue/settlements')
  @Header('Cache-Control', 'no-store')
  public createRevenueSettlement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) lodgeId: string,
    @Body() dto: CreateRevenueSettlementDto,
  ) {
    return this.financeService.createRevenueSettlement(lodgeId, dto, user.id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('admin/commission/transactions/:ledgerId/void')
  public voidTransaction(
    @CurrentUser() user: AuthenticatedUser,
    @Param('ledgerId') ledgerId: string,
  ) {
    return this.financeService.voidTransaction(ledgerId, user.id);
  }
}
