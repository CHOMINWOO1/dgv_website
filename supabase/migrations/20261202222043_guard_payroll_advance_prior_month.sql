set local lock_timeout = '3s';

create function private.payroll_guard_previous_month_advance()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  prior_month date;
  employment_date date;
  employee_type text;
  payee_kind text;
  prior_balance numeric;
begin
  -- Run-linked payments settle their own payroll month even if paid later.
  -- Leave malformed month validation to the existing payment guard and checks.
  if new.run_id is not null or new.payroll_month is null
    or not isfinite(new.payroll_month) or extract(day from new.payroll_month) <> 1
    or new.payroll_month < date '2026-12-01'
  then
    return new;
  end if;

  select e.payee_type, e.employment_type into payee_kind, employee_type
  from public.payroll_employees e
  where e.id = new.employee_id;
  if not found or payee_kind = 'service' then
    return new;
  end if;

  -- Use the actual payment date within its payroll month. A late or early
  -- payment still belongs to the employment type in the selected salary month.
  employment_date := least(
    greatest(new.paid_on, new.payroll_month),
    (new.payroll_month + interval '1 month')::date - 1
  );
  employee_type := coalesce(
    (select c.employment_type
      from public.payroll_employment_conversions c
      where c.employee_id = new.employee_id and c.effective_from <= employment_date
      order by c.effective_from desc limit 1),
    (select c.prior_employment_type
      from public.payroll_employment_conversions c
      where c.employee_id = new.employee_id and c.effective_from > employment_date
      order by c.effective_from limit 1),
    employee_type
  );
  if employee_type = 'part_time' then
    return new;
  end if;

  prior_month := (new.payroll_month - interval '1 month')::date;
  select b.balance into prior_balance
  from public.payroll_run_balances b
  where b.employee_id = new.employee_id and b.month = prior_month;

  if found then
    if prior_balance > 0 then
      raise exception using message = 'PAYROLL_PREVIOUS_MONTH_UNSETTLED',
        detail = to_char(prior_month, 'YYYY-MM') || ':balance_due';
    end if;
    return new;
  end if;

  -- A single punch or one-sided correction is evidence requiring review,
  -- just as in payroll detail. A calendar-only record is not work evidence.
  if exists (
    select 1 from public.payroll_attendance_raw a
    where a.employee_id = new.employee_id
      and a.occurred_at >= prior_month::timestamp
      and a.occurred_at < new.payroll_month::timestamp
  ) or exists (
    select 1 from public.payroll_days d
    where d.employee_id = new.employee_id
      and d.work_date >= prior_month and d.work_date < new.payroll_month
      and (d.check_in is not null or d.check_out is not null)
  ) or exists (
    select 1 from public.payroll_payments p
    where p.employee_id = new.employee_id and p.payroll_month = prior_month
      and not exists (
        select 1 from public.payroll_payment_reversals r where r.payment_id = p.id
      )
  ) then
    raise exception using message = 'PAYROLL_PREVIOUS_MONTH_UNSETTLED',
      detail = to_char(prior_month, 'YYYY-MM') || ':not_finalized';
  end if;

  return new;
end;
$function$;

revoke all on function private.payroll_guard_previous_month_advance()
  from public, anon, authenticated, service_role;

-- The existing statement trigger serializes all payroll writes on the global
-- revision. The row trigger below also covers direct authenticated inserts.
-- The existing backup restore disables user triggers while restoring history.
create trigger payroll_z_previous_month_advance_guard
before insert on public.payroll_payments
for each row execute function private.payroll_guard_previous_month_advance();
