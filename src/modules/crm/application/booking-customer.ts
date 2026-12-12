import type { PoolClient } from 'pg';
import { AppError } from '@/shared/http/errors';

/** Caller holds the location lock; do not overwrite or merge existing CRM identity. */
export async function resolveBookingCustomer(client: PoolClient, tenantId: string, contact: {
  name: string; email?: string | undefined; phone?: string | undefined;
}) {
  const email = contact.email?.trim().toLowerCase() || null;
  const phone = contact.phone?.replace(/[^0-9+]/g,'') || null;
  if (email && phone) {
    const existing=await client.query<{id:string}>(
      `SELECT id FROM crm.customers WHERE tenant_id=$1 AND lower(email)=$2
       AND regexp_replace(phone,'[^0-9+]','','g')=$3 AND status='active' AND deleted_at IS NULL ORDER BY created_at,id LIMIT 2`,[tenantId,email,phone]);
    if (existing.rows.length===1 && existing.rows[0]) return existing.rows[0].id;
  }
  const result=await client.query<{id:string}>(
    'INSERT INTO crm.customers(tenant_id,full_name,email,phone) VALUES($1,$2,$3,$4) RETURNING id',[tenantId,contact.name,email,phone]);
  const id=result.rows[0]?.id;
  if(!id) throw new AppError('INTERNAL_ERROR');
  return id;
}
