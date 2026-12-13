export {
  APPOINTMENT_STATUSES,
  TERMINAL_APPOINTMENT_STATUSES,
  assertAppointmentTransition,
  canTransitionAppointment,
  isTerminalAppointmentStatus,
  type AppointmentStatus,
} from './domain/state-machine';

export {
  computeAvailableSlots,
  intervalsOverlap,
  signSlotToken,
  verifySlotToken,
  type CandidateSlot,
  type ComputeSlotsInput,
  type SlotTokenPayload,
  type UtcInterval,
} from './domain/availability';

export {
  availabilityQuerySchema,
  cancelAppointmentSchema,
  confirmAppointment,
  confirmAppointmentSchema,
  rescheduleAppointment,
  rescheduleAppointmentSchema,
  searchAvailability,
  transitionAppointmentStatus,
  type AppointmentView,
  type AvailabilityQueryInput,
  type AvailableSlotView,
  type BookingCommandMeta,
  type CancelAppointmentInput,
  type ConfirmAppointmentInput,
  type RescheduleAppointmentInput,
} from './application/booking-service';

export {
  addToWaitlist,
  addToWaitlistSchema,
  offerWaitlistSlot,
  offerWaitlistSlotSchema,
  submitPostVisitReview,
  submitReviewSchema,
  type WaitlistAuditMeta,
} from './application/waitlist-and-reviews-service';

export {
  guestBookingSchema,
  listLegacyPublicBookingBranches,
  publicAvailability,
  reserveGuest,
  resolvePublicBookingActor,
} from './application/public-booking-service';

export { agendaQuerySchema, readMvpAgenda } from './application/mvp-agenda';
export {
  reconcileDepositSession,
  startDepositCheckout,
  ingestDepositWebhook,
  depositRecoverySchema,
  depositRefundSchema,
  recoverOwnerDeposit,
  requestDepositRefund,
  reconcileDueDeposits,
} from './application/stripe-deposit-service';
