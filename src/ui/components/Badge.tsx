import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger';

const TONE_INDICATOR: Record<BadgeTone, string> = {
  neutral: '●',
  success: '✓',
  warning: '!',
  danger: '✕',
};

export interface BadgeProps {
  readonly tone?: BadgeTone;
  readonly children: ReactNode;
}

/**
 * Accessible status badge that never relies on color alone (UI_UX_DESIGN_SYSTEM.md §1).
 */
export function Badge({ tone = 'neutral', children }: BadgeProps) {
  return (
    <span className="bt-badge" data-tone={tone}>
      <span aria-hidden="true">{TONE_INDICATOR[tone]}</span>
      <span>{children}</span>
    </span>
  );
}
