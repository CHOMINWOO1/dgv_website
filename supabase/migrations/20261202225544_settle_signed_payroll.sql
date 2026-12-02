-- Signature files for this RPC use a UUIDv8 filename; normal evidence uses
-- UUIDv4. Both remain compatible with the private evidence archive format.
create function private.payroll_settlement_signature_path(p_path text)
returns boolean language sql immutable security invoker set search_path to ''
as $$
  select p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.]png$';
$$;

create function private.payroll_lock_signature_path(p_path text)
returns void language sql volatile security invoker set search_path to ''
as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payroll-signature:' || p_path, 0));
$$;

create function private.payroll_can_discard_settlement_signature(p_path text)
returns boolean language plpgsql volatile security invoker set search_path to ''
as $$
begin
  perform public.payroll_assert_admin();
  if private.payroll_settlement_signature_path(p_path) is not true then return false; end if;
  perform private.payroll_lock_signature_path(p_path);
  return not exists(select 1 from public.payroll_attachments where storage_path = p_path);
end;
$$;

create policy payroll_settlement_signature_admin_stage on storage.objects for insert to authenticated
with check (
  bucket_id = 'payroll-evidence'
  and owner_id = (select auth.uid())::text
  and (select public.has_app_role(array['admin']))
  and private.payroll_settlement_signature_path(name)
  and pg_catalog.split_part(name, '/', 1) || '.png' = pg_catalog.split_part(name, '/', 2)
);

create policy payroll_settlement_signature_admin_discard on storage.objects for delete to authenticated
using (
  case when bucket_id = 'payroll-evidence' and owner_id = (select auth.uid())::text
    and (select public.has_app_role(array['admin'])) and private.payroll_settlement_signature_path(name)
    then private.payroll_can_discard_settlement_signature(name) else false end
);

-- The payroll statement trigger takes the revision lock before attachments
-- reach this row trigger. The Storage DELETE policy only takes the path lock.
-- Neither operation can attach and remove the same object concurrently.
create function private.payroll_guard_settlement_signature_attachment()
returns trigger language plpgsql security invoker set search_path to ''
as $$
begin
  if private.payroll_settlement_signature_path(new.storage_path) then
    perform private.payroll_lock_signature_path(new.storage_path);
  end if;
  return new;
end;
$$;

create trigger payroll_evidence_path_lock before insert on public.payroll_attachments
for each row execute function private.payroll_guard_settlement_signature_attachment();

-- Archive and restore already include the immutable payroll audit. Record
-- the exact request fingerprint and result there, including zero payouts and
-- existing runs, without changing the run, the evidence, or the archive format.
create unique index payroll_settlement_request_key on public.payroll_audit(record_id)
where table_name = 'payroll_settlement_requests' and action = 'INSERT';

create function private.payroll_closing_payment(p_employee_id uuid, p_month date, p_run_id uuid)
returns uuid language sql stable security invoker set search_path to ''
as $$
  select p.id from public.payroll_payments p
    where p.employee_id = p_employee_id and p.payroll_month = p_month
      and (p.run_id is null or p.run_id = p_run_id)
      and not exists(select 1 from public.payroll_payment_reversals v where v.payment_id = p.id)
    order by (p.run_id is not null) desc,
      case when p.run_id is null then p.paid_on end desc nulls last, p.created_at desc, p.id desc
    limit 1;
$$;

create function private.payroll_closing_signature(p_payment_id uuid, p_attachment_id uuid default null)
returns uuid language sql stable security invoker set search_path to ''
as $$
  select a.id from public.payroll_attachments a
    join storage.objects o on o.bucket_id = 'payroll-evidence' and o.name = a.storage_path
    where a.payment_id = p_payment_id and (p_attachment_id is null or a.id = p_attachment_id)
      and a.evidence_type = 'signature' and a.mime_type = 'image/png'
      and o.archived_at is null and o.is_delete_marker is not true
      and o.metadata->>'size' = a.byte_size::text and o.metadata->>'mimetype' = a.mime_type
    order by a.created_at desc, a.id desc limit 1;
$$;

create function private.payroll_guard_signed_finalization()
returns trigger language plpgsql security invoker set search_path to ''
as $$
declare
  closing_payment uuid;
