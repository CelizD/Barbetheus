import { readFileSync, readdirSync } from 'node:fs';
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

// --- Contract drift guard (AGENTS.md §9): every implemented route is documented and vice versa ---
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const routesRoot = path.resolve(process.cwd(), 'src/app/api/v1');

function collectRoutes(dir, prefix = '') {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const segment = entry.name.replace(/^\[(\w+)\]$/, '{$1}');
      found.push(...collectRoutes(path.join(dir, entry.name), `${prefix}/${segment}`));
    } else if (entry.name === 'route.ts') {
      const source = readFileSync(path.join(dir, entry.name), 'utf8');
      for (const m of source.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)) {
        found.push(`${m[1].toLowerCase()} ${prefix || '/'}`);
      }
    }
  }
  return found;
}

const implemented = new Set(collectRoutes(routesRoot));
const documented = new Set();
for (const [route, item] of Object.entries(doc.paths ?? {})) {
  for (const method of HTTP_METHODS) {
    if (item?.[method]) documented.add(`${method} ${route}`);
  }
}
for (const op of implemented) {
  if (!documented.has(op)) errors.push(`Route implemented but undocumented in OpenAPI: ${op}.`);
}
for (const op of documented) {
  if (!implemented.has(op)) errors.push(`Operation documented but no route implements it: ${op}.`);
}

const seenOperationIds = new Set();
for (const [route, item] of Object.entries(doc.paths ?? {})) {
  for (const method of HTTP_METHODS) {
    const id = item?.[method]?.operationId;
    if (!id) {
      if (item?.[method]) errors.push(`Missing operationId for ${method} ${route}.`);
      continue;
    }
    if (seenOperationIds.has(id)) errors.push(`Duplicate operationId: ${id}.`);
    seenOperationIds.add(id);
  }
}

for (const m of raw.matchAll(/\$ref:\s*'#\/([^']+)'/g)) {
  let node = doc;
  for (const part of m[1].split('/')) node = node?.[part];
  if (node === undefined) errors.push(`Unresolvable $ref: #/${m[1]}.`);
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
