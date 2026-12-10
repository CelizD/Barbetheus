import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const specPath = path.resolve(process.cwd(), 'docs/api/openapi.v1.yaml');
const raw = readFileSync(specPath, 'utf8');
const doc = parse(raw);

const errors = [];

if (!doc || typeof doc !== 'object') {
  errors.push('OpenAPI document must be a valid YAML object.');
}
if (typeof doc.openapi !== 'string' || !doc.openapi.startsWith('3.1.')) {
  errors.push(`Expected OpenAPI 3.1.x, got: ${String(doc.openapi)}`);
}
if (!doc.info?.title || !doc.info?.version) {
  errors.push('OpenAPI document must define info.title and info.version.');
}
if (!Array.isArray(doc.servers) || !doc.servers.some((s) => s.url === '/api/v1')) {
  errors.push('OpenAPI document must declare /api/v1 server base path (ADR-006).');
}

for (const requiredPath of [
  '/health',
  '/ready',
  '/iam/me',
  '/memberships',
  '/audit/events',
  '/branches',
  '/services',
  '/availability',
  '/customers',
  '/inventory',
  '/public/{slug}/catalog',
  '/reports',
  '/subscriptions',
  '/sync/changes',
  '/cron/dispatch-outbox',
  '/superadmin/tenants',
  '/superadmin/support-grants',
  '/sales/{saleId}/receipt',
]) {
  if (!doc.paths?.[requiredPath]?.get) {
    errors.push(`Missing GET operation for path ${requiredPath}.`);
  }
}

for (const requiredPostPath of [
  '/appointments',
  '/sales',
  '/cash-sessions',
  '/finance/journal-entries',
  '/commission-plans',
  '/commission-calculations',
  '/commission-batches',
  '/inventory/movements',
  '/inventory/transfers',
  '/messages/templates',
  '/messages/send',
  '/messages/outbox/dispatch',
  '/webhooks/provider',
  '/exports',
  '/subscriptions/check',
  '/sync/push',
  '/assistant/query',
  '/onboarding',
  '/cron/dispatch-outbox',
  '/gift-cards',
  '/gift-cards/{giftCardId}/redeem',
  '/promotions/evaluate',
  '/client-memberships',
  '/waitlist',
  '/waitlist/{entryId}/offer',
  '/reviews',
  '/superadmin/support-grants',
  '/push/subscriptions',
  '/sales/{saleId}/fiscal-invoice',
]) {
  if (!doc.paths?.[requiredPostPath]?.post) {
    errors.push(`Missing POST operation for path ${requiredPostPath}.`);
  }
}

for (const requiredSchema of [
  'ApiMeta',
  'CursorPage',
  'Money',
  'ErrorEnvelope',
  'VerifiedActor',
  'Membership',
  'AuditEvent',
]) {
  if (!doc.components?.schemas?.[requiredSchema]) {
    errors.push(`Missing canonical component schema: ${requiredSchema}.`);
  }
}

if (errors.length > 0) {
  console.error('OpenAPI validation failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.info(
  `OpenAPI 3.1 contract validated successfully: ${path.relative(process.cwd(), specPath)}`,
);
