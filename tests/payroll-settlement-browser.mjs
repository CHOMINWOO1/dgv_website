import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMock } from "./helpers/payroll-browser-mock.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = "https://payroll-settlement.test";
const browser = await chromium.launch({ headless: true, channel: process.env.PAYROLL_BROWSER_CHANNEL || "chrome" });

function seed() {
  const db = __payrollTest.db;
  db.payroll_employees.push({id:"00000000-0000-4000-8000-000000000003",device_user_id:"21",name:"Synthetic overpaid"});
  const [remaining, settled, overpaid] = db.payroll_employees;
  for (const employee of db.payroll_employees) {
    Object.assign(employee, {active:true,employment_type:"full_time",hire_date:"2026-11-01",employment_status:"active"});
  }
  db.payroll_terms = db.payroll_employees.map(employee => ({
    id:"term-"+employee.id,employee_id:employee.id,effective_from:"2026-11-01",pay_type:"monthly",monthly_settlement:"monthly_net",
    rate:7000000,weekly_rest_day:0,shift_start:"10:00:00",shift_end:"20:00:00",break_start:"12:00:00",break_end:"14:00:00",
  }));
  db.payroll_attendance_raw = [];
  for (const employee of db.payroll_employees) for (let day=1; day<=30; day++) {
    if ([1,8,15,22].includes(day)) continue;
    const date = `2026-11-${String(day).padStart(2,"0")}`;
    for (const [punch_type, time] of [["in","10:00:00"],["out","20:00:00"]]) {
      db.payroll_attendance_raw.push({id:`${employee.id}-${date}-${punch_type}`,employee_id:employee.id,occurred_at:`${date}T${time}`,punch_type});
    }
  }
  const advance = (id, employee, amount, paid_on, payroll_month="2026-11-01") =>
    ({id,employee_id:employee.id,run_id:null,payroll_month,amount,paid_on,method:"cash"});
  db.payroll_payments = [
    advance("first-advance",remaining,500000,"2026-11-25"),
    advance("late-november-advance",remaining,120000,"2026-12-02"),
    advance("reversed-advance",remaining,250000,"2026-12-01"),
    advance("unrelated-december",remaining,130000,"2026-12-02","2026-12-01"),
    advance("exact-pay",settled,7000000,"2026-12-02"),
    advance("excess-pay",overpaid,7200000,"2026-12-02"),
  ];
  db.payroll_payment_reversals = [{id:"reverse-advance",payment_id:"reversed-advance",reversed_on:"2026-12-02"}];
}

