'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { PropsWithChildren } from 'react';

import styles from './FinanceWorkspace.module.css';

export function FinanceSubnav({
  children,
  label,
  items,
}: PropsWithChildren<{
  label: string;
  items: { href: string; label: string }[];
}>) {
  const pathname = usePathname();
  const active = items
    .filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return (
    <div className="fin-stack">
      <nav className={styles.tabs} aria-label={label}>
        {items.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={item === active ? 'page' : undefined}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
