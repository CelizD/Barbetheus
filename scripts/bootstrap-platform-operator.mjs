// Trusted database administrator only. Never exposed as an HTTP endpoint.
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const email = process.argv[2]?.trim().toLowerCase();
const connectionString = process.env.DIRECT_DATABASE_URL;
if (
  !email ||
  !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
  !connectionString ||
  process.stdin.isTTY
) {
  console.error(
    'Usage: pipe a private password from a trusted secret source into node scripts/bootstrap-platform-operator.mjs EMAIL (DIRECT_DATABASE_URL required).',
  );
  process.exit(1);
}
const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
const common = [
  'password',
  'password1',
  'contrasena',
  'contrasena1',
  '1234567890',
  '0123456789',
  'qwertyuiop',
  'barbetheus',
  'barberia123',
  'iloveyou123',
];
if (
  password.length < 16 ||
  password.length > 128 ||
  new Set(password).size < 4 ||
  common.includes(password.toLowerCase())
) {
  console.error('A strong operator password of 16–128 characters is required.');
  process.exit(1);
}
const salt = randomBytes(16).toString('hex');
const hash = 'scrypt$' + salt + '$' + scryptSync(password, salt, 64).toString('hex');
const tenantId = randomUUID();
const userId = randomUUID();
const roleId = randomUUID();
const pool = new pg.Pool({ connectionString });
let client;
try {
  client = await pool.connect();
  await client.query('BEGIN');
  await client.query("INSERT INTO iam.tenants(id,slug,name) VALUES($1,$2,'Volantius Platform')", [
    tenantId,
    'volantius-platform-' + tenantId,
  ]);
  await client.query(
    "INSERT INTO iam.users_profile(id,display_name) VALUES($1,'Volantius Operator')",
    [userId],
  );
  await client.query(
    "INSERT INTO iam.roles(id,tenant_id,code,name,is_system) VALUES($1,$2,'volantius_support','Platform operator',true)",
    [roleId, tenantId],
  );
  await client.query(
    "INSERT INTO iam.memberships(tenant_id,user_id,role_id,status) VALUES($1,$2,$3,'active')",
    [tenantId, userId, roleId],
  );
  await client.query(
    "INSERT INTO iam.staff_credentials(tenant_id,user_id,email,password_hash,role_code,active) VALUES($1,$2,$3,$4,'volantius_support',true)",
    [tenantId, userId, email, hash],
  );
  await client.query('COMMIT');
  console.log(JSON.stringify({ userId, tenantId }));
} catch {
  if (client) await client.query('ROLLBACK').catch(() => undefined);
  console.error('Operator provisioning failed; verify migrations, privileges and unique email.');
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end();
}
