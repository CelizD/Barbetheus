import { describe, expect, it } from 'vitest';
import { mvpServiceSchema } from './mvp-catalog';
const id = '11111111-1111-4111-8111-111111111111';
const valid = {
  id,
  name: 'Corte',
  description: '',
  category: 'haircut',
  active: true,
  durationMinutes: 30,
  priceMinor: 25050,
  resourceIds: [id],
};
describe('MVP catalogue', () => {
  it('accepts integer minor units and bounded duration', () =>
    expect(mvpServiceSchema.safeParse(valid).success).toBe(true));
  it('rejects fractional money, invalid durations and duplicate barber IDs', () => {
    for (const bad of [
      { priceMinor: 25.5 },
      { priceMinor: -1 },
      { durationMinutes: 0 },
      { resourceIds: [id, id] },
      { category: 'unknown' },
    ])
      expect(mvpServiceSchema.safeParse({ ...valid, ...bad }).success).toBe(false);
  });
});
