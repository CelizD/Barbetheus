import { describe, expect, it } from 'vitest';
import { buildAppointmentIcs, buildGoogleCalendarUrl } from './ical-export';

describe('Wave 4 iCal (.ics) & Google Calendar Export', () => {
  const sampleEvent = {
    id: 'appt-2026-01',
    title: 'Corte Clásico + Navaja · Barbería Roma',
    description: 'Barbero: Mateo R., Sucursal Roma Norte',
    location: 'Sucursal Roma Norte, CDMX',
    startsAtUtcIso: '2026-12-12T17:00:00.000Z',
    endsAtUtcIso: '2026-12-12T17:45:00.000Z',
  };

  it('generates valid RFC 5545 VCALENDAR .ics payload with escaped punctuation', () => {
    const ics = buildAppointmentIcs(sampleEvent);
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('UID:appt-2026-01@barbetheus.app');
    expect(ics).toContain('DTSTART:20261212T170000Z');
    expect(ics).toContain('DTEND:20261212T174500Z');
    expect(ics).toContain('LOCATION:Sucursal Roma Norte\\, CDMX');
    expect(ics).toContain('END:VCALENDAR');
  });

  it('builds a valid Google Calendar template URL', () => {
    const url = buildGoogleCalendarUrl(sampleEvent);
    expect(url).toContain('https://calendar.google.com/calendar/render?');
    expect(url).toContain('action=TEMPLATE');
    expect(url).toContain('dates=20261212T170000Z%2F20261212T174500Z');
  });
});
