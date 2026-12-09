import { createHmac, timingSafeEqual } from 'node:crypto';

export interface UtcInterval {
  /** Inclusive start epoch ms */
  readonly startMs: number;
  /** Exclusive end epoch ms — half-open [start, end) per BR-011 */
  readonly endMs: number;
}

export interface ComputeSlotsInput {
  readonly workingWindows: readonly UtcInterval[];
  readonly blockedIntervals: readonly UtcInterval[];
  readonly serviceDurationMinutes: number;
  readonly bufferBeforeMinutes: number;
  readonly bufferAfterMinutes: number;
  readonly slotIncrementMinutes: number;
  readonly earliestStartMs: number;
}

export interface CandidateSlot {
  /** Service start (excluding bufferBefore) */
  readonly serviceStartMs: number;
  /** Service end (excluding bufferAfter) */
  readonly serviceEndMs: number;
  /** Total occupied range [serviceStart - bufferBefore, serviceEnd + bufferAfter) */
  readonly occupiedStartMs: number;
  readonly occupiedEndMs: number;
}

/**
 * Returns true when two half-open intervals [a.start, a.end) and [b.start, b.end) overlap (BR-011).
 * Contiguous intervals (a.end === b.start) do NOT overlap.
 */
export function intervalsOverlap(a: UtcInterval, b: UtcInterval): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

/**
 * Deterministically computes free slots for a single resource given working windows,
 * blocked intervals (closures, confirmed allocations, active holds), buffers, and step increment.
 */
export function computeAvailableSlots(input: ComputeSlotsInput): readonly CandidateSlot[] {
  const stepMs = Math.max(1, input.slotIncrementMinutes) * 60_000;
  const durationMs = input.serviceDurationMinutes * 60_000;
  const bufferBeforeMs = input.bufferBeforeMinutes * 60_000;
  const bufferAfterMs = input.bufferAfterMinutes * 60_000;

  if (durationMs <= 0) {
    return [];
  }

  const sortedWindows = [...input.workingWindows]
    .filter((w) => w.endMs > w.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const validBlocks = input.blockedIntervals.filter((b) => b.endMs > b.startMs);
  const results: CandidateSlot[] = [];

  for (const window of sortedWindows) {
    // Earliest service start inside this window must fit bufferBefore inside the window
    let cursor = Math.max(window.startMs + bufferBeforeMs, input.earliestStartMs);
    // Align cursor up to slot increment boundary relative to window start
    const offset = cursor - (window.startMs + bufferBeforeMs);
    if (offset > 0 && offset % stepMs !== 0) {
      cursor += stepMs - (offset % stepMs);
    }

    while (cursor + durationMs + bufferAfterMs <= window.endMs) {
      const occupied: UtcInterval = {
        startMs: cursor - bufferBeforeMs,
        endMs: cursor + durationMs + bufferAfterMs,
      };

      const conflict = validBlocks.some((block) => intervalsOverlap(occupied, block));
      if (!conflict) {
        results.push({
          serviceStartMs: cursor,
          serviceEndMs: cursor + durationMs,
          occupiedStartMs: occupied.startMs,
          occupiedEndMs: occupied.endMs,
        });
      }

      cursor += stepMs;
    }
  }

  return results;
}

export interface SlotTokenPayload {
  readonly tenantId: string;
  readonly branchId: string;
  readonly resourceId: string;
  readonly serviceId: string;
  readonly serviceVersionId: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly exp: number;
}

export function signSlotToken(payload: SlotTokenPayload, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySlotToken(
  token: string,
  secret: string,
  nowMs: number,
): SlotTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) {
    return null;
  }

  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as SlotTokenPayload;
    if (typeof decoded.exp !== 'number' || decoded.exp <= nowMs) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}
