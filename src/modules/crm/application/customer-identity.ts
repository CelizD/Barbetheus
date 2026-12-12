import type { PoolClient } from 'pg';
import { normalizeEmail, normalizePhone } from '../domain/mvp-customer';

/** Lock order: booking location first (when applicable), then CRM tenant lock. */
export async function lockCustomerIdentity(client: PoolClient, tenantId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('mvp-crm:' || $1::text, 0))", [
    tenantId,
  ]);
}

export async function findContactMatches(
  client: PoolClient,
  tenantId: string,
  contact: {
    email?: string | null | undefined;
    phone?: string | null | undefined;
  },
  excludeId: string | null = null,
) {
  const email = normalizeEmail(contact.email);
  const phone = normalizePhone(contact.phone);
  const result = await client.query<{
    id: string;
    full_name: string;
    email: string | null;
    phone: string | null;
    email_match: boolean;
    phone_match: boolean;
  }>(
    `SELECT id, full_name, email, phone,
       ($2::text IS NOT NULL AND lower(trim(coalesce(email,'')))=$2) AS email_match,
       ($3::text IS NOT NULL AND regexp_replace(coalesce(phone,''),'[^0-9]','','g')=$3) AS phone_match
     FROM crm.customers
     WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL
       AND ($4::uuid IS NULL OR id<>$4)
       AND (($2::text IS NOT NULL AND lower(trim(coalesce(email,'')))=$2)
         OR ($3::text IS NOT NULL AND regexp_replace(coalesce(phone,''),'[^0-9]','','g')=$3))
     ORDER BY id LIMIT 101`,
    [tenantId, email, phone, excludeId],
  );
  return result.rows;
}
