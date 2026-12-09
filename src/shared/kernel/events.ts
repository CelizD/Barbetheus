import type { RequestId, TenantId } from './ids';

export interface DomainEvent<TType extends string = string, TPayload = unknown> {
  readonly id: string;
  readonly type: TType;
  readonly occurredAt: string;
  readonly tenantId: TenantId;
  readonly requestId: RequestId;
  readonly payload: TPayload;
}

export type DomainEventHandler<TEvent extends DomainEvent = DomainEvent> = (
  event: TEvent,
) => void | Promise<void>;

export interface DomainEventBus {
  publish<TEvent extends DomainEvent>(event: TEvent): Promise<void>;
  subscribe<TEvent extends DomainEvent>(
    eventType: TEvent['type'],
    handler: DomainEventHandler<TEvent>,
  ): () => void;
}

/**
 * Lightweight in-process event bus for modular monolith domain decoupling (ADR-001).
 * Transactional outbox persistence is layered in Phase 02+ (DATABASE_ARCHITECTURE.md §2).
 */
export class InProcessEventBus implements DomainEventBus {
  private readonly handlers = new Map<string, Set<DomainEventHandler>>();

  subscribe<TEvent extends DomainEvent>(
    eventType: TEvent['type'],
    handler: DomainEventHandler<TEvent>,
  ): () => void {
    const existing = this.handlers.get(eventType) ?? new Set<DomainEventHandler>();
    existing.add(handler as DomainEventHandler);
    this.handlers.set(eventType, existing);

    return () => {
      existing.delete(handler as DomainEventHandler);
      if (existing.size === 0) {
        this.handlers.delete(eventType);
      }
    };
  }

  async publish<TEvent extends DomainEvent>(event: TEvent): Promise<void> {
    const registered = this.handlers.get(event.type);
    if (!registered || registered.size === 0) {
      return;
    }

    for (const handler of registered) {
      await handler(event);
    }
  }
}
