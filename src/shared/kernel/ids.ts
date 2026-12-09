import { randomUUID } from 'node:crypto';
import { z } from 'zod';

declare const brand: unique symbol;

export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type TenantId = Brand<string, 'TenantId'>;
export type BranchId = Brand<string, 'BranchId'>;
export type UserId = Brand<string, 'UserId'>;
export type RequestId = Brand<string, 'RequestId'>;

export const uuidSchema = z.string().uuid();

export function parseTenantId(value: string): TenantId {
  return uuidSchema.parse(value) as TenantId;
}

export function parseBranchId(value: string): BranchId {
  return uuidSchema.parse(value) as BranchId;
}

export function parseUserId(value: string): UserId {
  return uuidSchema.parse(value) as UserId;
}

export function createRequestId(candidate?: string | null): RequestId {
  if (candidate && /^[a-zA-Z0-9._-]{8,128}$/.test(candidate)) {
    return candidate as RequestId;
  }
  return randomUUID() as RequestId;
}
