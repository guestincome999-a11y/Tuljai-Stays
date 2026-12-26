import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedUser } from '@tuljai/types';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { BookingAvailabilityService } from './booking-availability.service';
import { BookingLocksService } from './booking-locks.service';
import { BookingsService } from './bookings.service';
import {
  AdminBookingsQueryDto,
  BookingAvailabilityQueryDto,
  CancelBookingDto,
  CollectPayAtLodgeDto,
  CreateBookingDto,
  CreateBookingLockDto,
  OwnerBookingsQueryDto,
  RejectBookingDto,
  UpdateBookingStatusDto,
} from './dto/booking.dto';
import {
  GenerateQrDto,
  LookupBookingQrDto,
  MarkIdVerifiedDto,
  QrScanLogQueryDto,
  RegisterQueryDto,
  ScanQrDto,
  UpdateRegisterNotesDto,
} from './dto/qr-register.dto';
import { GuestIdProofService } from './guest-id-proof.service';
import { GuestRegisterService } from './guest-register.service';
import { QrCheckinService } from './qr-checkin.service';

@Controller()
export class BookingsController {
  public constructor(
    private readonly availabilityService: BookingAvailabilityService,
    private readonly bookingLocksService: BookingLocksService,
    private readonly bookingsService: BookingsService,
    private readonly guestIdProofService: GuestIdProofService,
    private readonly guestRegisterService: GuestRegisterService,
    private readonly qrCheckinService: QrCheckinService,
  ) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'STAFF')
  @Post('owner/bookings/:id/collect-payment')
  public collectPayAtLodge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CollectPayAtLodgeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.collectPayAtLodge(id, dto.expectedAmount, user);
  }

  @UseGuards(JwtAuthGuard)
  @Post('bookings/lock')
  public createLock(
    @Body() dto: CreateBookingLockDto,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.bookingLocksService.createLock(dto, user, idempotencyKey);
  }

  @UseGuards(JwtAuthGuard)
  @Post('bookings/guest-id-proof')
  public async uploadGuestIdProof(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
  ) {
    const file = await request.file();
    if (!file) {
      throw new BadRequestException('Select an ID proof to upload');
    }

    return this.guestIdProofService.upload(file, user);
  }

  @UseGuards(JwtAuthGuard)
  @Post('bookings')
  public createBooking(@Body() dto: CreateBookingDto, @CurrentUser() user: AuthenticatedUser) {
    return this.bookingsService.createBooking(dto, user);
  }

  @UseGuards(JwtAuthGuard)
  @Get('bookings/my')
  public listMyBookings(@CurrentUser() user: AuthenticatedUser) {
    return this.bookingsService.listMyBookings(user);
  }

  @UseGuards(JwtAuthGuard)
  @Get('bookings/:id')
  public getBooking(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.bookingsService.getBookingById(id, user);
  }

  // Protected lodge-contact endpoint: the ONLY route that returns a lodge's
  // phone/WhatsApp details to a pilgrim. BookingsService verifies the
  // requester owns this booking and that it has reached a confirmed-or-later
  // status before returning anything — see getLodgeContactForBooking().
  @UseGuards(JwtAuthGuard)
  @Get('bookings/:id/lodge-contact')
  public getLodgeContact(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.bookingsService.getLodgeContactForBooking(id, user);
  }

  @UseGuards(JwtAuthGuard)
  @Get('bookings/:id/cancellation-preview')
  public cancellationPreview(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.cancellationPreview(id, user);
  }

  @UseGuards(JwtAuthGuard)
  @Post('bookings/:id/cancel')
  public cancelBooking(
    @Param('id') id: string,
    @Body() dto: CancelBookingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.cancelBooking(id, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/bookings/:id/cancel')
  public adminCancelBooking(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelBookingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.cancelBooking(id, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Post('bookings/:id/qr/generate')
  public generateQr(
    @Param('id') id: string,
    @Body() dto: GenerateQrDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.qrCheckinService.generateQr(id, dto, user);
  }

  @UseGuards(JwtAuthGuard)
  @Get('bookings/:id/qr')
  public getQrMetadata(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.qrCheckinService.getQrMetadata(id, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Get('owner/bookings')
  public listOwnerBookings(
    @Query() query: OwnerBookingsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.listOwnerBookings(query, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Post('owner/bookings/lookup-qr')
  public lookupBookingQr(@Body() dto: LookupBookingQrDto, @CurrentUser() user: AuthenticatedUser) {
    return this.qrCheckinService.lookupBookingQr(dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Get('owner/bookings/:id')
  public getOwnerBooking(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.bookingsService.getOwnerBookingSummary(id, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Get('owner/register')
  public listOwnerRegisters(
    @Query() query: RegisterQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.guestRegisterService.listOwnerRegisters(query, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Get('owner/register/:id')
  public getOwnerRegister(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.guestRegisterService.getRegister(id, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Patch('owner/register/:id/id-verified')
  public markRegisterIdVerified(
    @Param('id') id: string,
    @Body() dto: MarkIdVerifiedDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.guestRegisterService.markIdVerified(id, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Patch('owner/register/:id/notes')
  public updateRegisterNotes(
    @Param('id') id: string,
    @Body() dto: UpdateRegisterNotesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.guestRegisterService.updateNotes(id, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Post('owner/register/:id/checkout')
  public checkoutRegister(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.guestRegisterService.checkout(id, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Get('owner/bookings/:id/guest-id-proof')
  public async downloadOwnerGuestIdProof(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() reply: FastifyReply,
  ) {
    const proof = await this.guestIdProofService.downloadBookingProofForOwner(id, user);
    reply.header('Content-Type', proof.mimeType);
    reply.header('Content-Length', String(proof.contents.length));
    reply.header(
      'Content-Disposition',
      `inline; filename="${this.safeDownloadName(proof.originalName)}"`,
    );

    return reply.send(proof.contents);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Post('owner/bookings/:id/accept')
  public acceptBooking(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.bookingsService.acceptBooking(id, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Post('owner/bookings/:id/reject')
  public rejectBooking(
    @Param('id') id: string,
    @Body() dto: RejectBookingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.rejectBooking(id, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/bookings')
  public listAdminBookings(@Query() query: AdminBookingsQueryDto) {
    return this.bookingsService.listAdminBookings(query);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/bookings/:id/guest-id-proof')
  public async downloadAdminGuestIdProof(@Param('id') id: string, @Res() reply: FastifyReply) {
    const proof = await this.guestIdProofService.downloadBookingProofForAdmin(id);
    reply.header('Content-Type', proof.mimeType);
    reply.header('Content-Length', String(proof.contents.length));
    reply.header(
      'Content-Disposition',
      `inline; filename="${this.safeDownloadName(proof.originalName)}"`,
    );

    return reply.send(proof.contents);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/register')
  public listAdminRegisters(@Query() query: RegisterQueryDto) {
    return this.guestRegisterService.listAdminRegisters(query);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('admin/bookings/:id/status')
  public updateBookingStatus(
    @Param('id') id: string,
    @Body() dto: UpdateBookingStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.bookingsService.updateBookingStatus(id, dto, user);
  }

  @Get('lodges/:lodgeId/room-types/:roomTypeId/availability')
  public getAvailability(
    @Param('lodgeId') lodgeId: string,
    @Param('roomTypeId') roomTypeId: string,
    @Query() query: BookingAvailabilityQueryDto,
  ) {
    return this.availabilityService.getAvailability(
      lodgeId,
      roomTypeId,
      query.checkInDate,
      query.checkOutDate,
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Get('owner/qr-scans')
  public listOwnerQrScans(
    @Query() query: QrScanLogQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.qrCheckinService.listOwnerScanLogs(query, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN')
  @Post('qr/scan')
  public scanQr(
    @Body() dto: ScanQrDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
  ) {
    return this.qrCheckinService.scanQr(dto, user, {
      deviceId: dto.deviceId,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
    });
  }

  private safeDownloadName(fileName: string): string {
    return fileName.replace(/["\\\r\n]/gu, '_');
  }
}
