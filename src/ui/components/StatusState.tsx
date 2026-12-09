import { getMessages, type Locale } from '@/shared/i18n/messages';

export type UiStateKind = 'loading' | 'empty' | 'offline' | 'forbidden' | 'error';

const STATE_SYMBOL: Record<UiStateKind, string> = {
  loading: '…',
  empty: '○',
  offline: '⊘',
  forbidden: '⊗',
  error: '✕',
};

export interface StatusStateProps {
  readonly state: UiStateKind;
  readonly locale?: Locale;
  readonly detail?: string;
}

/**
 * Standard UI state presentation for loading/empty/offline/forbidden/error (AGENTS.md §9, UI_UX_DESIGN_SYSTEM.md §6).
 */
export function StatusState({ state, locale = 'es', detail }: StatusStateProps) {
  const copy = getMessages(locale).states[state];
  const isAlert = state === 'error' || state === 'forbidden' || state === 'offline';

  return (
    <div
      className="bt-status-box"
      role={isAlert ? 'alert' : 'status'}
      aria-live={isAlert ? 'assertive' : 'polite'}
      data-state={state}
    >
      <span aria-hidden="true">{STATE_SYMBOL[state]}</span>
      <div>
        <p className="bt-card-value">{copy}</p>
        {detail ? <p className="bt-tagline">{detail}</p> : null}
      </div>
    </div>
  );
}
