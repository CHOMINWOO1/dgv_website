-- Transactional regression with synthetic employees and payments only.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create function pg_temp.expect_advance_blocked(employee uuid, target_month date)
returns void language plpgsql as $$
begin
  begin
    perform public.payroll_pay_advance(employee, target_month, 10000, target_month, 'cash', '', '', gen_random_uuid());
  exception when others then
    if sqlerrm = 'PAYROLL_PREVIOUS_MONTH_UNSETTLED' then return; end if;
    raise;
  end;
  raise exception 'Unsettled prior payroll should have blocked the advance';
end;
$$;

do $test$
declare
  monthly uuid := gen_random_uuid();
  daily uuid := gen_random_uuid();
  new_hire uuid := gen_random_uuid();
  service uuid := gen_random_uuid();
  prior_month date := '2026-11-01';
  next_month date := '2026-12-01';
  request uuid := gen_random_uuid();
  prior_run uuid;
  paid_balance uuid;
  next_advance uuid;
  revision bigint;
  receipt_path text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(),
    'app_metadata', jsonb_build_object('role', 'admin'))::text, true);
  execute 'set local role authenticated';
  insert into public.payroll_employees(id, device_user_id, name, employment_type, payee_type) values
    (monthly, 'TEST-' || monthly, 'Monthly fixture', 'full_time', 'employee'),
    (daily, 'TEST-' || daily, 'Daily fixture', 'part_time', 'employee'),
    (new_hire, 'TEST-' || new_hire, 'No previous work fixture', 'full_time', 'employee');
  select version into revision from public.payroll_revision where id = 1;
  perform public.payroll_save_service_provider(service, 'Service fixture', '', 'SYNTHETIC-TEST', revision, true);
  insert into public.payroll_days(employee_id, work_date, day_type, check_in, check_out, reason)
    select employee, prior_month, 'work', prior_month + time '08:00', prior_month + time '16:00', 'fixture'
    from unnest(array[monthly,daily]) employees(employee);
  perform pg_temp.expect_advance_blocked(monthly, next_month);
  begin
    insert into public.payroll_payments(employee_id, payroll_month, amount, paid_on, method, request_id)
      values(monthly, next_month, 10000, next_month, 'cash', gen_random_uuid());
    raise exception 'Direct INSERT should also enforce the gate';
  exception when others then
    if sqlerrm <> 'PAYROLL_PREVIOUS_MONTH_UNSETTLED' then raise; end if;
  end;
  perform public.payroll_pay_advance(daily, next_month, 10000, next_month, 'cash', '', '', gen_random_uuid());
  perform public.payroll_pay_advance(new_hire, next_month, 10000, next_month, 'cash', '', '', gen_random_uuid());
  perform public.payroll_pay_service(service, 10000, prior_month, 'cash', '', 'service fixture',
    prior_month, prior_month, gen_random_uuid());
  perform public.payroll_pay_service(service, 10000, next_month, 'cash', '', 'service fixture',
    next_month, next_month, gen_random_uuid());

  -- Actual December payment may still pay November before its fifth-day settlement.
  perform public.payroll_pay_advance(monthly, prior_month, 20000, next_month, 'cash', '', '', gen_random_uuid());
  insert into public.payroll_terms(employee_id, effective_from, pay_type, rate, monthly_settlement)
    values(monthly, prior_month, 'monthly', 100000, 'statutory');
  select version into revision from public.payroll_revision where id = 1;
  prior_run := public.payroll_finalize(monthly, prior_month, 100000, 0, 0, '{"unresolved":0}', revision);
  perform pg_temp.expect_advance_blocked(monthly, next_month);
  paid_balance := public.payroll_pay(prior_run, 80000, next_month + 4, 'cash', '', '', gen_random_uuid());
  perform pg_temp.expect_advance_blocked(monthly, next_month);
  receipt_path := paid_balance::text || '/' || gen_random_uuid()::text || '.png';
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payroll-evidence',receipt_path,auth.uid()::text,'{"size":128,"mimetype":"image/png"}');
  insert into public.payroll_attachments(payment_id,storage_path,filename,mime_type,byte_size,evidence_type,signed_name,acknowledged_at)
    values(paid_balance,receipt_path,'signature.png','image/png',128,'signature','Synthetic signer',now());
  set constraints public.payroll_require_signed_finalization immediate;
  set constraints public.payroll_require_signed_finalization deferred;
  next_advance := public.payroll_pay_advance(monthly, next_month, 10000, next_month + 4, 'cash', '', '', request);
  perform public.payroll_adjust_run(prior_run, 10000, 'fixture adjustment', gen_random_uuid());
  perform pg_temp.expect_advance_blocked(monthly, next_month);
  perform public.payroll_pay(prior_run, 10000, next_month + 4, 'cash', '', '', gen_random_uuid());
  perform public.payroll_reverse_payment(paid_balance, 'fixture reversal', gen_random_uuid());
  perform pg_temp.expect_advance_blocked(monthly, next_month);
  if public.payroll_pay_advance(monthly, next_month, 10000, next_month + 4, 'cash', '', '', request)
    is distinct from next_advance then raise exception 'Committed advance replay produced a different payment'; end if;
end;
$test$;
rollback;
