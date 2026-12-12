'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import {
  BellIcon,
  GiftIcon,
  ScissorsIcon,
  SettingsIcon,
  StarIcon,
  UsersIcon,
} from '@/ui/components/Icons';
import { formatMinorMoney } from './api-client';
import {
  INITIAL_BARBER_PROFILES,
  computeBarberRanking,
  formatStars,
  type BarberProfile,
} from '@/ui/barbers/barber-profiles';
import { readImageFileAsDataUrl, validateImageFile } from '@/ui/barbers/image-upload';
import { evaluateRebooking } from '@/modules/crm/domain/rebooking';
import { loadActiveSession } from '@/ui/auth/session-store';

export type OwnerExtraSectionId = 'crm' | 'catalog' | 'marketing' | 'messaging' | 'settings';

interface ClientRecord {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly visits: number;
  readonly points: number;
  readonly preferredBarber: string;
  readonly lastVisit: string;
  readonly notes: string;
  readonly tier: 'VIP' | 'Frecuente' | 'Nuevo';
}

interface CatalogServiceRow {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly durationMin: number;
  readonly priceMinor: number;
  readonly active: boolean;
}

interface StaffMemberRow {
  readonly id: string;
  readonly name: string;
  readonly role: 'Barbero Senior' | 'Barbero' | 'Recepcionista';
  readonly schedule: string;
  readonly commissionLabel: string;
  readonly status: 'Activo' | 'En pausa';
}

interface PromoItem {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly discountLabel: string;
  readonly redemptions: number;
  readonly active: boolean;
}

interface GiftCardItem {
  readonly id: string;
  readonly code: string;
  readonly holder: string;
  readonly balanceMinor: number;
  readonly status: 'Activa' | 'Canjeada';
}

interface WaitlistEntry {
  readonly id: string;
  readonly client: string;
  readonly service: string;
  readonly preferredWindow: string;
  readonly status: 'En espera' | 'Notificado';
}

interface MessageRule {
  readonly id: string;
  readonly channel: 'WhatsApp' | 'Email' | 'Push';
  readonly trigger: string;
  readonly template: string;
  readonly enabled: boolean;
  readonly sentToday: number;
}

const INITIAL_CLIENTS: readonly ClientRecord[] = [
  {
    id: 'cli-1',
    name: 'Diego Morales',
    phone: '+52 55 4120 8891',
    visits: 14,
    points: 420,
    preferredBarber: 'Mateo R.',
    lastVisit: 'Hoy · 10:00',
    notes: 'Fade medio con navaja, sin loción con alcohol.',
    tier: 'VIP',
  },
  {
    id: 'cli-2',
    name: 'Alejandro Silva',
    phone: '+52 55 3918 4410',
    visits: 8,
    points: 240,
    preferredBarber: 'Carlos V.',
    lastVisit: 'Hoy · 11:00',
    notes: 'Barba perfilada a tijera y toalla caliente.',
    tier: 'Frecuente',
  },
  {
    id: 'cli-3',
    name: 'Ricardo Mendoza',
    phone: '+52 55 2890 1122',
    visits: 5,
    points: 150,
    preferredBarber: 'Sofía G.',
    lastVisit: 'Ayer · 17:30',
    notes: 'Prefiere cita después de las 17:00.',
    tier: 'Frecuente',
  },
  {
    id: 'cli-4',
    name: 'Sebastián Ortiz',
    phone: '+52 55 6012 7734',
    visits: 1,
    points: 30,
    preferredBarber: 'Mateo R.',
    lastVisit: 'Hace 4 días',
    notes: 'Primera visita por reserva web.',
    tier: 'Nuevo',
  },
];

const INITIAL_SERVICES: readonly CatalogServiceRow[] = [
  {
    id: 'srv-1',
    name: 'Corte Clásico + Navaja',
    category: 'Cabello',
    durationMin: 45,
    priceMinor: 35_000,
    active: true,
  },
  {
    id: 'srv-2',
    name: 'Skin Fade / Degradado',
    category: 'Cabello',
    durationMin: 45,
    priceMinor: 38_000,
    active: true,
  },
  {
    id: 'srv-3',
    name: 'Perfilado de Barba + Toalla',
    category: 'Barba',
    durationMin: 30,
    priceMinor: 25_000,
    active: true,
  },
  {
    id: 'srv-4',
    name: 'Ritual Completo (Corte + Barba)',
    category: 'Paquete',
    durationMin: 75,
    priceMinor: 55_000,
    active: true,
  },
];

const INITIAL_STAFF: readonly StaffMemberRow[] = [
  {
    id: 'stf-1',
    name: 'Mateo R.',
    role: 'Barbero Senior',
    schedule: 'Mar–Dom · 10:00 – 19:00',
    commissionLabel: '40% servicios / 15% productos',
    status: 'Activo',
  },
  {
    id: 'stf-2',
    name: 'Carlos V.',
    role: 'Barbero',
    schedule: 'Lun–Sáb · 10:00 – 19:00',
    commissionLabel: '35% servicios / 10% productos',
    status: 'Activo',
  },
  {
    id: 'stf-3',
    name: 'Sofía G.',
    role: 'Barbero Senior',
    schedule: 'Mié–Dom · 11:00 – 20:00',
    commissionLabel: '40% servicios / 15% productos',
    status: 'Activo',
  },
  {
    id: 'stf-4',
    name: 'Valeria Cruz',
    role: 'Recepcionista',
    schedule: 'Lun–Sáb · 09:30 – 18:30',
    commissionLabel: 'Sueldo fijo + bono de retención',
    status: 'Activo',
  },
];

const INITIAL_PROMOS: readonly PromoItem[] = [
  {
    id: 'prm-1',
    code: 'BIENVENIDO15',
    title: 'Primera visita en línea',
    discountLabel: '15% desc.',
    redemptions: 28,
    active: true,
  },
  {
    id: 'prm-2',
    code: 'MARTESBARBA',
    title: 'Martes de barba',
    discountLabel: '$60.00 MXN',
    redemptions: 19,
    active: true,
  },
];

