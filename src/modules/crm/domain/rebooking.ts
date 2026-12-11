export interface CutRecipe {
  readonly clipperGuard: string;
  readonly topStyle: string;
  readonly beardStyle: string;
  readonly productNote: string;
}

export type RebookingStatus = 'on_track' | 'due_soon' | 'overdue';

export interface RebookingEvaluation {
  readonly status: RebookingStatus;
  readonly daysUntilRecommended: number;
  readonly whatsappMessage: string;
}

/**
 * Evaluates whether a client is due for their next haircut based on their personal interval
 * (typically 18–21 days for barbershops) and produces a ready-to-send WhatsApp nudge.
 */
export function evaluateRebooking(params: {
  readonly clientName: string;
  readonly preferredBarber: string;
  readonly daysSinceLastVisit: number;
  readonly intervalDays?: number;
  readonly locale?: 'es' | 'en';
}): RebookingEvaluation {
  const interval = params.intervalDays ?? 21;
  const remaining = interval - params.daysSinceLastVisit;
  const status: RebookingStatus =
    remaining <= 0 ? 'overdue' : remaining <= 3 ? 'due_soon' : 'on_track';

  const isEs = (params.locale ?? 'es') === 'es';
  const firstName = params.clientName.trim().split(/\s+/)[0] ?? params.clientName;

  const whatsappMessage = isEs
    ? `Hola ${firstName}, ya pasaron ${params.daysSinceLastVisit} días desde tu último corte con ${params.preferredBarber}. ¿Te apartamos lugar esta semana?`
    : `Hi ${firstName}, it has been ${params.daysSinceLastVisit} days since your last cut with ${params.preferredBarber}. Want to book your next spot this week?`;

  return {
    status,
    daysUntilRecommended: remaining,
    whatsappMessage,
  };
}
