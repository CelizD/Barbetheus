export interface CalendarExportEvent {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly location: string;
  readonly startsAtUtcIso: string;
  readonly endsAtUtcIso: string;
}

function toIcsUtcStamp(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/**
 * Generates an RFC 5545 compliant .ics calendar payload for Apple Calendar / Outlook / Google.
 */
export function buildAppointmentIcs(event: CalendarExportEvent): string {
  const dtStamp = toIcsUtcStamp(new Date().toISOString());
  const dtStart = toIcsUtcStamp(event.startsAtUtcIso);
  const dtEnd = toIcsUtcStamp(event.endsAtUtcIso);

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BARBETHEUS//Appointment Calendar//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${event.id}@barbetheus.app`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
    `DESCRIPTION:${escapeIcsText(event.description)}`,
    `LOCATION:${escapeIcsText(event.location)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/**
 * Generates a direct Google Calendar "Add Event" template URL.
 */
export function buildGoogleCalendarUrl(event: CalendarExportEvent): string {
  const dates = `${toIcsUtcStamp(event.startsAtUtcIso)}/${toIcsUtcStamp(event.endsAtUtcIso)}`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates,
    details: event.description,
    location: event.location,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
