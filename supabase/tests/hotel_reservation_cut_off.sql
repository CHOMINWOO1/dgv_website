-- Uses synthetic bookings and rolls back every change.
begin;

do $test$
declare
  booking public.hotel_reservations;
  previous_booking public.hotel_reservations;
  existing_id uuid;
begin
  perform set_config('request.jwt.claims', '{"app_metadata":{"role":"manager"}}', true);
  execute 'set local role authenticated';

  -- An older client can still create the reservation by omitting the new column.
  insert into public.hotel_reservations(hotel_name, check_in, check_out, guest_count, guest_names,
    purchase_amount, sale_amount, booking_reference)
  values('Synthetic hotel', '2091-04-15', '2091-04-16', 1, 'Synthetic guest', 100000, 150000, '0007-A / Xác nhận')
  returning * into previous_booking;
  existing_id := previous_booking.id;
  if previous_booking.cut_off_days is not null then
    raise exception 'An omitted cut-off must be unset';
  end if;

  update public.hotel_reservations set cut_off_days = 3 where id = existing_id returning * into booking;
  if booking.cut_off_days is distinct from 3
    or (to_jsonb(booking) - 'cut_off_days' - 'version') <> (to_jsonb(previous_booking) - 'cut_off_days' - 'version') then
    raise exception 'Updating the cut-off changed other reservation details';
  end if;

  update public.hotel_reservations set note = 'Older client edit' where id = existing_id returning * into booking;
  if booking.cut_off_days is distinct from 3 or booking.booking_reference is distinct from '0007-A / Xác nhận' then
    raise exception 'An older edit changed the stored cut-off or supplier reference';
  end if;

  begin
    update public.hotel_reservations set cut_off_days = -1 where id = existing_id;
    raise exception 'Negative days must be rejected';
  exception when check_violation then null;
  end;
  begin
    update public.hotel_reservations set cut_off_days = '1.5' where id = existing_id;
    raise exception 'Fractional day input must be rejected';
  exception when invalid_text_representation then null;
  end;

  perform set_config('request.jwt.claims', '{"app_metadata":{"role":"admin"}}', true);
  update public.hotel_reservations set cut_off_days = null where id = existing_id returning * into booking;
  if booking.id is null or booking.cut_off_days is not null
    or booking.booking_reference is distinct from '0007-A / Xác nhận' then
    raise exception 'An admin could not clear the cut-off without changing the supplier reference';
  end if;
  insert into public.hotel_reservations(hotel_name, check_in, check_out, guest_count, guest_names,
    purchase_amount, sale_amount, cut_off_days)
  values('Synthetic hotel', '2091-05-01', '2091-05-02', 1, 'Synthetic guest', 100000, 150000, 0)
  returning * into booking;
  if booking.cut_off_days is distinct from 0 or booking.booking_reference is not null then
    raise exception 'A zero-day cut-off must remain valid with an optional supplier reference';
  end if;

  perform set_config('request.jwt.claims', '{"app_metadata":{"role":"staff"}}', true);
  if exists(select 1 from public.hotel_reservations where id = existing_id) then
    raise exception 'Staff must not see reservations';
  end if;
  update public.hotel_reservations set cut_off_days = 1 where id = existing_id;
  if found then raise exception 'Staff must not update the cut-off'; end if;
  begin
    insert into public.hotel_reservations(hotel_name, check_in, check_out, guest_count, guest_names,
      purchase_amount, sale_amount, cut_off_days)
    values('Synthetic hotel', '2091-06-01', '2091-06-02', 1, 'Synthetic guest', 100000, 150000, 4);
    raise exception 'Staff must not insert cut-off days';
  exception when insufficient_privilege then null;
  end;

  execute 'reset role';
  execute 'set local role anon';
  begin
    perform cut_off_days, booking_reference from public.hotel_reservations;
    raise exception 'Anonymous sessions must not read reservation details';
  exception when insufficient_privilege then null;
  end;
end;
$test$;

rollback;
