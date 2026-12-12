import { expect, test } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:3101' });

test('PWA manifest icons are valid, and anonymous offline navigation never replays private pages', async ({
  page,
  context,
  request,
}) => {
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.start_url).toBe('/login');
  expect(manifest.scope).toBe('/');
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual([
    '192x192',
    '512x512',
    '512x512',
  ]);
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.ok()).toBe(true);
    const bytes = await response.body();
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const size = Number(icon.sizes.split('x')[0]);
    expect(bytes.readUInt32BE(16)).toBe(size);
    expect(bytes.readUInt32BE(20)).toBe(size);
  }

  await page.goto('/login');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  const cdp = await context.newCDPSession(page);
  const errors = await cdp.send('Page.getInstallabilityErrors');
  expect(errors.installabilityErrors).toEqual([]);

  // An upgrade discards only previous BARBETHEUS caches.
  const entries = await page.evaluate(async () => {
    const names = await caches.keys();
    const urls = await Promise.all(
      names.map(async (name) =>
        (await (await caches.open(name)).keys()).map((entry) => new URL(entry.url).pathname),
      ),
    );
    return urls.flat();
  });
  expect(entries).toEqual(['/offline.html']);
  await page.goto('/admin');
  await context.setOffline(true);
  await page.goto('/barber');
  await expect(page.getByRole('heading', { name: 'Sin conexión' })).toBeVisible();
  await expect(page.getByText('Mateo', { exact: false })).toHaveCount(0);
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Volver a intentar' }).click();
  await expect(page.getByRole('heading', { name: /Iniciar sesión en BARBETHEUS/i })).toBeVisible();
});

test('login remains usable at mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Instalar aplicación' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Crear cuenta en 2 minutos' })).toHaveCount(0);
  await expect(page.getByLabel('Correo electrónico')).toBeVisible();
  await expect(page.getByLabel('Contraseña')).toBeVisible();
  const sizes = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth,
  }));
  expect(sizes.page).toBeLessThanOrEqual(sizes.viewport);
});
