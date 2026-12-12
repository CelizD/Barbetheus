import type { PoolClient } from 'pg';
import { AppError } from '@/shared/http/errors';
import { normalizeEmail, normalizePhone } from '../domain/mvp-customer';
import { findContactMatches, lockCustomerIdentity } from './customer-identity';

/** Never overwrite a profile from a reservation. A shared single contact is not proof of identity. */
export async function resolveBookingCustomer(
  client: PoolClient,
  tenantId: string,
  contact: {
    name: string;
    email?: string | undefined;
    phone?: string | undefined;
  },
): Promise<string | null> {
  await lockCustomerIdentity(client, tenantId);
  const email = normalizeEmail(contact.email);
  const phone = normalizePhone(contact.phone);
  const matches = await findContactMatches(client, tenantId, { email, phone });
  const exact = email && phone ? matches.filter((row) => row.email_match && row.phone_match) : [];
  if (matches.length >= 101 || exact.length > 1) return null; // ambiguous legacy duplicates: reserve, don't guess
  if (exact.length === 1 && exact[0]) return exact[0].id;
  if (
    (!email || !phone) &&
    matches.length === 1 &&
    matches[0] &&
    matches[0].full_name.trim().toLowerCase() === contact.name.trim().toLowerCase() &&
    (email
      ? matches[0].email_match && !normalizePhone(matches[0].phone)
      : matches[0].phone_match && !normalizeEmail(matches[0].email))
  )
    return matches[0].id;
  if (!email && !phone) return null; // no safe identity: retain appointment name only
  const result = await client.query<{ id: string }>(
    'INSERT INTO crm.customers(tenant_id,full_name,email,phone) VALUES($1,$2,$3,$4) RETURNING id',
    [tenantId, contact.name, email, phone],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new AppError('INTERNAL_ERROR');
  return id;
}
