import { Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthenticatedUser } from '@tuljai/types';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { FinancialQueryDto } from './dto/financial-query.dto';
import { FinanceTrashService } from './finance-trash.service';

@Controller('admin/finance/trash')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class FinanceTrashController {
  public constructor(private readonly trash: FinanceTrashService) {}

  @Get()
  public list(@CurrentUser() user: AuthenticatedUser, @Query() query: FinancialQueryDto) {
    return this.trash.list(user, query);
  }

  @Post(':id/restore')
  public restore(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.trash.restore(id, user);
  }
}
