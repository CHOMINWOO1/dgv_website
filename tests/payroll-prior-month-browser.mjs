import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMock } from "./helpers/payroll-browser-mock.mjs";
import { drawPayrollReceiptSignature } from "./helpers/payroll-navigation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = "https://prior-payroll-month.test";
const browser = await chromium.launch({ headless: true, channel: process.env.PAYROLL_BROWSER_CHANNEL || "chrome" });

function seed() {
  const test = window.__payrollTest;
  const [monthly, partTime] = test.db.payroll_employees;
  Object.assign(monthly, { name: "Synthetic monthly", employment_type: "full_time", hire_date: "2026-11-01" });
  Object.assign(partTime, { name: "Synthetic daily", employment_type: "part_time", hire_date: "2026-11-01" });
  test.db.payroll_terms = [
    {
      id: "synthetic-monthly-term", employee_id: monthly.id, effective_from: "2026-11-01", pay_type: "monthly",
      monthly_settlement: "monthly_net", rate: 7000000, weekly_rest_day: 0, shift_start: "10:00:00",
      shift_end: "20:00:00", break_start: "12:00:00", break_end: "14:00:00",
    },
    {
      id: "synthetic-hourly-term", employee_id: partTime.id, effective_from: "2026-11-01", pay_type: "hourly",
      monthly_settlement: "statutory", rate: 30000, weekly_rest_day: 0, shift_start: "10:00:00",
      shift_end: "20:00:00", break_start: "00:00:00", break_end: "00:00:00",
    },
  ];
  test.db.payroll_attendance_raw = [];
  for (let day = 1; day <= 30; day++) {
    if ([1, 8, 15, 22].includes(day)) continue;
    const date = `2026-11-${String(day).padStart(2, "0")}`;
    for (const [punch_type, time] of [["in", "10:00:00"], ["out", "20:00:00"]]) {
      test.db.payroll_attendance_raw.push({
        id: `${date}-${punch_type}`, employee_id: monthly.id, occurred_at: `${date}T${time}`, punch_type,
      });
    }
  }
  test.db.payroll_attendance_raw.push(
    {id: "synthetic-hourly-in", employee_id: partTime.id, occurred_at: "2026-11-29T10:00:00", punch_type: "in"},
    {id: "synthetic-hourly-out", employee_id: partTime.id, occurred_at: "2026-11-29T12:00:00", punch_type: "out"},
  );
  test.db.payroll_runs = [];
  test.db.payroll_payments = [{
    id: "synthetic-november-advance", employee_id: monthly.id, payroll_month: "2026-11-01",
    run_id: null, amount: 100000, paid_on: "2026-11-27", method: "cash",
  }];

  const client = window.supabase.createClient();
  const originalRpc = client.rpc;
  client.rpc = async (name, args) => {
    if (name === "payroll_pay_advance" && args.p_employee_id === monthly.id && args.p_payroll_month === "2026-12-01") {
      const prior = test.db.payroll_runs.find(row => row.employee_id === monthly.id && row.month === "2026-11-01");
      const adjustments = test.db.payroll_run_adjustments.filter(row => row.run_id === prior?.id).reduce((total,row)=>total+row.amount,0);
      const paid = test.db.payroll_payments.filter(row => row.employee_id === monthly.id && row.payroll_month === "2026-11-01" &&
        !test.db.payroll_payment_reversals.some(reversal => reversal.payment_id === row.id)).reduce((total,row)=>total+row.amount,0);
      if (!prior || prior.total + adjustments > paid) {
        test.rpcs.push({ name, args: structuredClone(args) });
        return { data: null, error: { code: "P0001", message: "PAYROLL_PREVIOUS_MONTH_UNSETTLED", details: "2026-11:" + (prior ? "balance_due" : "not_finalized") } };
      }
    }
    return originalRpc(name, args);
  };
  const originalFrom = client.from;
  client.from = table => {
    const query = originalFrom(table);
    if (table !== "payroll_runs") return query;
    let targetMonth;
    const equal = query.eq.bind(query);
    const resolveQuery = query.then.bind(query);
    query.eq = (column, value) => {
      if (column === "month") targetMonth = value;
      return equal(column, value);
    };
    query.then = (resolve, reject) => {
      if (targetMonth && targetMonth === test.failTargetMonth) {
        test.failedTargetReads = (test.failedTargetReads || 0) + 1;
        return Promise.resolve(resolve({data: null, error: {message: "Synthetic target lookup failure"}}));
      }
      if (targetMonth && targetMonth === test.deferTargetMonth) {
        test.deferTargetMonth = null;
        return new Promise(release => { test.releaseTargetRead = release; })
          .then(() => resolveQuery(resolve, reject))
          .finally(() => { test.resolvedDeferredTarget = true; });
      }
      return resolveQuery(resolve, reject);
    };
    return query;
  };
}

