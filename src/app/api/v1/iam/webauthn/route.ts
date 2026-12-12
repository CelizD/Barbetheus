import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  deleteWebAuthnCredential,
  issueWebAuthnChallenge,
  listWebAuthnCredentials,
  registerWebAuthnCredential,
} from '@/modules/iam/application/wave7-webauthn-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

const registerSchema = z.object({
  credentialId: z.string().trim().min(16).max(512),
  publicKeyB64: z.string().trim().min(32).max(2048),
  deviceName: z.string().trim().min(2).max(120).optional(),
});

const deleteSchema = z.object({
  id: z.string().uuid(),
});

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const items = await listWebAuthnCredentials(pool, actor);
    const url = new URL(request.url);
    const challenge = issueWebAuthnChallenge(url.hostname || 'barbetheus.app');
    return jsonSuccess({ items, challenge }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const item = await registerWebAuthnCredential(pool, actor, parsed.data);
    return jsonSuccess({ item }, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function DELETE(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = deleteSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const result = await deleteWebAuthnCredential(pool, actor, parsed.data.id);
    return jsonSuccess(result, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
