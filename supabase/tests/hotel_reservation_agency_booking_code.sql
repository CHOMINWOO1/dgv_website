-- Uses only synthetic bookings and rolls back every change.
begin;

do $test$
declare
  booking public.hotel_reservations;
  previous_booking public.hotel_reservations;
  existing_id uuid;
  agency_code text := '여행사 00042 / Đại lý Đà Lạt';
  invalid_code text;
begin
  perform set_config('request.jwt.claims', '{"app_metadata":{"role":"manager"}}', true);
  execute 'set local role authenticated';

  -- An older client omits the new field on both creation and later edits.
  insert into public.hotel_reservations(hotel_name, check_in, check_out, guest_count, guest_names,
    purchase_amount, sale_amount, booking_reference, cut_off_days)
  values('Synthetic hotel', '2091-04-15', '2091-04-16', 1, 'Synthetic guest', 100000, 150000, 'Hotel 00042', 4)
  returning * into previous_booking;
  existing_id := previous_booking.id;
  if previous_booking.agency_booking_code is not null then
    raise exception 'An omitted agency code must be unset';
  end if;

  update public.hotel_reservations set agency_booking_code = agency_code where id = existing_id returning * into booking;
  if booking.agency_booking_code is distinct from agency_code
    or (to_jsonb(booking) - 'agency_booking_code' - 'version') <> (to_jsonb(previous_booking) - 'agency_booking_code' - 'version') then
    raise exception 'Saving the agency code changed other reservation details';
  end if;
  update public.hotel_reservations set note = 'Older client edit' where id = existing_id returning * into booking;
  if booking.agency_booking_code is distinct from agency_code or booking.booking_reference is distinct from 'Hotel 00042' then
    raise exception 'An older client edit did not preserve the agency and hotel references';
  end if;

  foreach invalid_code in array array['', '   ', repeat('가', 121), ' ' || repeat('가', 120), E'Agency\n003'] loop
    begin
      update public.hotel_reservations set agency_booking_code = invalid_code where id = existing_id;
      raise exception 'Invalid agency code was accepted';
    exception when check_violation then null;
    end;
  end loop;

  insert into public.hotel_reservations(hotel_name, check_in, check_out, guest_count, guest_names,
    purchase_amount, sale_amount, agency_booking_code)
  values('Synthetic hotel', '2091-05-01', '2091-05-02', 1, 'Synthetic guest', 100000, 150000, repeat('가', 120))
  returning * into booking;
  if booking.agency_booking_code is distinct from repeat('가', 120) or booking.booking_reference is not null then
    raise exception 'A 120-character agency code must be accepted independently of the hotel reference';
  end if;

  perform set_config('request.jwt.claims', '{"app_metadata":{"role":"admin"}}', true);
  update public.hotel_reservations set agency_booking_code = null where id = existing_id returning * into booking;
  if booking.id is null or booking.agency_booking_code is not null
    or booking.booking_reference is distinct from 'Hotel 00042' or booking.cut_off_days is distinct from 4 then
    raise exception 'Admin could not clear the agency code while preserving the hotel reference and cut-off';
  end if;

  perform set_config('request.jwt.claims', '{"app_metadata":{"role":"staff"}}', true);
  if exists(select 1 from public.hotel_reservations where id = existing_id) then
    raise exception 'Staff must not see agency reservation details';
  end if;
  update public.hotel_reservations set agency_booking_code = agency_code where id = existing_id;
  if found then raise exception 'Staff must not change agency codes'; end if;
  begin
    insert into public.hotel_reservations(hotel_name, check_in, check_out, guest_count, guest_names,
      purchase_amount, sale_amount, agency_booking_code)
    values('Synthetic hotel', '2091-06-01', '2091-06-02', 1, 'Synthetic guest', 100000, 150000, agency_code);
    raise exception 'Staff must not insert agency codes';
  exception when insufficient_privilege then null;
  end;

  execute 'reset role';
  execute 'set local role anon';
  begin
    perform agency_booking_code from public.hotel_reservations;
    raise exception 'Anonymous sessions must not read agency booking codes';
  exception when insufficient_privilege then null;
  end;
end;
$test$;

rollback;
