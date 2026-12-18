export type AddressField = {
  address: string;
  maps_url: string;
};

export type ScheduleItem = {
  id: string;
  label: string;
  time: string;
};

export type ShowVisibility = {
  show_venue: boolean;
  show_parking_load_info: boolean;
  show_schedule: boolean;
  show_dos_contact: boolean;
  show_accommodation: boolean;
  show_notes: boolean;
  show_guest_list_notes: boolean;
  /** Guest list on for this date (crew can see it and add names). */
  show_guest_list: boolean;
};

export type ShowStatus = 'draft' | 'published';
export type TourDayType = 'show' | 'travel' | 'off';

export type Show = {
  id: string;
  date: string;
  day_type: TourDayType;
  city: string;
  region: string;
  country: string;
  venue_name: string;
  tour_name: string;
  label: string;
  venue_address: string;
  venue_maps_url: string;
  dos_name: string;
  dos_phone: string;
  parking_load_info: string;
  schedule_items: ScheduleItem[];
  hotel_name: string;
  hotel_address: string;
  hotel_maps_url: string;
  hotel_notes: string;
  notes: string;
  guest_list_notes: string;
  created_at: string;
  updated_at: string;
  visibility: ShowVisibility;
  status: ShowStatus;
};

export type GuestListEntry = {
  id: string;
  show_id: string;
  name: string;
  created_at: string;
  /** True when the signed-in person added this name (lets Crew fix their own names). */
  added_by_me?: boolean;
};

export type ShowFormValues = Omit<Show, 'created_at' | 'updated_at'> & {
  created_at?: string;
  updated_at?: string;
};

export type AddressSuggestion = {
  id: string;
  label: string;
  address: string;
  maps_url: string;
  country?: string;
  region?: string;
  city?: string;
};
