import { type ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { FastifyRequest } from 'fastify';
import { isObservable, lastValueFrom } from 'rxjs';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  private readonly checkoutLogger = new Logger(JwtAuthGuard.name);

  public override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const path = request.routeOptions?.url;
    const checkout = path?.includes('/payments/prepaid/') || path?.endsWith('/bookings/lock');
    const started = performance.now();
    const key = request.headers['idempotency-key'];
    const correlationId =
      typeof key === 'string' && /^[a-zA-Z0-9_-]{16,128}$/.test(key) ? key : undefined;
    try {
      const result = await super.canActivate(context);
      return isObservable(result) ? lastValueFrom(result) : result;
    } finally {
      if (checkout)
        this.checkoutLogger.log(
          JSON.stringify({
            operation: 'checkout_authentication',
            correlationId,
            durationMs: Math.round(performance.now() - started),
          }),
        );
    }
  }
}
