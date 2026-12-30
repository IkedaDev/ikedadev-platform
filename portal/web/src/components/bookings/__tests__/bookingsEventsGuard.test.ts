import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { can as canUser, type Permission } from '../../../auth/permissions';
import {
  loadBookingsAndEventsGuarded,
  loadBookingsBaseDataGuarded,
  loadCalendarAvailabilityGuarded,
  resolveBookingsViewCapabilities,
  type BookingsDataClient,
} from '../bookingViewHelpers';

const makeCan = (roles: string[]) => (permission: Permission) =>
  canUser(
    {
      id: 'user-1',
      email: 'staff@kropy.cl',
      name: 'Staff',
      tenant_id: 'tenant-1',
      roles,
    },
    permission,
  );

describe('[R2-BUG-02] BookingsView events:read guard', () => {
  const allFeatures = {
    events: true,
    crm: true,
    catalog: true,
    billing: true,
    notifications: true,
  };

  it('sets eventsEnabled=false when user lacks events:read even if features.events is true', () => {
    const caps = resolveBookingsViewCapabilities({
      effectiveFeatures: allFeatures,
      can: makeCan(['tenant:member', 'bookings:read']),
      isAdmin: false,
    });

    assert.equal(caps.eventsEnabled, false);
    assert.equal(caps.canWriteEvents, false);
    assert.equal(caps.canCreateBooking, false);
  });

  it('sets eventsEnabled=true when features.events is true and user has events:read (or events:write / tenant:admin)', () => {
    const readerCaps = resolveBookingsViewCapabilities({
      effectiveFeatures: allFeatures,
      can: makeCan(['tenant:member', 'bookings:read', 'events:read']),
      isAdmin: false,
    });
    assert.equal(readerCaps.eventsEnabled, true);

    const disabledFeatureCaps = resolveBookingsViewCapabilities({
      effectiveFeatures: { ...allFeatures, events: false },
      can: makeCan(['tenant:admin']),
      isAdmin: true,
    });
    assert.equal(disabledFeatureCaps.eventsEnabled, false);
  });

  it('never invokes events-api endpoints (listCalendars, getCalendarSettings, listCalendarEvents, getAvailability) when eventsEnabled is false', async () => {
    const calls: string[] = [];
    const mockClient: BookingsDataClient = {
      listCalendars: async () => {
        calls.push('listCalendars');
        return [];
      },
      getCalendarSettings: async () => {
        calls.push('getCalendarSettings');
        return { whatsapp_mode: 'GENERAL' };
      },
      listCalendarEvents: async () => {
        calls.push('listCalendarEvents');
        return [];
      },
      getAvailability: async () => {
        calls.push('getAvailability');
        return { available_slots: [] };
      },
      listBookings: async () => {
        calls.push('listBookings');
        return [];
      },
      searchClients: async () => {
        calls.push('searchClients');
        return { data: [] };
      },
      searchItems: async () => {
        calls.push('searchItems');
        return { data: [] };
      },
      listUsers: async () => {
        calls.push('listUsers');
        return [];
      },
    };

    const caps = resolveBookingsViewCapabilities({
      effectiveFeatures: allFeatures,
      can: makeCan(['tenant:member', 'bookings:read']),
      isAdmin: false,
    });
    assert.equal(caps.eventsEnabled, false);

    const base = await loadBookingsBaseDataGuarded(mockClient, {
      eventsEnabled: caps.eventsEnabled,
      crmEnabled: caps.crmEnabled,
      catalogEnabled: caps.catalogEnabled,
      isAdmin: false,
    });
    assert.deepEqual(base.calendars, []);

    const bookingsAndEvents = await loadBookingsAndEventsGuarded(mockClient, {
      selectedCalendarId: 'cal-1',
      startIso: '2026-12-26T00:00:00.000Z',
      endIso: '2026-12-27T00:00:00.000Z',
      eventsEnabled: caps.eventsEnabled,
    });
    assert.deepEqual(bookingsAndEvents.calendarEvents, []);

    const slots = await loadCalendarAvailabilityGuarded(mockClient, {
      selectedCalendarId: 'cal-1',
      startIso: '2026-12-26T00:00:00.000Z',
      endIso: '2026-12-27T00:00:00.000Z',
      slotDurationMinutes: 30,
      eventsEnabled: caps.eventsEnabled,
      isMonthView: false,
    });
    assert.deepEqual(slots, []);

    assert.deepEqual(calls, ['listBookings']);
  });
});
