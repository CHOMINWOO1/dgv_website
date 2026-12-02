import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMock } from "./helpers/payroll-browser-mock.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = "https://prior-payroll-month.test";
const browser = await chromium.launch({ headless: true, channel: process.env.PAYROLL_BROWSER_CHANNEL || "chrome" });

function seed() {
  const test = window.__payrollTest;
  const [monthly, partTime] = test.db.payroll_employees;
  Object.assign(monthly, { name: "Synthetic monthly", employment_type: "full_time", hire_date: "2026-11-01" });
  Object.assign(partTime, { name: "Synthetic daily", employment_type: "part_time", hire_date: "2026-11-01" });
  test.db.payroll_terms = [{
    id: "synthetic-monthly-term", employee_id: monthly.id, effective_from: "2026-11-01", pay_type: "monthly",
    monthly_settlement: "monthly_net", rate: 7000000, weekly_rest_day: 0, shift_start: "10:00:00",
    shift_end: "20:00:00", break_start: "12:00:00", break_end: "14:00:00",
  }];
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
  test.db.payroll_runs = [];
  test.db.payroll_payments = [{
    id: "synthetic-november-advance", employee_id: monthly.id, payroll_month: "2026-11-01",
    run_id: null, amount: 100000, paid_on: "2026-11-27", method: "cash",
  }];

  const client = window.supabase.createClient();
  const original = client.rpc;
  client.rpc = async (name, args) => {
    if (name === "payroll_pay_advance" && args.p_employee_id === monthly.id && args.p_payroll_month === "2026-12-01") {
      test.rpcs.push({ name, args: structuredClone(args) });
      return { data: null, error: { code: "P0001", message: "PAYROLL_PREVIOUS_MONTH_UNSETTLED" } };
    }
    return original(name, args);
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
  const submit = () => page.locator('#paymentForm button[type="submit"]').click();
  const salaryMonth = page.locator("#paymentSalaryMonth");
  const errorBox = page.locator("#paymentPreviousMonthError");
  const openPayment = async (employeeId, value) => {
    await page.locator("#paymentEmployee").selectOption(employeeId);
    await page.locator("#startPayment").click();
    await amount.fill(String(value));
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
  assert.equal(await salaryMonth.isEditable(), false);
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
  await idle();
  assert.equal(await page.locator("#paymentDialog").isVisible(), false);
  assert.equal(await page.locator("#month").inputValue(), "2026-11");
  assert.equal(await page.locator("#paymentEmployee").inputValue(), monthly);
  assert.match(await page.getByTestId("payment-remaining").innerText(), /6[.,]900[.,]000/, "the unfinalized prior-month balance is accessible");

  await openPayment(monthly, 50000);
  assert.equal(await salaryMonth.inputValue(), "2026-11");
  assert.equal(await actualDate.inputValue(), "2026-12-03");
  assert.equal(await errorBox.isVisible(), false);
  await submit();
  await closeSignature();
  const credited = await page.evaluate(() => __payrollTest.db.payroll_payments.find(payment => payment.amount === 50000));
  assert.equal(credited.payroll_month, "2026-11-01");
  assert.equal(credited.paid_on, "2026-12-03");

  await page.locator("#month").fill("2026-12");
  await page.locator("#month").dispatchEvent("change");
  await idle();
  await openPayment(partTime, 43217);
  assert.match(await page.locator("#paymentAdvanceRule").innerText(), /파트타임 일당은 전월 정산과 관계없이/);
  await submit();
  await closeSignature();
  const daily = await page.evaluate(() => __payrollTest.db.payroll_payments.find(payment => payment.amount === 43217));
  assert.equal(daily.employee_id, partTime);
  assert.equal(daily.payroll_month, "2026-12-01");
  assert.equal(daily.paid_on, "2026-12-03");
  assert.deepEqual(errors, []);
  console.log("Prior-month payment browser passed: explicit dates, recoverable rejection, unfinalized prior balance, earlier salary payment, and part-time daily success.");
} finally {
  await browser.close();
}
