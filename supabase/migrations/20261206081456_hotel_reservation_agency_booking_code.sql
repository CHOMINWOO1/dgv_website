set local lock_timeout = '3s';

alter table public.hotel_reservations
  add column agency_booking_code text
  constraint hotel_reservations_agency_booking_code_valid check (
    agency_booking_code is null or (
      char_length(agency_booking_code) <= 120
      and char_length(btrim(agency_booking_code)) > 0
      and agency_booking_code !~ '[[:cntrl:]]'
    )
  );

grant insert (agency_booking_code), update (agency_booking_code)
  on public.hotel_reservations to authenticated;

comment on column public.hotel_reservations.agency_booking_code is
  'Optional booking code supplied by the travel agency or company, separate from the hotel confirmation reference.';
