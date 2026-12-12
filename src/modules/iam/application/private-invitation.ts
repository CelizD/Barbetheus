import type { PoolClient } from 'pg';
import { generateActionToken } from '../domain/security-tokens';

export interface OwnerInvitation {
  readonly email: string;
  readonly token: string;
  readonly tokenHash: string;
}

export async function issueOwnerInvitation(
  client: PoolClient,
  tenantId: string,
  userId: string,
  email: string,
): Promise<OwnerInvitation> {
  const { token, tokenHash } = generateActionToken();
  await client.query(
    `UPDATE iam.auth_action_tokens SET consumed_at = now()
     WHERE tenant_id = $1 AND user_id = $2 AND token_type = 'password_reset' AND consumed_at IS NULL`,
    [tenantId, userId],
  );
  await client.query(
    `INSERT INTO iam.auth_action_tokens (tenant_id, user_id, email, token_type, token_hash, expires_at)
     VALUES ($1, $2, $3, 'password_reset', $4, now() + interval '30 minutes')`,
    [tenantId, userId, email, tokenHash],
  );
  return { email, token, tokenHash };
}
