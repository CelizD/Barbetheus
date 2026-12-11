'use client';

import { CalendarIcon, GlobeIcon, ScissorsIcon, UsersIcon } from '@/ui/components/Icons';

export interface MobileBottomNavProps {
  readonly activeRoute: 'admin' | 'reception' | 'barber';
  readonly locale?: 'es' | 'en';
}

/**
 * PWA / mobile bottom tab bar (visible on <= 768px viewports, WCAG 2.2 AA 44px touch targets).
 */
export function MobileBottomNav({ activeRoute, locale = 'es' }: MobileBottomNavProps) {
  const isEs = locale === 'es';
  const items = [
    {
      key: 'admin' as const,
      href: '/admin',
      label: isEs ? 'Dueño' : 'Owner',
      Icon: CalendarIcon,
    },
    {
      key: 'reception' as const,
      href: '/reception',
      label: isEs ? 'Recepción' : 'Desk',
      Icon: UsersIcon,
    },
    {
      key: 'barber' as const,
      href: '/barber',
      label: isEs ? 'Barbero' : 'Barber',
      Icon: ScissorsIcon,
    },
    {
      key: 'home' as const,
      href: '/',
      label: isEs ? 'Inicio' : 'Home',
      Icon: GlobeIcon,
    },
  ];

  return (
    <nav
      className="bt-mobile-nav"
      aria-label={isEs ? 'Navegación rápida móvil' : 'Mobile quick navigation'}
    >
      {items.map(({ key, href, label, Icon }) => {
        const isCurrent = key === activeRoute;
        return (
          <a
            key={key}
            href={href}
            className={`bt-mobile-nav-item ${isCurrent ? 'bt-mobile-nav-item-active' : ''}`}
            aria-current={isCurrent ? 'page' : undefined}
          >
            <Icon width={20} height={20} />
            <span>{label}</span>
          </a>
        );
      })}
    </nav>
  );
}
