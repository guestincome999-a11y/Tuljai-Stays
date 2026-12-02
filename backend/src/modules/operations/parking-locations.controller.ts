import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { ParkingLocationDto } from './dto/parking-location.dto';
import { ParkingLocationsService } from './parking-locations.service';

@Controller('parking-locations')
export class ParkingLocationsController {
  constructor(private readonly parking: ParkingLocationsService) {}

  @Get()
  listPublic() {
    return this.parking.listActive();
  }
}

@Controller('admin/festival-operations/parking')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminParkingLocationsController {
  constructor(private readonly parking: ParkingLocationsService) {}

  @Get()
  listAll() {
    return this.parking.listAll();
  }

  @Post()
  create(@Body() dto: ParkingLocationDto) {
    return this.parking.create(dto);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ParkingLocationDto) {
    return this.parking.update(id, dto);
  }

  @Delete(':id')
  deactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.parking.deactivate(id);
  }
}
