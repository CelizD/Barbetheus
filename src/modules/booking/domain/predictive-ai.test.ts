import { describe, expect, it } from 'vitest';
import { forecastHourlyDemand, predictNoShowRisk } from './predictive-ai';

describe('Predictive AI (No-Show Risk & Hourly Demand Forecast)', () => {
  it('flags high risk for repeat no-show client without deposit or confirmation', () => {
    const res = predictNoShowRisk({
      priorVisits: 4,
      priorNoShows: 2,
      priorLateCancellations: 2,
      leadTimeHours: 96,
      hasDepositPaid: false,
      isConfirmedViaWhatsApp: false,
    });
    expect(res.tier).toBe('high');
    expect(res.score).toBeGreaterThanOrEqual(60);
    expect(res.recommendedActions.length).toBeGreaterThanOrEqual(2);
  });

  it('scores low risk for loyal confirmed client with deposit paid', () => {
    const res = predictNoShowRisk({
      priorVisits: 10,
      priorNoShows: 0,
      priorLateCancellations: 0,
      leadTimeHours: 3,
      hasDepositPaid: true,
      isConfirmedViaWhatsApp: true,
    });
    expect(res.tier).toBe('low');
    expect(res.score).toBeLessThan(30);
  });

  it('scores medium risk for new walk-in/online client without confirmation', () => {
    const res = predictNoShowRisk({
      priorVisits: 0,
      priorNoShows: 0,
      priorLateCancellations: 0,
      leadTimeHours: 24,
      hasDepositPaid: false,
      isConfirmedViaWhatsApp: false,
    });
    expect(res.tier).toBe('medium');
  });

  it('forecasts peak and valley hours and handles empty history', () => {
    expect(forecastHourlyDemand([]).averageOccupancyPct).toBe(0);

    const forecast = forecastHourlyDemand([
      { hour: 10, bookingsCount: 1, capacity: 4 },
      { hour: 12, bookingsCount: 2, capacity: 4 },
      { hour: 17, bookingsCount: 4, capacity: 4 },
      { hour: 18, bookingsCount: 3, capacity: 4 },
    ]);
    expect(forecast.peakHours).toEqual([17, 18]);
    expect(forecast.valleyHours).toEqual([10]);
    expect(forecast.suggestion).toContain('10:00');
  });
});