begin
  if not exists(select 1 from public.payroll_run_balances b where b.run_id = new.id and b.balance <= 0) then
    raise exception 'PAYROLL_SETTLEMENT_BALANCE_CHANGED';
  end if;
  closing_payment := private.payroll_closing_payment(new.employee_id, new.month, new.id);
  if closing_payment is not null and private.payroll_closing_signature(closing_payment) is null then
    raise exception 'PAYROLL_SETTLEMENT_SIGNATURE_REQUIRED';
  end if;
  return null;
end;
$$;

-- A legacy finalize or direct INSERT can still create a valid zero/prepaid
-- run. A positive or unsigned run cannot commit before its final receipt.
-- The check only fires on new runs, including older periods first closed now.
-- Restore disables USER triggers while reinstating archived historical rows.
create constraint trigger payroll_require_signed_finalization
after insert on public.payroll_runs deferrable initially deferred
for each row execute function private.payroll_guard_signed_finalization();

-- Audit rows are writable only from an audit trigger. This private view
-- records a settlement only when its referenced run and closing receipt agree.
create view private.payroll_settlement_request_events with (security_invoker = true) as
select record_id, after_data from public.payroll_audit
where table_name = 'payroll_settlement_requests' and action = 'INSERT';

create function private.payroll_record_settlement_request()
returns trigger language plpgsql security invoker set search_path to ''
as $$
declare
  v_run_id uuid := (new.after_data#>>'{result,run_id}')::uuid;
  v_employee_id uuid := (new.after_data->>'employee_id')::uuid;
  v_attachment_id uuid := (new.after_data#>>'{result,attachment_id}')::uuid;
  v_closing_payment uuid;
begin
  perform public.payroll_assert_admin();
  select private.payroll_closing_payment(b.employee_id, b.month, b.run_id) into v_closing_payment
  from public.payroll_run_balances b where b.run_id = v_run_id and b.employee_id = v_employee_id and b.balance <= 0;
  if not found or v_closing_payment is distinct from (new.after_data#>>'{result,payment_id}')::uuid
    or (v_closing_payment is not null and v_attachment_id is null)
    or private.payroll_closing_signature(v_closing_payment, v_attachment_id) is distinct from v_attachment_id
    or coalesce(new.after_data->>'request_hash', '') !~ '^[0-9a-f]{64}$' then
    raise exception 'PAYROLL_INVALID_SETTLEMENT';
  end if;
  insert into public.payroll_audit(table_name, record_id, action, after_data, created_by)
    values('payroll_settlement_requests', new.record_id, 'INSERT', pg_catalog.jsonb_build_object(
      'employee_id', v_employee_id, 'request_hash', new.after_data->>'request_hash',
      'result', pg_catalog.jsonb_build_object('run_id', v_run_id, 'payment_id', v_closing_payment,
        'attachment_id', v_attachment_id)), auth.uid());
  return new;
end;
$$;

create trigger payroll_audit_settlement_request instead of insert on private.payroll_settlement_request_events
for each row execute function private.payroll_record_settlement_request();

revoke all on private.payroll_settlement_request_events from public, anon, service_role;
grant insert on private.payroll_settlement_request_events to authenticated;

create function public.payroll_settle_signed(
  p_employee_id uuid,
  p_month date,
  p_base_amount numeric,
  p_allowances numeric,
  p_deductions numeric,
  p_snapshot jsonb,
  p_expected_revision bigint,
  p_paid_on date,
  p_amount numeric,
  p_method text,
  p_reference text,
  p_note text,
  p_request_id uuid,
  p_payment_id uuid,
  p_storage_path text,
  p_signed_name text,
  p_byte_size integer,
  p_acknowledged_at timestamptz,
  p_review_reason text,
  p_existing_run_id uuid default null
) returns jsonb
language plpgsql security invoker set search_path to ''
as $$
declare
  request_payload text;
  previous_request jsonb;
  result_payload jsonb;
  current_revision bigint;
  run_id uuid;
  payment_id uuid;
  attachment_id uuid;
  current_balance numeric;
  signed_name text := pg_catalog.btrim(p_signed_name);
begin
  perform public.payroll_assert_admin();
  if p_request_id is null or not private.payroll_settlement_signature_path(p_request_id::text || '/' || p_request_id::text || '.png') then
    raise exception 'PAYROLL_PAYMENT_REQUEST_REQUIRED';
  end if;

  request_payload := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
    p_employee_id, p_month, pg_catalog.trim_scale(p_base_amount), pg_catalog.trim_scale(p_allowances),
    pg_catalog.trim_scale(p_deductions), p_snapshot, p_expected_revision, p_paid_on, pg_catalog.trim_scale(p_amount),
    p_method, coalesce(p_reference, ''), coalesce(p_note, ''), p_payment_id, p_storage_path, signed_name,
    p_byte_size, extract(epoch from p_acknowledged_at), p_review_reason, p_existing_run_id
  )::text, 'UTF8')), 'hex');

  select version into current_revision from public.payroll_revision where id = 1 for update;
  if not found then raise exception 'PAYROLL_REVISION_MISSING'; end if;

  select after_data into previous_request from public.payroll_audit
    where table_name = 'payroll_settlement_requests' and action = 'INSERT' and record_id = p_request_id;
  if found then
    if previous_request->>'request_hash' is distinct from request_payload then
      raise exception 'PAYROLL_PAYMENT_REQUEST_CONFLICT';
    end if;
    return previous_request->'result';
  end if;

  if p_expected_revision is distinct from current_revision then raise exception 'PAYROLL_STALE_RELOAD_REQUIRED'; end if;
  if p_employee_id is null or p_month is null or not pg_catalog.isfinite(p_month) or extract(day from p_month) <> 1
    or p_amount is null or p_amount < 0 or p_amount > 999999999999 then
    raise exception 'PAYROLL_INVALID_SETTLEMENT';
  end if;
  if exists(select 1 from public.payroll_payments where request_id = p_request_id or id = p_request_id) then
    raise exception 'PAYROLL_PAYMENT_REQUEST_CONFLICT';
  end if;

  select r.id into run_id from public.payroll_runs r
    where r.employee_id = p_employee_id and r.month = p_month;
  if p_existing_run_id is null then
    if run_id is not null then raise exception 'PAYROLL_MONTH_ALREADY_FINALIZED'; end if;
    if p_base_amount is null or p_allowances is null or p_deductions is null
      or p_snapshot is null or p_review_reason is null then
      raise exception 'PAYROLL_INVALID_SETTLEMENT';
    end if;
    -- A draft has no run or adjustments. Count just unreversed advances
    -- for the employee and original salary period, like the balance view.
    select p_base_amount + p_allowances - p_deductions - coalesce(sum(p.amount), 0)
      into current_balance from public.payroll_payments p
      where p.employee_id = p_employee_id and p.payroll_month = p_month
        and not exists(select 1 from public.payroll_payment_reversals v where v.payment_id = p.id);
  else
    if run_id is distinct from p_existing_run_id then raise exception 'PAYROLL_RUN_NOT_FOUND'; end if;
    if p_base_amount is not null or p_allowances is not null or p_deductions is not null
      or p_snapshot is not null or p_review_reason is not null then
      raise exception 'PAYROLL_INVALID_SETTLEMENT';
    end if;
    select b.balance into strict current_balance from public.payroll_run_balances b where b.run_id = p_existing_run_id;
  end if;
  if p_amount <> greatest(current_balance, 0) then raise exception 'PAYROLL_SETTLEMENT_BALANCE_CHANGED'; end if;

  if p_amount > 0 then
    if p_payment_id is distinct from p_request_id or p_paid_on is null or p_method is null then
      raise exception 'PAYROLL_INVALID_SETTLEMENT';
    end if;
    payment_id := p_payment_id;
  else
    if p_paid_on is not null or p_method is not null or p_reference is not null or p_note is not null then
      raise exception 'PAYROLL_INVALID_SETTLEMENT';
    end if;
    payment_id := private.payroll_closing_payment(p_employee_id, p_month, p_existing_run_id);
    if payment_id is distinct from p_payment_id then raise exception 'PAYROLL_SETTLEMENT_PAYMENT_CHANGED'; end if;
  end if;

  if p_storage_path is not null then
    if payment_id is null or p_storage_path <> payment_id::text || '/' || p_request_id::text || '.png'
      or signed_name is null or pg_catalog.length(signed_name) not between 1 and 200
      or p_byte_size is null or p_byte_size not between 1 and 5242880
      or p_acknowledged_at is null or not pg_catalog.isfinite(p_acknowledged_at)
      or p_acknowledged_at > now() + interval '5 minutes' then
      raise exception 'PAYROLL_INVALID_SETTLEMENT_SIGNATURE';
    end if;
    perform private.payroll_lock_signature_path(p_storage_path);
    if not exists(select 1 from storage.objects o
      where o.bucket_id = 'payroll-evidence' and o.name = p_storage_path and o.owner_id = auth.uid()::text
        and o.archived_at is null and o.is_delete_marker is not true
        and o.metadata->>'size' = p_byte_size::text and o.metadata->>'mimetype' = 'image/png') then
      raise exception 'PAYROLL_EVIDENCE_OBJECT_MISMATCH';
    end if;
  else
    if p_signed_name is not null or p_byte_size is not null or p_acknowledged_at is not null then
      raise exception 'PAYROLL_INVALID_SETTLEMENT_SIGNATURE';
    end if;
    if payment_id is not null then
      attachment_id := private.payroll_closing_signature(p_payment_id);
      if attachment_id is null then raise exception 'PAYROLL_SETTLEMENT_SIGNATURE_REQUIRED'; end if;
    end if;
  end if;

  if run_id is null then
    perform public.payroll_review(p_employee_id, p_month, p_snapshot, p_review_reason, p_expected_revision);
    run_id := public.payroll_finalize(p_employee_id, p_month, p_base_amount, p_allowances, p_deductions,
      p_snapshot, p_expected_revision);
  end if;
  if p_amount > 0 then
    -- Supply the preallocated evidence prefix; the normal payment guards still
    -- enforce run binding, balance, dates, and other immutable ledger rules.
    insert into public.payroll_payments(id, run_id, amount, paid_on, method, reference, note, request_id, created_at)
      values(p_payment_id, run_id, p_amount, p_paid_on, p_method, coalesce(p_reference, ''), coalesce(p_note, ''),
        p_request_id, clock_timestamp());
  end if;
  if p_storage_path is not null then
    insert into public.payroll_attachments(payment_id, storage_path, filename, mime_type, byte_size,
      evidence_type, signed_name, acknowledged_at)
      values(p_payment_id, p_storage_path, 'signature.png', 'image/png', p_byte_size,
        'signature', signed_name, p_acknowledged_at)
      returning id into attachment_id;
  end if;

  result_payload := pg_catalog.jsonb_build_object('run_id', run_id, 'payment_id', payment_id, 'attachment_id', attachment_id);
  insert into private.payroll_settlement_request_events(record_id, after_data)
    values(p_request_id, pg_catalog.jsonb_build_object('employee_id', p_employee_id,
      'request_hash', request_payload, 'result', result_payload));
  return result_payload;
