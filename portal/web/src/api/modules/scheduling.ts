import type {
  AvailabilityResult,
  BookingStatus,
  Calendar,
  CalendarEventInstance,
  CalendarEventRecord,
  CalendarSettings,
  EnrichedBooking,
  Invoice,
  WorkingHoursMap,
} from '../../types/api';
import { request } from '../http';

export const schedulingApi = {
  // Calendars & Availability
  listCalendars: async () => {
    const res = await request<{ success: boolean; data: Calendar[] }>('GET', '/api/calendars');
    return res.data;
  },

  createCalendar: async (payload: {
    name: string;
    timezone: string;
    allow_overlaps: boolean;
    is_public?: boolean;
    owner_user_id?: string | null;
    is_web_default?: boolean;
    public_label?: string | null;
    contact_phone?: string | null;
    display_order?: number;
    working_hours?: WorkingHoursMap | null;
  }) => {
    const res = await request<{ success: boolean; data: Calendar }>('POST', '/api/calendars', {
      body: payload,
    });
    return res.data;
  },

  updateCalendar: async (
    id: string,
    payload: {
      name?: string;
      timezone?: string;
      allow_overlaps?: boolean;
      is_public?: boolean;
      owner_user_id?: string | null;
      is_web_default?: boolean;
      public_label?: string | null;
      contact_phone?: string | null;
      display_order?: number;
      working_hours?: WorkingHoursMap | null;
    },
  ) => {
    const res = await request<{ success: boolean; data: Calendar }>(
      'PATCH',
      `/api/calendars/${id}`,
      { body: payload },
    );
    return res.data;
  },

  getCalendarSettings: async () => {
    const res = await request<{ success: boolean; data: CalendarSettings }>(
      'GET',
      '/api/calendars/settings',
    );
    return res.data;
  },

  updateCalendarSettings: async (payload: CalendarSettings) => {
    const res = await request<{ success: boolean; data: CalendarSettings }>(
      'PATCH',
      '/api/calendars/settings',
      { body: payload },
    );
    return res.data;
  },

  // Calendar free events / time blocks (without service/booking)
  listCalendarEvents: async (params: {
    calendar_id: string;
    starts_at: string;
    ends_at: string;
  }) => {
    const res = await request<{ success: boolean; data: CalendarEventInstance[] }>(
      'GET',
      '/api/events',
      { query: params },
    );
    return res.data;
  },

  getCalendarEvent: async (id: string) => {
    const res = await request<{ success: boolean; data: CalendarEventRecord }>(
      'GET',
      `/api/events/${id}`,
    );
    return res.data;
  },

  createCalendarEvent: async (payload: {
    calendar_id: string;
    title: string;
    description?: string | null;
    starts_at: string;
    ends_at: string;
    timezone?: string;
    rrule?: string | null;
  }) => {
    const res = await request<{ success: boolean; data: CalendarEventRecord }>(
      'POST',
      '/api/events',
      { body: payload },
    );
    return res.data;
  },

  updateCalendarEvent: async (
    id: string,
    payload: {
      title?: string;
      description?: string | null;
      starts_at?: string;
      ends_at?: string;
      rrule?: string | null;
    },
  ) => {
    const res = await request<{ success: boolean; data: CalendarEventRecord }>(
      'PATCH',
      `/api/events/${id}`,
      { body: payload },
    );
    return res.data;
  },

  deleteCalendarEvent: (id: string) =>
    request<{ success: boolean; message: string }>('DELETE', `/api/events/${id}`),

  getAvailability: async (
    calendarId: string,
    params: { starts_at: string; ends_at: string; slot_duration_minutes?: number },
  ) => {
    const res = await request<{ success: boolean; data: AvailabilityResult }>(
      'GET',
      `/api/calendars/${calendarId}/availability`,
      { query: params },
    );
    return res.data;
  },

  // Bookings (BFF Orchestrated: catalog-api + events-api + bookings-api)
  listBookings: async (params: {
    start?: string;
    end?: string;
    calendarId?: string;
    status?: BookingStatus;
  }) => {
    const res = await request<{ success: boolean; data: EnrichedBooking[] }>(
      'GET',
      '/api/bookings',
      { query: params },
    );
    return res.data;
  },

  createBooking: async (payload: {
    clientId: string;
    calendarId: string;
    catalogItemIds: string[];
    startsAt: string;
    notes?: string;
  }) => {
    const res = await request<{ success: boolean; data: EnrichedBooking }>(
      'POST',
      '/api/bookings',
      { body: payload },
    );
    return res.data;
  },

  transitionBookingStatus: async (
    id: string,
    payload: {
      status: BookingStatus;
      cancellationReason?: string;
    },
  ) => {
    const res = await request<{ success: boolean; data: EnrichedBooking }>(
      'PATCH',
      `/api/bookings/${id}/status`,
      { body: payload },
    );
    return res.data;
  },

  deleteBooking: (id: string) => request<{ success: boolean }>('DELETE', `/api/bookings/${id}`),

  createBookingInvoice: async (bookingId: string, idempotencyKey?: string) => {
    const res = await request<{
      success: boolean;
      data: Invoice;
      meta?: { created?: boolean };
    }>('POST', `/api/bookings/${encodeURIComponent(bookingId)}/invoice`, {
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
    return res;
  },
};
