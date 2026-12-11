'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { BrandMark } from '@/ui/components/Icons';
import { Badge } from '@/ui/components/Badge';

export interface MarketplaceShop {
  readonly slug: string;
  readonly brandName: string;
  readonly defaultCurrency: string;
  readonly defaultTimezone: string;
  readonly branchCount: number;
  readonly serviceCount: number;
}

export interface MarketplaceDirectoryProps {
  readonly initialShops?: readonly MarketplaceShop[];
}

export function MarketplaceDirectory({ initialShops = [] }: MarketplaceDirectoryProps) {
  const [query, setQuery] = useState('');
  const [shops, setShops] = useState<readonly MarketplaceShop[]>(initialShops);
  const [loading, setLoading] = useState(initialShops.length === 0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/v1/public/marketplace?q=${encodeURIComponent(query.trim())}`,
        );
        if (!res.ok) {
          throw new Error('No se pudo cargar el directorio de barberías.');
        }
        const json = (await res.json()) as { data?: { items?: MarketplaceShop[] } };
        if (active) {
          setShops(json.data?.items ?? []);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Error al consultar el directorio.');
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [query]);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', color: 'var(--text)' }}>
      <header
        style={{
          borderBottom: '1px solid var(--border)',
          padding: '1rem 1.5rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          maxWidth: 1120,
          margin: '0 auto',
        }}
      >
        <Link
          href="/"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.6rem',
            fontWeight: 700,
            letterSpacing: '-0.02em',
            textDecoration: 'none',
            color: 'var(--text)',
          }}
        >
          <BrandMark width={24} height={24} />
          <span>BARBETHEUS</span>
        </Link>
        <nav style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <Link href="/login" className="bt-btn bt-btn-ghost">
            Iniciar sesión
          </Link>
          <Link href="/onboarding" className="bt-btn bt-btn-primary">
            Registrar mi barbería
          </Link>
        </nav>
      </header>

      <main style={{ maxWidth: 1120, margin: '0 auto', padding: '3rem 1.5rem 4rem' }}>
        <div className="bt-stack" style={{ gap: '1.5rem' }}>
          <div>
            <Badge tone="success">Marketplace BARBETHEUS</Badge>
            <h1
              style={{
                margin: '0.75rem 0 0.5rem',
                fontSize: 'clamp(2rem, 4vw, 2.75rem)',
                letterSpacing: '-0.03em',
                lineHeight: 1.08,
              }}
            >
              Encuentra tu barbería y reserva en menos de 2 minutos
            </h1>
            <p className="bt-muted" style={{ maxWidth: 640, margin: 0 }}>
              Explora barberías verificadas que operan con agenda en tiempo real, portal de
              clientes, tarjeta de sellos digital y confirmación inmediata.
            </p>
          </div>

          <div className="bt-row" style={{ maxWidth: 540 }}>
            <label className="bt-field" style={{ flex: 1 }}>
              <span className="bt-label">Buscar barbería por nombre o identificador</span>
              <input
                type="search"
                className="bt-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ej. Barbería Norte, Roma, Estudio..."
              />
            </label>
          </div>

          {error && (
            <div role="alert" className="bt-status-box">
              <Badge tone="danger">Error</Badge>
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <p className="bt-muted">Cargando barberías activas…</p>
          ) : shops.length === 0 ? (
            <div
              className="bt-card bt-stack"
              style={{ padding: '2rem', alignItems: 'flex-start', gap: '0.75rem' }}
            >
              <h2 style={{ margin: 0, fontSize: '1.15rem' }}>
                No encontramos barberías con esa búsqueda
              </h2>
              <p className="bt-muted" style={{ margin: 0 }}>
                Prueba con otro nombre o registra tu propia barbería en el directorio público.
              </p>
              <Link href="/onboarding" className="bt-btn bt-btn-primary">
                Crear cuenta de barbería
              </Link>
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
                gap: '1.25rem',
              }}
            >
              {shops.map((shop) => (
                <article
                  key={shop.slug}
                  className="bt-card bt-stack"
                  style={{
                    justifyContent: 'space-between',
                    gap: '1rem',
                    padding: '1.35rem',
                  }}
                >
                  <div className="bt-stack" style={{ gap: '0.45rem' }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                      }}
                    >
                      <h2 style={{ margin: 0, fontSize: '1.15rem', letterSpacing: '-0.02em' }}>
                        {shop.brandName}
                      </h2>
                      <Badge tone="neutral">{shop.defaultCurrency}</Badge>
                    </div>
                    <p className="bt-muted" style={{ margin: 0, fontSize: '0.875rem' }}>
                      /{shop.slug} · {shop.branchCount}{' '}
                      {shop.branchCount === 1 ? 'sucursal' : 'sucursales'} · {shop.serviceCount}{' '}
                      {shop.serviceCount === 1 ? 'servicio' : 'servicios'}
                    </p>
                  </div>

                  <div className="bt-row" style={{ gap: '0.5rem' }}>
                    <Link
                      href={`/book/${shop.slug}`}
                      className="bt-btn bt-btn-primary"
                      style={{ flex: 1, justifyContent: 'center' }}
                    >
                      Reservar cita
                    </Link>
                    <Link
                      href={`/book/${shop.slug}/client`}
                      className="bt-btn bt-btn-ghost"
                      style={{ justifyContent: 'center' }}
                    >
                      Mi portal
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
