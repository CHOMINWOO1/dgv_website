set local lock_timeout = '3s';

alter table public.hotel_reservations
  add column cut_off_days integer
  constraint hotel_reservations_cut_off_days_nonnegative check (cut_off_days >= 0);

grant insert (cut_off_days), update (cut_off_days)
  on public.hotel_reservations to authenticated;

comment on column public.hotel_reservations.cut_off_days is
  'Days before check-in for the booking cutoff. Null means unset; zero means check-in day.';