const INITIAL_GIFT_CARDS: readonly GiftCardItem[] = [
  {
    id: 'gc-1',
    code: 'BT-GIFT-8492',
    holder: 'Mariana Torres (para Diego)',
    balanceMinor: 100_000,
    status: 'Activa',
  },
  {
    id: 'gc-2',
    code: 'BT-GIFT-3104',
    holder: 'Luis Fernando Paredes',
    balanceMinor: 55_000,
    status: 'Activa',
  },
];

const INITIAL_WAITLIST: readonly WaitlistEntry[] = [
  {
    id: 'wl-1',
    client: 'Andrés Castellanos',
    service: 'Skin Fade / Degradado',
    preferredWindow: 'Hoy · 16:00 – 18:00',
    status: 'En espera',
  },
  {
    id: 'wl-2',
    client: 'Jorge Herrera',
    service: 'Ritual Completo',
    preferredWindow: 'Mañana · 11:00 – 13:00',
    status: 'En espera',
  },
];

const INITIAL_RULES: readonly MessageRule[] = [
  {
    id: 'msg-1',
    channel: 'WhatsApp',
    trigger: 'Confirmación inmediata al reservar',
    template: 'Hola {{cliente}}, tu cita en {{sucursal}} quedó confirmada para el {{hora}}.',
    enabled: true,
    sentToday: 18,
  },
  {
    id: 'msg-2',
    channel: 'WhatsApp',
    trigger: 'Recordatorio 24h y 2h antes',
    template: 'Te esperamos hoy a las {{hora}} con {{barbero}}. Responde 1 para confirmar.',
    enabled: true,
    sentToday: 24,
  },
  {
    id: 'msg-3',
    channel: 'Email',
    trigger: 'Encuesta de satisfacción post-visita',
    template: '¿Cómo te pareció tu visita con {{barbero}}? Califica en 10 segundos.',
    enabled: true,
    sentToday: 11,
  },
  {
    id: 'msg-4',
    channel: 'Push',
    trigger: 'Aviso de hueco liberado en lista de espera',
    template: 'Se liberó un horario hoy a las {{hora}}. Toca para reservar antes que se ocupe.',
    enabled: false,
    sentToday: 0,
  },
];

export interface OwnerModulesProps {
  readonly mvpMode?: boolean;
  readonly section: OwnerExtraSectionId;
  readonly locale: 'es' | 'en';
  readonly branchName: string;
  readonly isLive?: boolean;
  readonly businessName?: string;
  readonly shopSlug?: string;
}