try {
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.href.startsWith("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@")) {
      return route.fulfill({contentType:"text/javascript",body:`(${installMock.toString()})("admin");(${seed.toString()})();`});
    }
    if (url.origin !== origin) return route.fulfill({body:""});
    const file = path.resolve(root,decodeURIComponent(url.pathname).replace(/^\/+/,""));
    if (!file.startsWith(root+path.sep)) return route.fulfill({status:404});
    try {
      const types={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8"};
      return route.fulfill({contentType:types[path.extname(file)]||"application/octet-stream",body:await readFile(file)});
    } catch {
      return route.fulfill({status:404});
    }
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror",error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-03T07:00:00Z"));
  const idle=()=>page.waitForFunction(()=>window.DGV_PAYROLL_APP?.state.loaded&&!DGV_PAYROLL_APP.state.busy);
  const amount = page.locator('#paymentForm [name="amount"]');
  const targetMonth = page.locator("#paymentSalaryMonth");
  const figure = name => page.locator("#settlementAmounts").getByTestId("settlement-"+name);
  const paymentCalls = () => page.evaluate(() => __payrollTest.rpcs.filter(call=>["payroll_pay","payroll_pay_advance"].includes(call.name)));
  const select = async id => {
    await page.locator("#employeeFilter").selectOption(id);
    await page.locator("#finalize").waitFor({state:"visible"});
  };
  const confirm = async expected => {
    await page.locator("#finalize").click();
    assert.match(await page.locator("#confirmText").innerText(),expected);
    await page.locator('#confirmForm input[type="checkbox"]').check();
    await page.locator('#confirmForm button[type="submit"]').click();
    await idle();
  };

  await page.goto(origin+"/payroll.html#ledger");
  await idle();
  await page.locator("#month").fill("2026-11");
  await page.locator("#month").dispatchEvent("change");
  await idle();
  const [remaining, settled, overpaid] = await page.evaluate(() => __payrollTest.db.payroll_employees.map(row=>row.id));
  await select(remaining);
  assert.match(await figure("advances").innerText(),/620[.,]000/);
  assert.match(await figure("due").innerText(),/6[.,]380[.,]000/);
  assert.equal(await figure("paid-after").count(),0);
  await page.locator("#adjustmentNote").fill("Synthetic payroll adjustment");
  await page.locator("#allowances").fill("35000");
  await page.locator("#deductions").fill("12345");
  assert.match(await figure("due").innerText(),/6[.,]400[.,]000/,"the amount due uses the adjusted final gross minus net same-month advances");
  assert.match(await page.locator("#draftTotal").innerText(),/7[.,]020[.,]000/);

  await confirm(/7[.,]020[.,]000[\s\S]*620[.,]000[\s\S]*6[.,]400[.,]000/);
  await page.locator("#paymentDialog").waitFor({state:"visible"});
  assert.equal(await targetMonth.inputValue(),"2026-11");
  assert.equal(await targetMonth.isEditable(),false,"the automatic balance payment is scoped to the finalized run");
  assert.equal(await amount.inputValue(),"6400000");
  assert.equal(await amount.getAttribute("max"),"6400000");
  assert.equal(await page.locator('#paymentForm [name="paid_on"]').inputValue(),"2026-12-03");
  const run=await page.evaluate(id=>__payrollTest.db.payroll_runs.find(row=>row.employee_id===id),remaining);
  assert.equal(run.total,7020000);
  assert.equal(run.month,"2026-11-01");
  assert.deepEqual(await paymentCalls(),[],"payroll confirmation opens payment entry without writing a payment");

  await page.locator('#paymentForm [data-close]').click();
  assert.equal(await page.locator("#paymentDialog").isVisible(),false);
  assert.deepEqual(await paymentCalls(),[],"closing the payment entry writes nothing");
  await page.locator("#paySettlementBalance").click();
  await page.locator("#paymentDialog").waitFor({state:"visible"});
  assert.equal(await amount.inputValue(),"6400000");
  assert.equal(await targetMonth.inputValue(),"2026-11");
  await page.locator('#paymentForm button[type="submit"]').click();
  await page.locator("#evidenceDialog").waitFor({state:"visible"});
  await idle();
  const calls=await paymentCalls();
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,"payroll_pay");
  assert.equal(calls[0].args.p_run_id,run.id);
  assert.equal(calls[0].args.p_amount,6400000);
  assert.equal(calls[0].args.p_paid_on,"2026-12-03");
  assert.match(await page.locator("#evidencePaymentSummary").innerText(),/2026-12-03[\s\S]*6[.,]400[.,]000[\s\S]*2026-11/);

  await page.locator('#evidenceForm [name="signed_name"]').fill("Synthetic signing recipient");
  const canvas=page.locator("#signatureCanvas");
  await canvas.scrollIntoViewIfNeeded();
  const box=await canvas.boundingBox();
  await page.mouse.move(box.x+20,box.y+50);
  await page.mouse.down();
  await page.mouse.move(box.x+90,box.y+20,{steps:8});
  await page.mouse.move(box.x+150,box.y+65,{steps:8});
  await page.mouse.up();
  await page.locator('#evidenceForm [name="acknowledged"]').check();
  await page.locator('#evidenceForm button[type="submit"]').click();
  await page.locator("#evidenceDialog").waitFor({state:"hidden"});
  await idle();
  const evidence=await page.evaluate(id=>{
    const db=__payrollTest.db;
    const payment=db.payroll_payments.find(row=>row.run_id===id&&row.amount===6400000);
    return {payment,attachment:db.payroll_attachments.find(row=>row.payment_id===payment?.id)};
  },run.id);
  assert.equal(evidence.payment.payroll_month,"2026-11-01");
  assert.equal(evidence.attachment.evidence_type,"signature");
  assert.equal(evidence.attachment.signed_name,"Synthetic signing recipient");
  assert.equal((await paymentCalls()).length,1,"signing cannot duplicate a payment");
  assert.match(await figure("advances").innerText(),/620[.,]000/);
  assert.match(await figure("paid-after").innerText(),/6[.,]400[.,]000/);
  assert.equal(await figure("due").innerText(),"0 VND");

  await select(settled);
  assert.equal(await figure("due").innerText(),"0 VND");
  await confirm(/7[.,]000[.,]000[\s\S]*남은 지급액[\s\S]*0 VND/);
  assert.equal(await page.locator("#paymentDialog").isVisible(),false);
  assert.equal(await page.locator("#paySettlementBalance").count(),0);

  await select(overpaid);
  assert.equal(await figure("due").innerText(),"0 VND");
  assert.match(await figure("overpaid").innerText(),/200[.,]000/);
  await confirm(/7[.,]000[.,]000[\s\S]*7[.,]200[.,]000[\s\S]*남은 지급액[\s\S]*0 VND/);
  assert.equal(await page.locator("#paymentDialog").isVisible(),false);
  assert.equal(await page.locator("#paySettlementBalance").count(),0);
  assert.match(await figure("overpaid").innerText(),/200[.,]000/);
  assert.equal((await paymentCalls()).length,1,"zero and overpaid balances cannot start another payout");
  assert.deepEqual(errors,[]);
  console.log("Payroll settlement browser passed: net advances and live draft, exact finalized balance, no automatic payout, cancellation and reopening, signature linkage, and zero or overpaid settlement.");
} finally {
  await browser.close();
}