try {
  const context = await browser.newContext({ viewport: { width: 430, height: 932 }, isMobile: true, hasTouch: true });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.href.startsWith("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@")) {
      return route.fulfill({ contentType: "text/javascript", body: `(${installMock.toString()})("admin");(${seed.toString()})();` });
    }
    if (url.origin !== origin) return route.fulfill({ body: "" });
    const file = path.resolve(root, decodeURIComponent(url.pathname).replace(/^\/+/, ""));
    if (!file.startsWith(root + path.sep)) return route.fulfill({ status: 404 });
    try {
      const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
      return route.fulfill({ contentType: types[path.extname(file)] || "application/octet-stream", body: await readFile(file) });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-03T07:00:00Z"));
  const idle = () => page.waitForFunction(() => window.DGV_PAYROLL_APP?.state.loaded && !DGV_PAYROLL_APP.state.busy);
  const amount = page.locator('#paymentForm [name="amount"]');
  const actualDate = page.locator('#paymentForm [name="paid_on"]');
  const submitButton = page.locator('#paymentForm button[type="submit"]');
  const submit = () => submitButton.click();
  const salaryMonth = page.locator("#paymentSalaryMonth");
  const periodStatus = page.locator("#paymentPeriodStatus");
  const errorBox = page.locator("#paymentPreviousMonthError");
  const waitReady = () => page.waitForFunction(() => !document.querySelector('#paymentForm button[type="submit"]').disabled);
  const choosePeriod = async month => salaryMonth.evaluate((field, value) => {
    field.value = value;
    field.dispatchEvent(new Event("change", {bubbles: true}));
  }, month);
  const openPayment = async (employeeId, value) => {
    await page.locator("#paymentEmployee").selectOption(employeeId);
    await page.locator("#startPayment").click();
    await page.locator("#paymentDialog").waitFor({state: "visible"});
    if (value != null) {
      await waitReady();
      await amount.fill(String(value));
    }
  };
  const closeSignature = async () => {
    await page.locator("#evidenceDialog").waitFor({ state: "visible" });
    await page.locator("#evidenceForm [data-close]").click();
    await idle();
  };

  await page.goto(origin + "/payroll.html#payments");
  await idle();
  const [monthly, partTime] = await page.evaluate(() => __payrollTest.db.payroll_employees.map(employee => employee.id));
  assert.equal(await page.locator("#month").inputValue(), "2026-12");
  assert.match(await page.locator(".payment-start").innerText(), /전월 급여 정산[\s\S]*파트타임 일당/);
  await openPayment(monthly, 80000);
  assert.equal(await salaryMonth.inputValue(), "2026-12");
  assert.equal(await salaryMonth.isEditable(), true);
  assert.equal(await actualDate.inputValue(), "2026-12-03");
  await actualDate.fill("2026-12-02");
  assert.equal(await salaryMonth.inputValue(), "2026-12", "editing actual payment date must not move payroll months");
  await submit();
  await idle();
  assert.equal(await errorBox.isVisible(), true);
  assert.match(await errorBox.innerText(), /2026-11 급여가 아직 정산되지 않았습니다[\s\S]*số tiền còn lại/);
  assert.equal(await amount.inputValue(), "80000", "the rejected request leaves the form reviewable");
  const blocked = await page.evaluate(() => __payrollTest.rpcs.find(call => call.name === "payroll_pay_advance").args);
  assert.equal(blocked.p_payroll_month, "2026-12-01");
  assert.equal(blocked.p_paid_on, "2026-12-02");
  assert.equal(await page.evaluate(() => __payrollTest.db.payroll_payments.length), 1, "a rejected advance stores nothing");

  await page.locator("#openPreviousPayrollMonth").click();
  await waitReady();
  assert.equal(await page.locator("#paymentDialog").isVisible(), true);
  assert.equal(await salaryMonth.inputValue(), "2026-11");
  assert.equal(await page.locator("#month").inputValue(), "2026-12", "the prior-month shortcut only changes the form");
  assert.equal(await page.locator("#paymentEmployee").inputValue(), monthly);
  assert.equal(await actualDate.inputValue(), "2026-12-02");
  assert.equal(await amount.inputValue(), "80000");
  assert.equal(await errorBox.isVisible(), false);

  await choosePeriod("2026-12");
  await waitReady();
  assert.equal(await salaryMonth.inputValue(), "2026-12");
  await choosePeriod("2026-11");
  await waitReady();
  assert.equal(await salaryMonth.inputValue(), "2026-11");
  assert.equal(await actualDate.inputValue(), "2026-12-02", "switching payroll month back and forth preserves the actual date");
  await amount.fill("50000");
  await submit();
  await page.locator("#evidenceDialog").waitFor({ state: "visible" });
  assert.match(await page.locator("#evidencePaymentSummary").innerText(), /2026-12-02[\s\S]*2026-11/);
  await closeSignature();
  const credited = await page.evaluate(() => __payrollTest.db.payroll_payments.find(payment => payment.amount === 50000));
  assert.equal(credited.payroll_month, "2026-11-01");
  assert.equal(credited.paid_on, "2026-12-02");
  assert.equal(await page.locator("#month").inputValue(), "2026-12");

  // Daily staff can still use an earlier target when their previous payroll is unfinalized.
  await openPayment(partTime, 43217);
  assert.match(await page.locator("#paymentAdvanceRule").innerText(), /파트타임 일당은 전월 정산과 관계없이/);
  await submit();
  await closeSignature();
  const daily = await page.evaluate(() => __payrollTest.db.payroll_payments.find(payment => payment.amount === 43217));
  assert.equal(daily.employee_id, partTime);
  assert.equal(daily.payroll_month, "2026-12-01");
  assert.equal(daily.paid_on, "2026-12-03");

  // November has 7,030,000 confirmed, 150,000 net paid and a reversed 200,000
  // payment. The authoritative balance and maximum are exactly 6,880,000.
  await page.evaluate(employeeId => {
    const db = __payrollTest.db, runId = "synthetic-finalized-november";
    db.payroll_runs.push({id: runId, employee_id: employeeId, month: "2026-11-01", base_amount: 7000000,
      allowances: 0, deductions: 0, total: 7000000, snapshot: {unresolved: 0}});
    db.payroll_run_adjustments.push({id: "synthetic-november-adjustment", run_id: runId, amount: 30000});
    db.payroll_payments.push({id: "synthetic-reversed-november-payment", run_id: runId, employee_id: employeeId,
      payroll_month: "2026-11-01", paid_on: "2026-12-01", amount: 200000, method: "cash"});
    db.payroll_payment_reversals.push({id: "synthetic-november-reversal", payment_id: "synthetic-reversed-november-payment", reversed_on: "2026-12-02"});
    db.payroll_revision[0].version++;
  }, monthly);

  await openPayment(monthly, 12345);
  await page.evaluate(() => { __payrollTest.deferTargetMonth = "2026-11-01"; });
  await choosePeriod("2026-11");
  await page.waitForFunction(() => typeof __payrollTest.releaseTargetRead === "function");
  assert.equal(await submitButton.isDisabled(), true,"a pending target lookup cannot submit through the earlier binding");
  await choosePeriod("2026-12");
  await waitReady();
  const currentMax = await amount.getAttribute("max");
  await page.evaluate(() => __payrollTest.releaseTargetRead());
  await page.waitForFunction(() => __payrollTest.resolvedDeferredTarget);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await salaryMonth.inputValue(), "2026-12");
  assert.equal(await amount.getAttribute("max"),currentMax,"a late November response cannot overwrite December's limit");

  await page.evaluate(() => { __payrollTest.failTargetMonth = "2026-11-01"; });
  await choosePeriod("2026-11");
  await page.waitForFunction(() => __payrollTest.failedTargetReads === 1);
  await periodStatus.filter({hasText: /확인하지 못|조회 실패|Không thể/i}).waitFor();
  assert.equal(await submitButton.isDisabled(), true,"lookup failures must not silently fall back to a new advance");
  assert.equal(await amount.inputValue(), "12345");
  assert.equal(await page.locator("#month").inputValue(), "2026-12");
  await page.evaluate(() => { __payrollTest.failTargetMonth = null; });
  await choosePeriod("2026-12");
  await waitReady();
  await choosePeriod("2026-11");
  await waitReady();
  assert.equal(await amount.getAttribute("max"),"6880000");
  assert.match(await periodStatus.innerText(),/6[.,]880[.,]000/);

  const previousRpcCount=await page.evaluate(() => __payrollTest.rpcs.length);
  await amount.fill("6880001");
  assert.equal(await amount.evaluate(field => field.validity.rangeOverflow),true);
  if (await submitButton.isEnabled()) await submit();
  assert.equal(await page.evaluate(() => __payrollTest.rpcs.length),previousRpcCount,"the current target's max prevents overpayment");
  await amount.fill("6880000");
  await submit();
  const finalProof=page.locator("#evidenceDialog[data-settlement-signature]");
  await finalProof.waitFor({state:"visible"});
  assert.equal(await page.evaluate(() => __payrollTest.rpcs.length),previousRpcCount,"full payment for an older salary month waits for the receipt signature");
  await drawPayrollReceiptSignature(page,"Synthetic November recipient");
  await finalProof.locator('button[type="submit"]').click();
  await page.locator("#evidenceDialog").waitFor({state:"hidden"});
  await idle();
  const finalCall=await page.evaluate(() => __payrollTest.rpcs.find(call => call.name === "payroll_settle_signed" && call.args.p_amount === 6880000));
  assert.equal(finalCall.args.p_existing_run_id,"synthetic-finalized-november");
  assert.equal(finalCall.args.p_paid_on,"2026-12-03");
  assert.equal(await page.locator("#month").inputValue(),"2026-12");

  // Even when the top month itself is fully settled, the chooser remains
  // available so a new December advance can be recorded without moving it.
  await page.locator("#month").fill("2026-11");
  await page.locator("#month").dispatchEvent("change");
  await idle();
  await openPayment(monthly);
  await periodStatus.filter({hasText: /지급 완료|정산 완료|Đã trả đủ/i}).waitFor();
  assert.equal(await salaryMonth.inputValue(),"2026-11");
  assert.equal(await submitButton.isDisabled(),true);
  await choosePeriod("2026-12");
  await waitReady();
  await amount.fill("98765");
  await submit();
  await closeSignature();
  const advance=await page.evaluate(() => __payrollTest.db.payroll_payments.find(payment => payment.amount === 98765));
  assert.equal(advance.run_id,null);
  assert.equal(advance.payroll_month,"2026-12-01");
  assert.equal(advance.paid_on,"2026-12-03");
  assert.equal(await page.locator("#month").inputValue(),"2026-11");
  assert.deepEqual(errors, []);
  console.log("Editable payroll month browser passed: independent dates, prior-month shortcut, advance and finalized routing, net balances, stale and failed reads, and part-time exemption.");
} finally {
  await browser.close();
}
