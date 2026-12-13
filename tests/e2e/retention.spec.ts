import { expect, test } from '@playwright/test';

// Browser-only API boundary fixtures. Real persistence and authorization are covered by T-DB.
test('owner CRM retention dashboard and draft are accessible on desktop and mobile', async ({
  page,
}, testInfo) => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const branchId = '22222222-2222-4222-8222-222222222222';
  const alert = {
    id: '33333333-3333-4333-8333-333333333333',
    appointmentId: '44444444-4444-4444-8444-444444444444',
    fullName: 'Cliente de prueba',
    phone: '+525500000001',
    marketingConsent: true,
    version: 1,
    intervalDays: 15,
    branchName: 'Sucursal de prueba',
    lastVisitDate: '2026-12-01',
    daysSince: 18,
    recommendedInterval: 15,
    status: 'pending',
    snoozedUntil: null,
    contactedAt: null,
    contactAvailable: true,
  };
  await page.addInitScript(
    ({ tenantId, branchId }) => {
      sessionStorage.setItem(
        'barbetheus_active_session_v1',
        JSON.stringify({
          tenantId,
          branchId,
          businessName: 'Barbería de prueba',
          roleCode: 'owner',
        }),
      );
    },
    { tenantId, branchId },
  );
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown;
    if (path.endsWith('/iam/me')) data = { tenantId, role: 'owner', mfaVerified: true };
    else if (path.endsWith('/branches'))
      data = [
        {
          id: branchId,
          tenantId,
          name: 'Sucursal de prueba',
          timeZone: 'America/Tijuana',
          currency: 'MXN',
          status: 'active',
        },
      ];
    else if (path.endsWith('/appointments')) data = { appointments: [] };
    else if (path.endsWith('/customers')) data = [];
    else if (path.endsWith('/retention'))
      data = {
        settings: { enabled: true, intervalDays: 30, serviceIds: ['service-test'] },
        services: [{ id: 'service-test', name: 'Corte', status: 'published' }],
        counts: { pending: 1, soon: 0, contacted: 0, snoozed: 0, blocked: 0 },
        alerts: [alert],
        customers: [],
        nextCursor: null,
      };
    else if (path.endsWith('/retention/action')) {
      expect(route.request().postDataJSON()).toMatchObject({
        action: 'prepare',
        customerId: alert.id,
        appointmentId: alert.appointmentId,
      });
      data = {
        phone: '525500000001',
        message: 'Hola, cliente de prueba. ¿Agendamos tu próximo corte?',
      };
    } else {
      await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND' } } });
      return;
    }
    await route.fulfill({ status: 200, json: { data } });
  });
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Clientes y CRM', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Fidelización de clientes' });
  await expect(
    panel.getByRole('heading', { name: 'Cliente de prueba', exact: true }),
  ).toBeVisible();
  await testInfo.attach('retention-desktop', {
    body: await panel.screenshot(),
    contentType: 'image/png',
  });
  await panel.getByRole('button', { name: 'Preparar mensaje' }).click();
  await expect(panel.getByRole('textbox', { name: 'Mensaje para' })).toHaveValue(/Hola/);
  const link = panel.getByRole('link', { name: 'Abrir WhatsApp' });
  await expect(link).toHaveAttribute('href', /^https:\/\/wa\.me\/525500000001\?text=/);
  await expect(panel.getByRole('button', { name: 'Registrar contacto' })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    panel.getByRole('heading', { name: 'Cliente de prueba', exact: true }),
  ).toBeVisible();
  const dimensions = await panel.evaluate((e) => ({
    width: e.clientWidth,
    scrollWidth: e.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width + 2);
  await testInfo.attach('retention-mobile', {
    body: await panel.screenshot(),
    contentType: 'image/png',
  });
});
