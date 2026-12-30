import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  redirects() {
    return Promise.resolve(
      [
        { source: '/admin/revenue', destination: '/admin/finance' },
        { source: '/admin/revenue/bookings', destination: '/admin/finance/bookings' },
        { source: '/admin/settlements', destination: '/admin/finance/settlements' },
        { source: '/admin/commission', destination: '/admin/finance/commission' },
        {
          source: '/admin/commission/:lodgeId',
          destination: '/admin/finance/commission/accounts/:lodgeId',
        },
        { source: '/admin/payments', destination: '/admin/finance/transactions/collections' },
        { source: '/admin/payments/refunds', destination: '/admin/finance/refunds' },
        { source: '/admin/payments/attempts', destination: '/admin/finance/transactions/attempts' },
        {
          source: '/admin/payments/razorpay',
          destination: '/admin/finance/transactions/collections?method=ONLINE',
        },
        {
          source: '/admin/payments/pay-at-lodge',
          destination: '/admin/finance/transactions/collections?method=PAY_AT_LODGE',
        },
      ].map((route) => ({ ...route, permanent: true })),
    );
  },
  headers() {
    return Promise.resolve([
      {
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Content-Security-Policy-Report-Only',
            value:
              "default-src 'self'; connect-src 'self' http: https: ws: wss:; img-src 'self' data: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
          },
        ],
        source: '/(.*)',
      },
    ]);
  },
  reactStrictMode: true,
  transpilePackages: ['@tuljai/shared', '@tuljai/types', '@tuljai/utils'],
};

export default nextConfig;
