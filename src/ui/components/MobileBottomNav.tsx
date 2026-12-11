'use client';

import Link from 'next/link';
import { CalendarIcon, GlobeIcon, ScissorsIcon, UsersIcon } from '@/ui/components/Icons';

export interface MobileBottomNavProps {
  readonly activeRoute: 'admin' | 'reception' | 'barber';
  readonly locale?: 'es' | 'en';
}

/**
 * Role-isolated PWA mobile bottom bar (WCAG 2.2 AA 44px touch targets).
 * Never exposes owner/admin routes to barbers or receptionists.
 */
export function MobileBottomNav({ activeRoute, locale = 'es' }: MobileBottomNavProps) {
  const isEs = locale === 'es';
  const roleItem =
    activeRoute === 'admin'
      ? { href: '/admin', label: isEs ? 'Panel Dueño' : 'Owner', Icon: CalendarIcon }
      : activeRoute === 'reception'
        ? { href: '/reception', label: isEs ? 'Recepción' : 'Desk', Icon: UsersIcon }
        : { href: '/barber', label: isEs ? 'Mi silla' : 'My chair', Icon: ScissorsIcon };

  const ActiveIcon = roleItem.Icon;

  return (
    <nav
      className="bt-mobile-nav"
      style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}
      aria-label={isEs ? 'Navegación rápida móvil' : 'Mobile quick navigation'}
    >
      <Link
        href={roleItem.href}
        className="bt-mobile-nav-item bt-mobile-nav-item-active"
        aria-current="page"
      >
        <ActiveIcon width={20} height={20} />
        <span>{roleItem.label}</span>
      </Link>
      <Link href="/login" className="bt-mobile-nav-item">
        <GlobeIcon width={20} height={20} />
        <span>{isEs ? 'Cambiar cuenta' : 'Switch account'}</span>
      </Link>
    </nav>
  );
}
