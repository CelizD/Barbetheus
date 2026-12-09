export interface HttpMetricSample {
  readonly route: string;
  readonly method: string;
  readonly statusCode: number;
  readonly durationMs: number;
  readonly recordedAt: string;
}

export interface RouteMetricsSummary {
  readonly requests: number;
  readonly errors: number;
  readonly avgDurationMs: number;
  readonly maxDurationMs: number;
}

/**
 * In-memory RED (Rate, Errors, Duration) metrics registry (DEPLOYMENT_GUIDE.md §7).
 * External OTLP/Prometheus exporter plugs into this contract in later phases.
 */
export class RedMetricsCollector {
  private readonly totals = new Map<
    string,
    { requests: number; errors: number; totalDurationMs: number; maxDurationMs: number }
  >();

  record(sample: HttpMetricSample): void {
    const key = `${sample.method.toUpperCase()} ${sample.route}`;
    const existing = this.totals.get(key) ?? {
      requests: 0,
      errors: 0,
      totalDurationMs: 0,
      maxDurationMs: 0,
    };

    existing.requests += 1;
    if (sample.statusCode >= 500) {
      existing.errors += 1;
    }
    existing.totalDurationMs += sample.durationMs;
    if (sample.durationMs > existing.maxDurationMs) {
      existing.maxDurationMs = sample.durationMs;
    }

    this.totals.set(key, existing);
  }

  snapshot(): Record<string, RouteMetricsSummary> {
    const result: Record<string, RouteMetricsSummary> = {};
    for (const [key, value] of this.totals.entries()) {
      result[key] = {
        requests: value.requests,
        errors: value.errors,
        avgDurationMs: value.requests > 0 ? Math.round(value.totalDurationMs / value.requests) : 0,
        maxDurationMs: Math.round(value.maxDurationMs),
      };
    }
    return result;
  }

  reset(): void {
    this.totals.clear();
  }
}

export const redMetrics = new RedMetricsCollector();
