export interface NoShowRiskInput {
  readonly priorVisits: number;
  readonly priorNoShows: number;
  readonly priorLateCancellations: number;
  readonly leadTimeHours: number;
  readonly hasDepositPaid: boolean;
  readonly isConfirmedViaWhatsApp: boolean;
}

export interface NoShowRiskPrediction {
  readonly score: number;
  readonly tier: 'low' | 'medium' | 'high';
  readonly recommendedActions: readonly string[];
}

export interface HourlyDemandPoint {
  readonly hour: number;
  readonly bookingsCount: number;
  readonly capacity: number;
}

export interface HourlyDemandForecast {
  readonly peakHours: readonly number[];
  readonly valleyHours: readonly number[];
  readonly averageOccupancyPct: number;
  readonly suggestion: string;
}

/**
 * Deterministic predictive scoring model for appointment no-show risk (0–100).
 */
export function predictNoShowRisk(input: NoShowRiskInput): NoShowRiskPrediction {
  let score = 15;

  if (input.priorVisits === 0) {
    score += 18;
  } else {
    const noShowRatio = input.priorNoShows / Math.max(1, input.priorVisits);
    score += Math.round(noShowRatio * 60);
  }

  score += Math.min(24, Math.max(0, input.priorLateCancellations) * 8);

  if (input.leadTimeHours >= 72) {
    score += 12;
  } else if (input.leadTimeHours <= 4) {
    score -= 6;
  }

  if (input.hasDepositPaid) {
    score -= 35;
  }
  if (input.isConfirmedViaWhatsApp) {
    score -= 18;
  }

  const clamped = Math.max(0, Math.min(100, score));
  const tier: 'low' | 'medium' | 'high' = clamped >= 60 ? 'high' : clamped >= 30 ? 'medium' : 'low';

  const recommendedActions: string[] = [];
  if (tier === 'high') {
    if (!input.hasDepositPaid) {
      recommendedActions.push('Solicitar anticipo en línea para confirmar el espacio.');
    }
    if (!input.isConfirmedViaWhatsApp) {
      recommendedActions.push('Enviar confirmación automática por WhatsApp 24h y 2h antes.');
    }
    recommendedActions.push('Mantener lista de espera activa en esa franja horaria.');
  } else if (tier === 'medium') {
    if (!input.isConfirmedViaWhatsApp) {
      recommendedActions.push('Enviar recordatorio interactivo por WhatsApp 24h antes.');
    }
  } else {
    recommendedActions.push('Riesgo bajo: mantener recordatorio estándar.');
  }

  return { score: clamped, tier, recommendedActions };
}

/**
 * Forecasts peak and valley hours from historical hourly occupancy to guide staffing and promos.
 */
export function forecastHourlyDemand(points: readonly HourlyDemandPoint[]): HourlyDemandForecast {
  if (points.length === 0) {
    return {
      peakHours: [],
      valleyHours: [],
      averageOccupancyPct: 0,
      suggestion: 'Sin historial suficiente para pronosticar demanda horaria.',
    };
  }

  const withPct = points.map((p) => ({
    hour: p.hour,
    pct: p.capacity > 0 ? Math.min(100, Math.round((p.bookingsCount / p.capacity) * 100)) : 0,
  }));

  const averageOccupancyPct = Math.round(
    withPct.reduce((sum, item) => sum + item.pct, 0) / withPct.length,
  );
  const peakHours = withPct.filter((p) => p.pct >= 75).map((p) => p.hour);
  const valleyHours = withPct.filter((p) => p.pct <= 35).map((p) => p.hour);

  const suggestion =
    valleyHours.length > 0
      ? `Activar promoción de horario valle (-15%) en horas: ${valleyHours.map((h) => `${h}:00`).join(', ')}.`
      : 'Ocupación equilibrada: enfoca campañas en clientes inactivos (+60 días).';

  return { peakHours, valleyHours, averageOccupancyPct, suggestion };
}
