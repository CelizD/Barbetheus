import { expect, test } from '@playwright/test';

test.describe('BARBETHEUS Real-Browser E2E Suite (Chromium)', () => {
  test('serves home page, PWA manifest, Service Worker, and /api/v1/health', async ({
    page,
    request,
  }) => {
    await page.goto('/');
    await expect(
      page.getByRole('heading', { level: 1, name: /operar y hacer crecer tu barbería/i }),
    ).toBeVisible();
    const mainNav = page.getByRole('navigation', { name: 'Navegación principal' });
    await expect(
      mainNav.getByRole('link', { name: 'Consola Operativa', exact: true }),
    ).toBeVisible();
    await expect(mainNav.getByRole('link', { name: 'Super-Admin', exact: true })).toBeVisible();

    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifestJson = (await manifestRes.json()) as { short_name: string; display: string };
    expect(manifestJson.short_name).toBe('BARBETHEUS');
    expect(manifestJson.display).toBe('standalone');

    const swRes = await request.get('/sw.js');
    expect(swRes.status()).toBe(200);
    expect(await swRes.text()).toContain('barbetheus-shell-v1');

    const healthRes = await request.get('/api/v1/health');
    expect(healthRes.status()).toBe(200);
  });

  test('walks through /onboarding 3-step wizard and /login MFA step in real Chromium', async ({
    page,
  }) => {
    await page.goto('/onboarding');
    await expect(
      page.getByRole('heading', { level: 1, name: /Alta rápida de Barbería/i }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect(page.getByLabel('Nombre de la sucursal')).toBeVisible();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect(page.getByLabel('Primer servicio')).toBeVisible();

    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1, name: /Iniciar sesión/i })).toBeVisible();
    await page
      .getByLabel('Token de sesión emitido (solo en memoria)')
      .fill('opaque-demo-token-123456');
    await page.getByRole('button', { name: 'Continuar a MFA' }).click();
    await expect(page.getByLabel('Código TOTP de 6 dígitos')).toBeVisible();
  });

  test('navigates /admin operational workspaces and /superadmin governance console', async ({
    page,
  }) => {
    await page.goto('/admin');
    await expect(page.getByRole('navigation', { name: 'Navegación administrativa' })).toBeVisible();
    await page.getByRole('button', { name: 'POS y caja' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Punto de venta y caja' }),
    ).toBeVisible();

    await page.goto('/superadmin');
    await expect(
      page.getByRole('heading', { level: 1, name: /Volantius Super-Admin/i }),
    ).toBeVisible();
    await expect(page.getByText('Barbería Central MX')).toBeVisible();
  });
});