end;
$$;

revoke all on function private.payroll_settlement_signature_path(text), private.payroll_lock_signature_path(text),
  private.payroll_can_discard_settlement_signature(text), private.payroll_guard_settlement_signature_attachment(),
  private.payroll_closing_payment(uuid,date,uuid), private.payroll_closing_signature(uuid,uuid),
  private.payroll_guard_signed_finalization(), private.payroll_record_settlement_request()
from public, anon, authenticated, service_role;
grant execute on function private.payroll_settlement_signature_path(text), private.payroll_lock_signature_path(text),
  private.payroll_can_discard_settlement_signature(text),
  private.payroll_closing_payment(uuid,date,uuid), private.payroll_closing_signature(uuid,uuid)
to authenticated;

revoke all on function public.payroll_settle_signed(uuid,date,numeric,numeric,numeric,jsonb,bigint,date,numeric,text,text,text,
  uuid,uuid,text,text,integer,timestamptz,text,uuid) from public, anon, service_role;
grant execute on function public.payroll_settle_signed(uuid,date,numeric,numeric,numeric,jsonb,bigint,date,numeric,text,text,text,
  uuid,uuid,text,text,integer,timestamptz,text,uuid) to authenticated;

-- Keep the existing advance scope and only refine the fully-paid run branch.
create or replace function private.payroll_guard_previous_month_advance()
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
  prior_run_id uuid;
  prior_balance numeric;
  closing_payment uuid;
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
  select b.run_id, b.balance into prior_run_id, prior_balance
  from public.payroll_run_balances b
  where b.employee_id = new.employee_id and b.month = prior_month;

  if found then
    if prior_balance > 0 then
      raise exception using message = 'PAYROLL_PREVIOUS_MONTH_UNSETTLED',
        detail = to_char(prior_month, 'YYYY-MM') || ':balance_due';
    end if;
    closing_payment := private.payroll_closing_payment(new.employee_id, prior_month, prior_run_id);
    if closing_payment is not null and private.payroll_closing_signature(closing_payment) is null then
      raise exception using message = 'PAYROLL_PREVIOUS_MONTH_UNSETTLED',
        detail = to_char(prior_month, 'YYYY-MM') || ':signature_required';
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