export function OwnerModules({
  section,
  mvpMode = false,
  locale,
  branchName,
  isLive = false,
  businessName,
  shopSlug,
}: OwnerModulesProps) {
  const isEs = locale === 'es';

  // CRM state — starts clean (0 clients) for newly onboarded live barbershops
  const [clients, setClients] = useState<readonly ClientRecord[]>(isLive ? [] : INITIAL_CLIENTS);
  const [clientQuery, setClientQuery] = useState('');
  const [newClientName, setNewClientName] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');
  const [rebookSentIds, setRebookSentIds] = useState<readonly string[]>([]);
  const [uploadFeedback, setUploadFeedback] = useState<string | null>(null);

  // Catalog state
  const [services, setServices] = useState<readonly CatalogServiceRow[]>(
    isLive ? [] : INITIAL_SERVICES,
  );
  const [staff, setStaff] = useState<readonly StaffMemberRow[]>(isLive ? [] : INITIAL_STAFF);
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffPassword, setNewStaffPassword] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<'barber' | 'receptionist' | 'manager'>('barber');
  const [staffFeedback, setStaffFeedback] = useState<string | null>(null);
  const [barberProfiles, setBarberProfiles] = useState<readonly BarberProfile[]>(
    isLive ? [] : INITIAL_BARBER_PROFILES,
  );
  const [editBarberId, setEditBarberId] = useState<string>(INITIAL_BARBER_PROFILES[0]?.id ?? '');
  const [editSpec, setEditSpec] = useState('');
  const [newTrait, setNewTrait] = useState('');
  const rankedBarbers = computeBarberRanking(barberProfiles);

  // Marketing state
  const [promos, setPromos] = useState<readonly PromoItem[]>(isLive ? [] : INITIAL_PROMOS);
  const [giftCards, setGiftCards] = useState<readonly GiftCardItem[]>(
    isLive ? [] : INITIAL_GIFT_CARDS,
  );
  const [waitlist, setWaitlist] = useState<readonly WaitlistEntry[]>(
    isLive ? [] : INITIAL_WAITLIST,
  );
  const [gcHolder, setGcHolder] = useState('');

  // Messaging state
  const [rules, setRules] = useState<readonly MessageRule[]>(
    isLive ? INITIAL_RULES.map((r) => ({ ...r, sentToday: 0 })) : INITIAL_RULES,
  );

  // Settings state
  const [shopName, setShopName] = useState(businessName ?? 'Barbería Roma Clásica');
  const [publicSlug, setPublicSlug] = useState(shopSlug ?? 'barberia-roma');
  const [cancelWindowHours, setCancelWindowHours] = useState('4');
  const [settingsSaved, setSettingsSaved] = useState(false);

  const filteredClients = clients.filter((c) => {
    const q = clientQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.phone.toLowerCase().includes(q) ||
      c.preferredBarber.toLowerCase().includes(q)
    );
  });

  if (section === 'crm') {
    return (
      <section aria-labelledby="crm-heading" className="bt-stack">
        <div className="bt-panel-header">
          <div>
            <h1 id="crm-heading" className="bt-panel-title">
              {isEs ? 'Clientes y CRM' : 'Clients & CRM'}
            </h1>
            <p className="bt-panel-subtitle">
              {isEs
                ? 'Historial de visitas, notas de corte, barbero favorito y puntos de fidelidad.'
                : 'Visit history, haircut notes, preferred barber, and loyalty points.'}
            </p>
          </div>
          <Badge tone="neutral">
            {clients.length} {isEs ? 'clientes activos' : 'active clients'}
          </Badge>
        </div>

        <div className="bt-kpi-grid">
          <article className="bt-kpi-card">
            <div className="bt-kpi-top">
              <span>{isEs ? 'Clientes registrados' : 'Registered clients'}</span>
              <UsersIcon width={16} height={16} />
            </div>
            <p className="bt-kpi-value">{clients.length}</p>
            <span className="bt-kpi-delta">{branchName}</span>
          </article>
          <article className="bt-kpi-card">
            <div className="bt-kpi-top">
              <span>{isEs ? 'Tasa de retorno' : 'Return rate'}</span>
              <StarIcon width={16} height={16} />
            </div>
            <p className="bt-kpi-value">{clients.length === 0 ? '0%' : '74%'}</p>
            <span className="bt-kpi-delta">{isEs ? 'Últimos 60 días' : 'Last 60 days'}</span>
          </article>
          <article className="bt-kpi-card">
            <div className="bt-kpi-top">
              <span>{isEs ? 'Puntos acumulados' : 'Loyalty points'}</span>
              <GiftIcon width={16} height={16} />
            </div>
            <p className="bt-kpi-value">
              {clients.reduce((sum, c) => sum + c.points, 0).toLocaleString('es-MX')}
            </p>
            <span className="bt-kpi-delta">
              {isEs ? 'Canjeables en caja' : 'Redeemable at POS'}
            </span>
          </article>
        </div>

        <div className="bt-grid-2">
          <div className="bt-card bt-stack">
            <label className="bt-field">
              <span className="bt-label">{isEs ? 'Buscar cliente' : 'Search client'}</span>
              <input
                className="bt-input"
                type="search"
                value={clientQuery}
                onChange={(e) => setClientQuery(e.target.value)}
                placeholder={isEs ? 'Nombre, teléfono o barbero...' : 'Name, phone, or barber...'}
              />
            </label>
          </div>

          <form
            className="bt-card bt-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newClientName.trim() || !newClientPhone.trim()) return;
              setClients((prev) => [
                {
                  id: `cli-${Date.now()}`,
                  name: newClientName.trim(),
                  phone: newClientPhone.trim(),
                  visits: 0,
                  points: 50,
                  preferredBarber: 'Mateo R.',
                  lastVisit: isEs ? 'Recién registrado' : 'Just added',
                  notes: isEs ? 'Bono de bienvenida: 50 pts.' : 'Welcome bonus: 50 pts.',
                  tier: 'Nuevo',
                },
                ...prev,
              ]);
              setNewClientName('');
              setNewClientPhone('');
            }}
          >
            <label className="bt-field" style={{ flex: 1 }}>
              <span className="bt-label">{isEs ? 'Nuevo cliente' : 'New client'}</span>
              <input
                className="bt-input"
                value={newClientName}
                onChange={(e) => setNewClientName(e.target.value)}
                placeholder={isEs ? 'Nombre completo' : 'Full name'}
              />
            </label>
            <label className="bt-field" style={{ flex: 1 }}>
              <span className="bt-label">{isEs ? 'WhatsApp' : 'Phone'}</span>
              <input
                className="bt-input"
                value={newClientPhone}
                onChange={(e) => setNewClientPhone(e.target.value)}
                placeholder="+52 55 0000 0000"
              />
            </label>
            <button
              type="submit"
              className="bt-btn bt-btn-primary"
              style={{ alignSelf: 'flex-end' }}
            >
              {isEs ? 'Agregar' : 'Add'}
            </button>
          </form>
        </div>

        <div className="bt-table-wrap">
          <table className="bt-table">
            <thead>
              <tr>
                <th>{isEs ? 'Cliente' : 'Client'}</th>
                <th>{isEs ? 'Nivel' : 'Tier'}</th>
                <th>{isEs ? 'Barbero favorito' : 'Preferred barber'}</th>
                <th>{isEs ? 'Visitas' : 'Visits'}</th>
                <th>{isEs ? 'Puntos' : 'Points'}</th>
                <th>{isEs ? 'Receta del último corte' : 'Last cut recipe'}</th>
                <th>{isEs ? 'Regreso (21d)' : 'Rebooking'}</th>
              </tr>
            </thead>
            <tbody>
              {filteredClients.map((client, idx) => {
                const daysAgo = idx === 2 ? 22 : idx === 3 ? 19 : 2;
                const rebook = evaluateRebooking({
                  clientName: client.name,
                  preferredBarber: client.preferredBarber,
                  daysSinceLastVisit: daysAgo,
                  locale,
                });
                const sent = rebookSentIds.includes(client.id);
                return (
                  <tr key={client.id}>
                    <td>
                      <strong>{client.name}</strong>
                      <div className="bt-panel-subtitle" style={{ fontSize: '0.8rem' }}>
                        {client.phone} · {client.lastVisit}
                      </div>
                    </td>
                    <td>
                      <Badge
                        tone={
                          client.tier === 'VIP'
                            ? 'success'
                            : client.tier === 'Frecuente'
                              ? 'neutral'
                              : 'warning'
                        }
                      >
                        {client.tier}
                      </Badge>
                    </td>
                    <td>{client.preferredBarber}</td>
                    <td className="bt-code">{client.visits}</td>
                    <td className="bt-code">{client.points} pts</td>
                    <td>{client.notes}</td>
                    <td>
                      {rebook.status === 'on_track' ? (
                        <Badge tone="neutral">{isEs ? 'Al corriente' : 'On track'}</Badge>
                      ) : (
                        <button
                          type="button"
                          className="bt-btn"
                          disabled={sent}
                          onClick={() => setRebookSentIds((prev) => [...prev, client.id])}
                        >
                          {sent
                            ? isEs
                              ? 'Aviso enviado ✓'
                              : 'Nudge sent ✓'
                            : isEs
                              ? 'WhatsApp "Ya toca corte"'
                              : 'Send rebook nudge'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  if (section === 'catalog' && mvpMode) {
    return (
      <section>
        <h1>Servicios y equipo</h1>
        <Link href="/admin/equipo">Gestionar equipo de trabajo</Link>
        <Link href="/admin/configuracion">Configurar horarios y servicios</Link>
      </section>
    );
  }
  if (section === 'catalog') {
    return (
      <section aria-labelledby="catalog-heading" className="bt-stack">
        <div className="bt-panel-header">
          <div>
            <h1 id="catalog-heading" className="bt-panel-title">
              {isEs ? 'Servicios y equipo' : 'Services & team'}
            </h1>
            <p className="bt-panel-subtitle">
              {isEs
                ? 'Catálogo de cortes, duraciones, precios y horarios de barberos y recepción.'
                : 'Service menu, durations, pricing, and barber/reception schedules.'}
            </p>
          </div>
          <Badge tone="success">
            <ScissorsIcon width={14} height={14} />
            {services.filter((s) => s.active).length}{' '}
            {isEs ? 'servicios activos' : 'active services'}
          </Badge>
        </div>

        <div className="bt-table-wrap">
          <table className="bt-table">
            <thead>
              <tr>
                <th>{isEs ? 'Servicio' : 'Service'}</th>
                <th>{isEs ? 'Categoría' : 'Category'}</th>
                <th>{isEs ? 'Duración' : 'Duration'}</th>
                <th>{isEs ? 'Precio' : 'Price'}</th>
                <th>{isEs ? 'Estado' : 'Status'}</th>
                <th>{isEs ? 'Acción' : 'Action'}</th>
              </tr>
            </thead>
            <tbody>
              {services.map((srv) => (
                <tr key={srv.id}>
                  <td>
                    <strong>{srv.name}</strong>
                  </td>
                  <td>{srv.category}</td>
                  <td className="bt-code">{srv.durationMin} min</td>
                  <td className="bt-code">{formatMinorMoney(srv.priceMinor, 'MXN', locale)}</td>
                  <td>
                    <Badge tone={srv.active ? 'success' : 'warning'}>
                      {srv.active
                        ? isEs
                          ? 'Visible en reservas'
                          : 'Bookable'
                        : isEs
                          ? 'Pausado'
                          : 'Paused'}
                    </Badge>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="bt-btn"
                      onClick={() =>
                        setServices((prev) =>
                          prev.map((item) =>
                            item.id === srv.id ? { ...item, active: !item.active } : item,
                          ),
                        )
                      }
                    >
                      {srv.active ? (isEs ? 'Pausar' : 'Pause') : isEs ? 'Activar' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="bt-card bt-stack">
          <div className="bt-row" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
              {isEs
                ? 'Perfiles de barberos, especialización y características'
                : 'Barber profiles, specializations & traits'}
            </h2>
            <span className="bt-panel-subtitle">{branchName}</span>
          </div>

          <div className="bt-barber-grid">
            {rankedBarbers.map((barber) => (
              <article key={barber.id} className="bt-barber-card">
                <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                  <div className="bt-row" style={{ gap: '10px' }}>
                    <div
                      className="bt-barber-avatar"
                      style={{ background: barber.avatarAccent }}
                      aria-hidden="true"
                    >
                      <span>{barber.avatarInitials}</span>
                    </div>
                    <div>
                      <strong>{barber.name}</strong>
                      <div className="bt-panel-subtitle" style={{ fontSize: '0.8rem' }}>
                        {barber.chairLabel} · {barber.experienceYears}{' '}
                        {isEs ? 'años exp.' : 'yrs exp.'}
                      </div>
                    </div>
                  </div>
                  <span className={`bt-rank-badge ${barber.rank === 1 ? 'bt-rank-badge-top' : ''}`}>
                    #{barber.rank} · ★ {barber.averageRating.toFixed(1)}
                  </span>
                </div>

                <Badge tone="neutral">
                  <ScissorsIcon width={13} height={13} /> {barber.specialization}
                </Badge>

                <div className="bt-trait-list">
                  {barber.characteristics.map((trait) => (
                    <span key={trait} className="bt-trait-chip">
                      {trait}
                    </span>
                  ))}
                </div>
              </article>
            ))}
          </div>

          <form
            className="bt-row"
            style={{ paddingTop: '8px', borderTop: '1px solid var(--bt-border)' }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!editSpec.trim() && !newTrait.trim()) return;
              setBarberProfiles((prev) =>
                prev.map((b) =>
                  b.id === editBarberId
                    ? {
                        ...b,
                        specialization: editSpec.trim() ? editSpec.trim() : b.specialization,
                        characteristics: newTrait.trim()
                          ? [...b.characteristics, newTrait.trim()]
                          : b.characteristics,
                      }
                    : b,
                ),
              );
              setEditSpec('');
              setNewTrait('');
            }}
          >
            <label className="bt-field" style={{ flex: 0.9 }}>
              <span className="bt-label">{isEs ? 'Barbero' : 'Barber'}</span>
              <select
                className="bt-select"
                value={editBarberId}
                onChange={(e) => setEditBarberId(e.target.value)}
              >
                {barberProfiles.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="bt-field" style={{ flex: 1.2 }}>
              <span className="bt-label">
                {isEs ? 'Actualizar especialización' : 'Update specialization'}
              </span>
              <input
                className="bt-input"
                value={editSpec}
                onChange={(e) => setEditSpec(e.target.value)}
                placeholder={isEs ? 'Ej. Razor Fade & Barba' : 'e.g. Razor Fade & Beard'}
              />
            </label>
            <label className="bt-field" style={{ flex: 1 }}>
              <span className="bt-label">{isEs ? 'Agregar característica' : 'Add trait'}</span>
              <input
                className="bt-input"
                value={newTrait}
                onChange={(e) => setNewTrait(e.target.value)}
                placeholder={isEs ? 'Ej. Atención bilingüe' : 'e.g. Bilingual'}
              />
            </label>
            <label className="bt-field" style={{ flex: 1 }}>
              <span className="bt-label">
                {isEs ? 'Subir foto de perfil' : 'Upload profile photo'}
              </span>
              <input
                className="bt-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const check = validateImageFile(file, locale);
                  if (!check.ok) {
                    setUploadFeedback(check.error ?? 'Error');
                    return;
                  }
                  void readImageFileAsDataUrl(file).then((dataUrl) => {
                    setBarberProfiles((prev) =>
                      prev.map((b) => (b.id === editBarberId ? { ...b, photoUrl: dataUrl } : b)),
                    );
                    setUploadFeedback(
                      isEs ? 'Foto de perfil actualizada.' : 'Profile photo updated.',
                    );
                  });
                }}
              />
            </label>
            <button
              type="submit"
              className="bt-btn bt-btn-primary"
              style={{ alignSelf: 'flex-end' }}
            >
              {isEs ? 'Guardar perfil' : 'Save profile'}
            </button>
          </form>
          {uploadFeedback ? (
            <p
              role="status"
              className="bt-panel-subtitle"
              style={{ margin: 0, color: 'var(--bt-success)', fontWeight: 600 }}
            >
              {uploadFeedback}
            </p>
          ) : null}

          <form
            className="bt-stack"
            style={{ paddingTop: '14px', borderTop: '1px solid var(--bt-border)' }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                !newStaffName.trim() ||
                !newStaffEmail.trim().includes('@') ||
                newStaffPassword.length < 6
              ) {
                setStaffFeedback(
                  isEs
                    ? 'Completa nombre, correo válido y contraseña (mínimo 6 caracteres).'
                    : 'Enter full name, valid email, and a password (min 6 characters).',
                );
                return;
              }
              setStaffFeedback(null);
              const session = loadActiveSession();
              const roleLabel: StaffMemberRow['role'] =
                newStaffRole === 'receptionist' ? 'Recepcionista' : 'Barbero';

              if (session?.tenantId && session.branchId) {
                try {
                  const res = await fetch('/api/v1/staff', {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      ...(session.bearerToken
                        ? { Authorization: `Bearer ${session.bearerToken}` }
                        : {}),
                      'X-Tenant-Id': session.tenantId,
                    },
                    body: JSON.stringify({
                      branchId: session.branchId,
                      displayName: newStaffName.trim(),
                      email: newStaffEmail.trim(),
                      password: newStaffPassword,
                      roleCode: newStaffRole,
                    }),
                  });
                  if (!res.ok) {
                    setStaffFeedback(
                      isEs
                        ? 'No se pudo registrar el acceso. Verifica que el correo no exista ya.'
                        : 'Unable to register account. Check that the email is not already in use.',
                    );
                    return;
                  }
                } catch {
                  setStaffFeedback(
                    isEs
                      ? 'Error de conexión al guardar en el servidor.'
                      : 'Network error while saving to server.',
                  );
                  return;
                }
              }

              const createdId = `stf-${Date.now()}`;
              setStaff((prev) => [
                {
                  id: createdId,
                  name: newStaffName.trim(),
                  role: roleLabel,
                  schedule: 'Lun–Sáb · 10:00 – 19:00',
                  commissionLabel:
                    newStaffRole === 'receptionist'
                      ? isEs
                        ? 'Recepción · acceso /reception'
                        : 'Reception · /reception access'
                      : isEs
                        ? '40% servicios · acceso /barber'
                        : '40% services · /barber access',
                  status: 'Activo',
                },
                ...prev,
              ]);
              if (newStaffRole === 'barber') {
                const initials = newStaffName
                  .trim()
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((p) => p[0]?.toUpperCase() ?? '')
                  .join('');
                setBarberProfiles((prev) => [
                  ...prev,
                  {
                    id: createdId,
                    name: newStaffName.trim(),
                    chairLabel: `Silla ${prev.length + 1}`,
                    avatarInitials: initials || 'BR',
                    avatarAccent: '#111111',
                    specialization: isEs ? 'Corte clásico y fade' : 'Classic cut & fade',
                    experienceYears: 2,
                    bio: isEs ? `Barbero en ${branchName}.` : `Barber at ${branchName}.`,
                    characteristics: [isEs ? 'Nuevo integrante' : 'New team member'],
                    portfolio: [],
                    reviews: [],
                  },
                ]);
              }
              setStaffFeedback(
                isEs
                  ? `Cuenta creada para ${newStaffName.trim()} (${newStaffEmail.trim()}). Ya puede entrar en /login.`
                  : `Account created for ${newStaffName.trim()} (${newStaffEmail.trim()}). Ready to sign in at /login.`,
              );
              setNewStaffName('');
              setNewStaffEmail('');
              setNewStaffPassword('');
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: '0.98rem' }}>
                {isEs
                  ? 'Agregar Barbero, Recepcionista o Manager (con su propio acceso en /login)'
                  : 'Add Barber, Receptionist, or Manager (with their own /login)'}
              </h3>
              <p className="bt-panel-subtitle" style={{ margin: '4px 0 0' }}>
                {isEs
                  ? 'Cada integrante entra con su correo y contraseña y ve únicamente su estación de trabajo.'
                  : 'Each team member signs in with email and password and sees only their own workspace.'}
              </p>
            </div>
            <div className="bt-row">
              <label className="bt-field" style={{ flex: 1 }}>
                <span className="bt-label">{isEs ? 'Nombre completo' : 'Full name'}</span>
                <input
                  className="bt-input"
                  value={newStaffName}
                  onChange={(e) => setNewStaffName(e.target.value)}
                  placeholder={isEs ? 'Ej. Luis Hernández' : 'e.g. Luis Hernandez'}
                />
              </label>
              <label className="bt-field" style={{ flex: 1 }}>
                <span className="bt-label">{isEs ? 'Correo de acceso' : 'Login email'}</span>
                <input
                  className="bt-input"
                  type="email"
                  value={newStaffEmail}
                  onChange={(e) => setNewStaffEmail(e.target.value)}
                  placeholder="barbero@tubarberia.com"
                />
              </label>
              <label className="bt-field" style={{ flex: 0.9 }}>
                <span className="bt-label">{isEs ? 'Contraseña' : 'Password'}</span>
                <input
                  className="bt-input"
                  type="password"
                  value={newStaffPassword}
                  onChange={(e) => setNewStaffPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </label>
              <label className="bt-field" style={{ flex: 0.8 }}>
                <span className="bt-label">{isEs ? 'Rol y estación' : 'Role & workspace'}</span>
                <select
                  className="bt-select"
                  value={newStaffRole}
                  onChange={(e) =>
                    setNewStaffRole(e.target.value as 'barber' | 'receptionist' | 'manager')
                  }
                >
                  <option value="barber">{isEs ? 'Barbero (/barber)' : 'Barber (/barber)'}</option>
                  <option value="receptionist">
                    {isEs ? 'Recepcionista (/reception)' : 'Receptionist (/reception)'}
                  </option>
                  <option value="manager">{isEs ? 'Manager (/admin)' : 'Manager (/admin)'}</option>
                </select>
              </label>
              <button
                type="submit"
                className="bt-btn bt-btn-primary"
                style={{ alignSelf: 'flex-end' }}
              >
                {isEs ? 'Crear acceso' : 'Create access'}
              </button>
            </div>
            {staffFeedback ? (
              <p
                role="status"
                className="bt-panel-subtitle"
                style={{ margin: 0, color: 'var(--bt-accent)', fontWeight: 600 }}
              >
                {staffFeedback}
              </p>
            ) : null}
          </form>

          <div className="bt-table-wrap">
            <table className="bt-table">
              <thead>
                <tr>
                  <th>{isEs ? 'Nombre' : 'Name'}</th>
                  <th>{isEs ? 'Rol' : 'Role'}</th>
                  <th>{isEs ? 'Horario' : 'Schedule'}</th>
                  <th>{isEs ? 'Esquema' : 'Compensation'}</th>
                  <th>{isEs ? 'Estado' : 'Status'}</th>
                </tr>
              </thead>
              <tbody>
                {staff.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <strong>{member.name}</strong>
                    </td>
                    <td>{member.role}</td>
                    <td className="bt-code">{member.schedule}</td>
                    <td>{member.commissionLabel}</td>
                    <td>
                      <Badge tone="success">{member.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    );
  }

  if (section === 'marketing') {
    return (
      <section aria-labelledby="marketing-heading" className="bt-stack">
        <div className="bt-panel-header">
          <div>
            <h1 id="marketing-heading" className="bt-panel-title">
              {isEs ? 'Marketing y promociones' : 'Marketing & promotions'}
            </h1>
            <p className="bt-panel-subtitle">
              {isEs
                ? 'Ranking de barberos, reseñas de clientes, tarjetas de regalo, promociones y lista de espera.'
                : 'Barber ranking, customer reviews, gift cards, promo codes, and waitlist offers.'}
            </p>
          </div>
          {rankedBarbers[0] ? (
            <Badge tone="success">
              <StarIcon width={14} height={14} /> #1 {rankedBarbers[0].name} (
              {rankedBarbers[0].averageRating.toFixed(1)})
            </Badge>
          ) : null}
        </div>

        <div className="bt-card bt-stack">
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
            {isEs ? 'Ranking de barberos por reseñas' : 'Barber ranking by client reviews'}
          </h2>
          <div className="bt-table-wrap">
            <table className="bt-table">
              <thead>
                <tr>
                  <th>{isEs ? 'Posición' : 'Rank'}</th>
                  <th>{isEs ? 'Barbero' : 'Barber'}</th>
                  <th>{isEs ? 'Especialización' : 'Specialization'}</th>
                  <th>{isEs ? 'Calificación' : 'Rating'}</th>
                  <th>{isEs ? 'Reseñas' : 'Reviews'}</th>
                  <th>{isEs ? 'Último comentario' : 'Latest review'}</th>
                </tr>
              </thead>
              <tbody>
                {rankedBarbers.map((barber) => (
                  <tr key={barber.id}>
                    <td>
                      <span
                        className={`bt-rank-badge ${barber.rank === 1 ? 'bt-rank-badge-top' : ''}`}
                      >
                        #{barber.rank}
                      </span>
                    </td>
                    <td>
                      <strong>{barber.name}</strong>
                    </td>
                    <td>{barber.specialization}</td>
                    <td className="bt-code" style={{ color: '#b45309', fontWeight: 700 }}>
                      {formatStars(barber.averageRating)} {barber.averageRating.toFixed(1)}
                    </td>
                    <td className="bt-code">{barber.reviewCount}</td>
                    <td>{barber.reviews[0]?.comment ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bt-grid-2">
          <div className="bt-card bt-stack">
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
              {isEs ? 'Códigos promocionales' : 'Promo codes'}
            </h2>
            {promos.map((promo) => (
              <div
                key={promo.id}
                className="bt-row"
                style={{
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: '1px solid var(--bt-border)',
                }}
              >
                <div>
                  <strong className="bt-code">{promo.code}</strong>
                  <div className="bt-panel-subtitle" style={{ fontSize: '0.84rem' }}>
                    {promo.title} · {promo.discountLabel} · {promo.redemptions}{' '}
                    {isEs ? 'usos' : 'uses'}
                  </div>
                </div>
                <button
                  type="button"
                  className="bt-btn"
                  onClick={() =>
                    setPromos((prev) =>
                      prev.map((p) => (p.id === promo.id ? { ...p, active: !p.active } : p)),
                    )
                  }
                >
                  {promo.active ? (isEs ? 'Activa' : 'Active') : isEs ? 'Pausada' : 'Paused'}
                </button>
              </div>
            ))}
          </div>

          <div className="bt-card bt-stack">
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
              {isEs ? 'Tarjetas de regalo' : 'Gift cards'}
            </h2>
            <form
              className="bt-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!gcHolder.trim()) return;
                setGiftCards((prev) => [
                  {
                    id: `gc-${Date.now()}`,
                    code: `BT-GIFT-${Math.floor(1000 + Math.random() * 9000)}`,
                    holder: gcHolder.trim(),
                    balanceMinor: 50_000,
                    status: 'Activa',
                  },
                  ...prev,
                ]);
                setGcHolder('');
              }}
            >
              <input
                className="bt-input"
                style={{ flex: 1 }}
                value={gcHolder}
                onChange={(e) => setGcHolder(e.target.value)}
                placeholder={isEs ? 'Nombre del destinatario ($500 MXN)' : 'Recipient name ($500)'}
                aria-label={isEs ? 'Destinatario de tarjeta de regalo' : 'Gift card recipient'}
              />
              <button type="submit" className="bt-btn bt-btn-primary">
                {isEs ? 'Emitir' : 'Issue'}
              </button>
            </form>
            {giftCards.map((gc) => (
              <div
                key={gc.id}
                className="bt-row"
                style={{
                  justifyContent: 'space-between',
                  padding: '8px 0',
                  borderBottom: '1px solid var(--bt-border)',
                }}
              >
                <div>
                  <strong className="bt-code">{gc.code}</strong>
                  <div className="bt-panel-subtitle" style={{ fontSize: '0.84rem' }}>
                    {gc.holder}
                  </div>
                </div>
                <div className="bt-row">
                  <span className="bt-code">
                    {formatMinorMoney(gc.balanceMinor, 'MXN', locale)}
                  </span>
                  <Badge tone="success">{gc.status}</Badge>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bt-card bt-stack">
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
            {isEs ? 'Lista de espera activa' : 'Active waitlist'}
          </h2>
          <div className="bt-table-wrap">
            <table className="bt-table">
              <thead>
                <tr>
                  <th>{isEs ? 'Cliente' : 'Client'}</th>
                  <th>{isEs ? 'Servicio' : 'Service'}</th>
                  <th>{isEs ? 'Horario preferido' : 'Preferred window'}</th>
                  <th>{isEs ? 'Estado' : 'Status'}</th>
                  <th>{isEs ? 'Acción' : 'Action'}</th>
                </tr>
              </thead>
              <tbody>
                {waitlist.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <strong>{entry.client}</strong>
                    </td>
                    <td>{entry.service}</td>
                    <td>{entry.preferredWindow}</td>
                    <td>
                      <Badge tone={entry.status === 'Notificado' ? 'success' : 'warning'}>
                        {entry.status}
                      </Badge>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="bt-btn"
                        disabled={entry.status === 'Notificado'}
                        onClick={() =>
                          setWaitlist((prev) =>
                            prev.map((w) =>
                              w.id === entry.id ? { ...w, status: 'Notificado' } : w,
                            ),
                          )
                        }
                      >
                        {isEs ? 'Ofertar hueco' : 'Offer slot'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    );
  }

  if (section === 'messaging') {
    return (
      <section aria-labelledby="messaging-heading" className="bt-stack">
        <div className="bt-panel-header">
          <div>
            <h1 id="messaging-heading" className="bt-panel-title">
              {isEs ? 'WhatsApp y avisos automáticos' : 'WhatsApp & automated alerts'}
            </h1>
            <p className="bt-panel-subtitle">
              {isEs
                ? 'Reduce inasistencias con recordatorios automáticos por WhatsApp, correo y notificaciones push.'
                : 'Reduce no-shows with automated WhatsApp, email, and push reminders.'}
            </p>
          </div>
          <Badge tone="success">
            <BellIcon width={14} height={14} /> {rules.reduce((sum, r) => sum + r.sentToday, 0)}{' '}
            {isEs ? 'enviados hoy' : 'sent today'}
          </Badge>
        </div>

        <div className="bt-stack">
          {rules.map((rule) => (
            <article key={rule.id} className="bt-card">
              <div
                className="bt-row"
                style={{ justifyContent: 'space-between', marginBottom: '8px' }}
              >
                <div className="bt-row">
                  <Badge tone={rule.enabled ? 'success' : 'neutral'}>{rule.channel}</Badge>
                  <strong>{rule.trigger}</strong>
                </div>
                <div className="bt-row">
                  <span className="bt-panel-subtitle" style={{ fontSize: '0.84rem' }}>
                    {rule.sentToday} {isEs ? 'hoy' : 'today'}
                  </span>
                  <button
                    type="button"
                    className="bt-btn"
                    onClick={() =>
                      setRules((prev) =>
                        prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r)),
                      )
                    }
                  >
                    {rule.enabled
                      ? isEs
                        ? 'Activado'
                        : 'Enabled'
                      : isEs
                        ? 'Desactivado'
                        : 'Disabled'}
                  </button>
                </div>
              </div>
              <p className="bt-panel-subtitle" style={{ margin: 0 }}>
                {rule.template}
              </p>
            </article>
          ))}
        </div>
      </section>
    );
  }

  // settings
  return (
    <section aria-labelledby="settings-heading" className="bt-stack">
      <div className="bt-panel-header">
        <div>
          <h1 id="settings-heading" className="bt-panel-title">
            {isEs ? 'Configuración de tu barbería' : 'Barbershop settings'}
          </h1>
          <p className="bt-panel-subtitle">
            {isEs
              ? 'Personaliza tu enlace público de reservas, políticas de cancelación y suscripción.'
              : 'Customize your public booking link, cancellation policy, and subscription plan.'}
          </p>
        </div>
        <Badge tone="success">
          <SettingsIcon width={14} height={14} /> Plan Pro · Activo
        </Badge>
      </div>

      <div className="bt-grid-2">
        <form
          className="bt-card bt-stack"
          onSubmit={(e) => {
            e.preventDefault();
            setSettingsSaved(true);
          }}
        >
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
            {isEs ? 'Portal público de clientes' : 'Public booking portal'}
          </h2>
          <label className="bt-field">
            <span className="bt-label">{isEs ? 'Nombre comercial' : 'Business name'}</span>
            <input
              className="bt-input"
              value={shopName}
              onChange={(e) => {
                setShopName(e.target.value);
                setSettingsSaved(false);
              }}
            />
          </label>
          <label className="bt-field">
            <span className="bt-label">{isEs ? 'Enlace de reservas' : 'Booking URL slug'}</span>
            <input
              className="bt-input"
              value={publicSlug}
              onChange={(e) => {
                setPublicSlug(e.target.value);
                setSettingsSaved(false);
              }}
            />
          </label>
          <label className="bt-field">
            <span className="bt-label">
              {isEs
                ? 'Horas de anticipación para cancelar sin cargo'
                : 'Free cancellation window (hours)'}
            </span>
            <input
              className="bt-input"
              type="number"
              min={1}
              max={48}
              value={cancelWindowHours}
              onChange={(e) => {
                setCancelWindowHours(e.target.value);
                setSettingsSaved(false);
              }}
            />
          </label>
          <div className="bt-row">
            <button type="submit" className="bt-btn bt-btn-primary">
              {isEs ? 'Guardar cambios' : 'Save changes'}
            </button>
            <a className="bt-btn" href={`/book/${publicSlug}`}>
              {isEs ? 'Abrir portal de clientes' : 'Open client portal'}
            </a>
            <a className="bt-btn" href={`/tv/${publicSlug}`}>
              {isEs ? 'Abrir TV de sala' : 'Open Lobby TV'}
            </a>
            <a className="bt-btn" href={`/kiosk/${publicSlug}`}>
              {isEs ? 'Abrir Kiosko' : 'Open Kiosk'}
            </a>
          </div>
          {settingsSaved && (
            <p
              role="status"
              className="bt-panel-subtitle"
              style={{ color: 'var(--bt-success)', fontWeight: 600 }}
            >
              {isEs ? 'Cambios guardados correctamente.' : 'Settings saved successfully.'}
            </p>
          )}
        </form>

        <div className="bt-card bt-stack">
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
            {isEs ? 'Anticipo en línea (anti-inasistencia)' : 'Online deposit (anti no-show)'}
          </h2>
          <p className="bt-panel-subtitle" style={{ margin: 0 }}>
            {isEs
              ? 'Cobra una seña del 25% con tarjeta al reservar en línea; se descuenta del total en caja o se retiene si el cliente no asiste.'
              : 'Collect a 25% card deposit on online bookings; credited at checkout or forfeited on no-show.'}
          </p>
          <div className="bt-row" style={{ justifyContent: 'space-between' }}>
            <Badge tone="success">
              {isEs ? 'Activo · 25% (2500 bps)' : 'Active · 25% (2500 bps)'}
            </Badge>
            <span className="bt-code">
              {isEs ? 'Ej. corte $350 → seña $87.50' : 'e.g. $350 cut → $87.50 deposit'}
            </span>
          </div>
          <hr style={{ border: 0, borderTop: '1px solid var(--bt-border)', margin: '4px 0' }} />
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
            {isEs
              ? 'Seguridad, API Keys y Webhooks (Zapier / n8n)'
              : 'Security, API Keys & Webhooks'}
          </h2>
          <p className="bt-panel-subtitle" style={{ margin: 0 }}>
            {isEs
              ? 'Endpoints activos con FORCE RLS: /api/v1/iam/sessions (dispositivos), /api/v1/iam/recovery (recuperación/magic links), /api/v1/developer/api-keys y /api/v1/developer/webhooks.'
              : 'Active FORCE RLS endpoints: /api/v1/iam/sessions, /api/v1/iam/recovery, /api/v1/developer/api-keys, and /api/v1/developer/webhooks.'}
          </p>
          <div className="bt-row">
            <Badge tone="success">{isEs ? 'SSRF Guard HTTPS' : 'SSRF HTTPS Guard'}</Badge>
            <Badge tone="neutral">{isEs ? 'API Keys SHA-256' : 'SHA-256 API Keys'}</Badge>
          </div>
          <hr style={{ border: 0, borderTop: '1px solid var(--bt-border)', margin: '4px 0' }} />
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
            {isEs ? 'Tu plan BARBETHEUS' : 'Your BARBETHEUS plan'}
          </h2>
          <p className="bt-kpi-value">$890 MXN / mes</p>
          <p className="bt-panel-subtitle">
            {isEs
              ? 'Plan Pro · Hasta 3 sucursales, 15 barberos, recordatorios de WhatsApp, POS, comisiones e inventario.'
              : 'Pro Plan · Up to 3 branches, 15 barbers, WhatsApp reminders, POS, commissions, and inventory.'}
          </p>
          <div className="bt-row">
            <Badge tone="success">{isEs ? 'Al corriente' : 'Current'}</Badge>
            <Badge tone="neutral">
              {isEs ? 'Próximo cobro: 01 Ene 2027' : 'Next bill: Jan 1, 2027'}
            </Badge>
          </div>
        </div>
      </div>
    </section>
  );
}
