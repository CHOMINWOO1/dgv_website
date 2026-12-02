-- A correction changes the month used for balances. Exact retries still
-- compare against the original request and return the original payment ID.
create or replace function public.payroll_pay_advance(
  p_employee_id uuid, p_payroll_month date, p_amount numeric, p_paid_on date,
  p_method text, p_reference text, p_note text, p_request_id uuid
) returns uuid
language plpgsql security invoker set search_path = '' as $function$
declare
  existing public.payroll_payments%rowtype;
  payment_id uuid;
begin
  perform public.payroll_assert_admin();
  if p_request_id is null then
    raise exception 'PAYROLL_PAYMENT_REQUEST_REQUIRED';
  end if;

  perform version from public.payroll_revision where id = 1 for update;
  select * into existing from public.payroll_payments where request_id = p_request_id;
  if found then
    if existing.run_id is not null
      or existing.employee_id is distinct from p_employee_id
      or coalesce(existing.original_payroll_month, existing.payroll_month) is distinct from p_payroll_month
      or existing.amount is distinct from p_amount
      or existing.paid_on is distinct from p_paid_on
      or existing.method is distinct from p_method
      or existing.reference is distinct from coalesce(p_reference, '')
      or existing.note is distinct from coalesce(p_note, '')
    then
      raise exception 'PAYROLL_PAYMENT_REQUEST_CONFLICT';
    end if;
    return existing.id;
  end if;

  insert into public.payroll_payments(run_id, employee_id, payroll_month, amount, paid_on, method, reference, note, request_id)
    values(null, p_employee_id, p_payroll_month, p_amount, p_paid_on, p_method,
      coalesce(p_reference, ''), coalesce(p_note, ''), p_request_id)
    returning id into payment_id;
  return payment_id;
end;
$function$;
