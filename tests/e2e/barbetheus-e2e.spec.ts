import { expect, test } from '@playwright/test';

test.describe('BARBETHEUS Real-Browser E2E Suite (Chromium)', () => {
  test('serves home page, PWA manifest, Service Worker, and /api/v1/health', async ({
    page,
    request,
  }) => {
    const home = await page.goto('/');
    const csp = home?.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com");
    expect(csp).toContain("font-src 'self' data: https://fonts.gstatic.com");
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    await expect(
      page.getByRole('heading', { level: 1, name: /operar y hacer crecer tu barbería/i }),
    ).toBeVisible();
    const mainNav = page.getByRole('navigation', { name: 'Navegación principal' });
    await expect(mainNav.getByRole('link', { name: 'Iniciar sesión', exact: true })).toBeVisible();
    await expect(
      mainNav.getByRole('link', { name: 'Crear mi barbería', exact: true }),
    ).toBeVisible();
    await expect(mainNav.getByRole('link', { name: 'Super-Admin', exact: true })).toHaveCount(0);

    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifestJson = (await manifestRes.json()) as { short_name: string; display: string };
    expect(manifestJson.short_name).toBe('BARBETHEUS');
    expect(manifestJson.display).toBe('standalone');

    const swRes = await request.get('/sw.js');
    expect(swRes.status()).toBe(200);
    expect(await swRes.text()).toContain('barbetheus-pwa-static-v2');

    const healthRes = await request.get('/api/v1/health');
    expect(healthRes.status()).toBe(200);
  });

  test('walks through /onboarding 3-step wizard and /login role & MFA steps in real Chromium', async ({
    page,
  }) => {
    await page.goto('/onboarding');
    await expect(
      page.getByRole('heading', { level: 1, name: /Alta rápida de Barbería/i }),
    ).toBeVisible();
    await page.getByLabel('Nombre de la barbería').fill('Barbería Norte');
    await page.getByLabel('Identificador público (slug)').fill('barberia-norte');
    await page.getByLabel('Nombre del propietario').fill('Alex');
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect(page.getByLabel('Nombre de la sucursal')).toBeVisible();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect(page.getByLabel('Primer servicio')).toBeVisible();
    await expect(page.getByRole('radio', { name: /Growth/i })).toBeVisible();
    await page.getByRole('radio', { name: /Growth/i }).check();

    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1, name: /Iniciar sesión/i })).toBeVisible();
    await expect(page.getByLabel('Correo electrónico')).toBeVisible();
    await expect(page.getByLabel('Contraseña')).toBeVisible();
    // The authenticator field only appears when the server demands it (never a fake MFA step)
    await expect(page.getByLabel('Código TOTP de 6 dígitos')).toHaveCount(0);

    await page.getByRole('link', { name: '¿Olvidaste tu contraseña?' }).click();
    await expect(page).toHaveURL(/\/recover$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Recuperar acceso' })).toBeVisible();
    await expect(page.getByLabel('Correo electrónico')).toBeVisible();

    await page.goto('/security');
    await expect(page.getByText('No hay una sesión activa')).toBeVisible();
  });

  test('navigates /admin operational workspaces, /barber station, /reception desk, and /superadmin', async ({
    page,
  }) => {
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Accede a tu barbería' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Iniciar sesión' })).toBeVisible();
    await expect(page.getByText('Sucursal Roma Norte')).toHaveCount(0);

    await page.goto('/barber');
    await expect(page.getByRole('heading', { level: 1, name: 'Mi agenda' })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Inicia sesión' })).toBeVisible();
    await expect(page.getByText('Mateo R.')).toHaveCount(0);
    await page.goto('/reception');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Agenda de recepción' }),
    ).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Inicia sesión' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Registrar llegada' })).toHaveCount(0);
    await page.goto('/tv/synthetic-unknown-shop');
    await expect(page.getByRole('heading', { name: 'Pantalla de turnos' })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Inicia sesión' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'En atención' })).toHaveCount(0);
    await page.goto('/book/synthetic-unknown-shop/client');
    await expect(page.getByRole('status').filter({ hasText: 'no está habilitada' })).toBeVisible();
    const kiosk = await page.goto('/kiosk/synthetic-unknown-shop');
    expect(kiosk?.status()).toBe(404);
    await expect(page.getByRole('button', { name: 'Confirmar reserva' })).toHaveCount(0);
    await page.goto('/superadmin');
    await expect(
      page.getByRole('heading', { level: 1, name: /Volantius Super-Admin/i }),
    ).toBeVisible();
    await expect(page.getByText('Barbería Central MX')).toHaveCount(0);
    await expect(page.getByText('Sin conexión')).toBeVisible();
  });
});
