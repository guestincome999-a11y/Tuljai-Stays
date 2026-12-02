import { Injectable, NotFoundException } from '@nestjs/common';
import { ParkingStatus } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { RealtimeEventsService } from '../realtime/realtime-events.service';

import type { ParkingLocationDto } from './dto/parking-location.dto';

@Injectable()
export class ParkingLocationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeEventsService,
  ) {}

  listActive() {
    return this.prisma.parkingLocation.findMany({
      where: { isActive: true },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    });
  }

  listAll() {
    return this.prisma.parkingLocation.findMany({
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    });
  }

  create(dto: ParkingLocationDto) {
    return this.prisma.parkingLocation.create({ data: this.toData(dto) }).then((row) => {
      this.publish();
      return row;
    });
  }

  async update(id: string, dto: ParkingLocationDto) {
    const exists = await this.prisma.parkingLocation.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Parking location not found');
    const row = await this.prisma.parkingLocation.update({ where: { id }, data: this.toData(dto) });
    this.publish();
    return row;
  }

  async deactivate(id: string) {
    const exists = await this.prisma.parkingLocation.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Parking location not found');
    const row = await this.prisma.parkingLocation.update({
      where: { id },
      data: { isActive: false },
    });
    this.publish();
    return row;
  }

  private publish() {
    this.realtime.publishToRole('PILGRIM', 'festival:updated', { parkingLocations: true });
  }

  private toData(dto: ParkingLocationDto) {
    return {
      address: dto.address?.trim() || null,
      description: dto.description?.trim() || null,
      displayOrder: dto.displayOrder,
      googleMapsLink: dto.googleMapsLink.trim(),
      isActive: dto.isActive,
      isFestivalSpecific: dto.isFestivalSpecific,
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
      name: dto.name.trim(),
      status: dto.status as ParkingStatus,
      type: dto.type?.trim() || 'PUBLIC',
    };
  }
}
