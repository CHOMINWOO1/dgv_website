alter table public.payroll_payments
  add column original_payroll_month date,
  add constraint payroll_payments_original_month_check check (
    original_payroll_month is null or (
      run_id is null and isfinite(original_payroll_month)
      and extract(day from original_payroll_month) = 1
      and original_payroll_month <> payroll_month
    )
  );

comment on column public.payroll_payments.original_payroll_month is
  'Original salary month displayed when a subsequently corrected runless payment was acknowledged. Payroll balances use payroll_month.';

-- A payment created through the regular paths must never claim a correction.
-- The existing immutable row guard still covers UPDATE and DELETE.
create function private.payroll_reject_payment_original_month_on_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'PAYROLL_ORIGINAL_MONTH_IS_CORRECTION_ONLY';
end;
$$;
revoke all on function private.payroll_reject_payment_original_month_on_insert()
  from public, anon, authenticated, service_role;

create trigger payroll_original_month_insert_guard
  before insert on public.payroll_payments for each row
  when (new.original_payroll_month is not null)
  execute function private.payroll_reject_payment_original_month_on_insert();

-- Payroll backup serializes complete payment rows; restore populates the
-- payment composite and checks constraints with user triggers suspended.
-- Older backups leave the new nullable field unset.
