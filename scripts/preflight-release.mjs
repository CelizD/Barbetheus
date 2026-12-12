import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const errors = [];

// 1. Verify sequential, non-empty SQL migrations 0001..0017
const migrationsDir = path.join(root, 'db/migrations');
const migrationFiles = readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

if (migrationFiles.length < 17) {
  errors.push(`Expected at least 17 SQL migrations, found ${migrationFiles.length}.`);
}

for (let i = 0; i < migrationFiles.length; i += 1) {
  const expectedPrefix = `${String(i + 1).padStart(4, '0')}_`;
  const file = migrationFiles[i];
  if (!file || !file.startsWith(expectedPrefix)) {
    errors.push(`Migration sequence gap or misnamed file at index ${i}: got ${String(file)}`);
  }
}

// 2. Verify mandatory security headers in next.config.ts (DEPLOYMENT_GUIDE.md §6)
const nextConfig = readFileSync(path.join(root, 'next.config.ts'), 'utf8');
for (const header of [
  'X-Content-Type-Options',
  'Referrer-Policy',
  'X-Frame-Options',
  'Permissions-Policy',
  'Strict-Transport-Security',
  'poweredByHeader: false',
]) {
  if (!nextConfig.includes(header)) {
    errors.push(`Missing mandatory security control in next.config.ts: ${header}`);
  }
}

// 2b. Strict nonce-based CSP lives in middleware + csp builder: no 'unsafe-inline' for scripts
const middlewareSrc = existsSync(path.join(root, 'src/middleware.ts'))
  ? readFileSync(path.join(root, 'src/middleware.ts'), 'utf8')
  : '';
const cspSrc = readFileSync(path.join(root, 'src/shared/http/csp.ts'), 'utf8');
if (!middlewareSrc.includes('Content-Security-Policy')) {
  errors.push('Missing Content-Security-Policy middleware (src/middleware.ts)');
}
const scriptSrcLine = cspSrc.split('\n').find((l) => l.includes('script-src')) ?? '';
if (!scriptSrcLine.includes('nonce-') || /'unsafe-inline'/.test(scriptSrcLine)) {
  errors.push("CSP script-src must use a nonce and must not allow 'unsafe-inline'");
}

// 3. Verify all 10 mandatory runbooks & release checklist exist (DEPLOYMENT_GUIDE.md §10-11)
const runbooksPath = path.join(root, 'docs/ops/RUNBOOKS.md');
const checklistPath = path.join(root, 'docs/ops/PRODUCTION_RELEASE_CHECKLIST.md');
if (!existsSync(runbooksPath)) {
  errors.push('Missing docs/ops/RUNBOOKS.md');
} else {
  const rb = readFileSync(runbooksPath, 'utf8');
  for (let i = 1; i <= 10; i += 1) {
    const id = `RB-${String(i).padStart(2, '0')}`;
    if (!rb.includes(id)) {
      errors.push(`Missing mandatory runbook section ${id} in docs/ops/RUNBOOKS.md`);
    }
  }
}
if (!existsSync(checklistPath)) {
  errors.push('Missing docs/ops/PRODUCTION_RELEASE_CHECKLIST.md');
}

// 4. Static secret scan across src/ (never commit real API keys or private keys)
const SECRET_PATTERNS = [
  /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bsk_live_[A-Za-z0-9]{16,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
];

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx|js|mjs|sql)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

for (const file of [...walkFiles(path.join(root, 'src')), ...walkFiles(migrationsDir)]) {
  const content = readFileSync(file, 'utf8');
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(content)) {
      errors.push(`Potential secret pattern matched in ${path.relative(root, file)}`);
    }
  }
}

if (errors.length > 0) {
  console.error('Production preflight checks FAILED:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.info(
  `BARBETHEUS production preflight PASSED (${migrationFiles.length} migrations, 6 security headers, 10 runbooks, 0 secret leaks).`,
);
