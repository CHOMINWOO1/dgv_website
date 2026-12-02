import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMock } from "./helpers/payroll-browser-mock.mjs";
import { drawPayrollReceiptSignature } from "./helpers/payroll-navigation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = "https://payroll-settlement.test";
const browser = await chromium.launch({ headless: true, channel: process.env.PAYROLL_BROWSER_CHANNEL || "chrome" });

function seed() {
  const db = __payrollTest.db;
  for (const [number,name] of [[3,"Synthetic overpaid"],[4,"Synthetic zero"],[5,"Synthetic stale"],[6,"Synthetic legacy"],[7,"Synthetic daily"]]) {
    db.payroll_employees.push({id:"00000000-0000-4000-8000-00000000000"+number,device_user_id:String(18+number),name});
  }
  const [remaining, settled, overpaid,,,legacy,daily] = db.payroll_employees;
  for (const employee of db.payroll_employees) {
    Object.assign(employee, {active:true,employment_type:"full_time",hire_date:"2026-11-01",employment_status:"active"});
  }
  daily.employment_type="part_time";
  db.payroll_terms = db.payroll_employees.filter(employee=>employee!==daily).map(employee => ({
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
  const advance = (number, employee, amount, paid_on, payroll_month="2026-11-01") =>
    ({id:"11000000-0000-4000-8000-00000000000"+number,employee_id:employee.id,run_id:null,payroll_month,amount,paid_on,method:"cash"});
  db.payroll_payments = [
    advance(1,remaining,500000,"2026-11-25"),
    advance(2,remaining,120000,"2026-12-02"),
    advance(3,remaining,250000,"2026-12-01"),
    advance(4,remaining,130000,"2026-12-02","2026-12-01"),
    advance(5,settled,7000000,"2026-12-02"),
    advance(6,overpaid,7200000,"2026-12-02"),
    advance(7,legacy,120000,"2026-11-25"),
  ];
  db.payroll_payment_reversals = [{id:"reverse-advance",payment_id:db.payroll_payments[2].id,reversed_on:"2026-12-02"}];
  db.payroll_runs=[{id:"legacy-run",employee_id:legacy.id,month:"2026-11-01",base_amount:7000000,allowances:0,deductions:0,total:7000000,
    snapshot:{unresolved:0,minutes:12480,name:legacy.name,settlementMode:"monthly_net"}}];
  const signedPayment=db.payroll_payments[4];
  const canvas=document.createElement("canvas");canvas.width=240;canvas.height=90;
  const context=canvas.getContext("2d");context.fillStyle="white";context.fillRect(0,0,240,90);
  context.beginPath();context.moveTo(10,60);context.lineTo(50,15);context.lineTo(190,55);context.stroke();
  const bytes=Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), character=>character.charCodeAt(0));
  const storage_path=signedPayment.id+"/11000000-0000-4000-8000-000000000028.png";
  __payrollTest.storageObjects[storage_path]={bytes,mime:"image/png"};
  db.payroll_attachments=[{id:"existing-signature",payment_id:signedPayment.id,evidence_type:"signature",storage_path,
    mime_type:"image/png",byte_size:bytes.length,signed_name:"Synthetic previous recipient",acknowledged_at:"2026-12-02T02:00:00Z"}];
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
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror",error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-03T07:00:00Z"));
  const idle=()=>page.waitForFunction(()=>window.DGV_PAYROLL_APP?.state.loaded&&!DGV_PAYROLL_APP.state.busy);
  const amount = page.locator('#paymentForm [name="amount"]');
  const targetMonth = page.locator("#paymentSalaryMonth");
  const figure = name => page.locator("#settlementAmounts").getByTestId("settlement-"+name);
  const atomicCalls = () => page.evaluate(() => __payrollTest.rpcs.filter(call=>call.name==="payroll_settle_signed"));
  const legacyWrites = () => page.evaluate(() => __payrollTest.rpcs.filter(call=>["payroll_review","payroll_finalize","payroll_pay","payroll_pay_advance"].includes(call.name)));
  const records = () => page.evaluate(() => {
    const {db}=__payrollTest;
    return structuredClone({runs:db.payroll_runs,reviews:db.payroll_reviews,payments:db.payroll_payments,attachments:db.payroll_attachments,reversals:db.payroll_payment_reversals,revision:db.payroll_revision[0].version});
  });
  const storage = () => page.evaluate(() => Object.keys(__payrollTest.storageObjects).sort());
  const select = async id => { await page.locator("#employeeFilter").selectOption(id); };
  const confirm = async expected => {
    await page.locator("#finalize").click();
    assert.match(await page.locator("#confirmText").innerText(),expected);
    await page.locator('#confirmForm input[type="checkbox"]').check();
    await page.locator('#confirmForm button[type="submit"]').click();
    await idle();
  };
  const close = async id => {
    const dialog=page.locator("#"+id);
    await dialog.locator("[data-close]").click();
    await dialog.waitFor({state:"hidden"});
  };
  const payment = page.locator("#paymentDialog"), proof = page.locator("#evidenceDialog");
  const signButton = page.locator('#evidenceForm button[type="submit"]');
  const submitAmount = async () => {
    await payment.locator('button[type="submit"]').click();
    await page.locator("#evidenceDialog[data-settlement-signature]").waitFor({state:"visible"});
    await idle();
  };
  async function drawSignature(recipient) {
    await page.locator("#evidenceDialog[data-settlement-signature]").waitFor({state:"visible"});
    await drawPayrollReceiptSignature(page,recipient);
  }
  const capture = async () => { await signButton.click(); await idle(); };

  await page.goto(origin+"/payroll.html#ledger");
  await idle();
  await page.locator("#month").fill("2026-11");
  await page.locator("#month").dispatchEvent("change");
  await idle();
  const [remaining, settled, overpaid, zero, stale, legacy, daily] = await page.evaluate(() => __payrollTest.db.payroll_employees.map(row=>row.id));
  await select(remaining);
  assert.match(await figure("advances").innerText(),/620[.,]000/);
  assert.match(await figure("due").innerText(),/6[.,]380[.,]000/);
  await page.locator("#adjustmentNote").fill("Synthetic payroll adjustment");
  await page.locator("#allowances").fill("35000");
  await page.locator("#deductions").fill("12345");
  assert.match(await figure("due").innerText(),/6[.,]400[.,]000/,"use adjusted final gross minus only net advances assigned to this salary month");
  const initial=await records(), initialStorage=await storage();
  const initialAmount=/7[.,]020[.,]000[\s\S]*620[.,]000[\s\S]*6[.,]400[.,]000/;

  await confirm(initialAmount);
  await payment.waitFor({state:"visible"});
  assert.equal(await targetMonth.inputValue(),"2026-11");
  assert.equal(await targetMonth.isEditable(),false,"the prepared settlement cannot move to another salary month");
  assert.equal(await amount.inputValue(),"6400000");
  assert.equal(await amount.isEditable(),false,"a prepared settlement requires the complete balance");
  assert.equal(await page.locator('#paymentForm [name="paid_on"]').inputValue(),"2026-12-03");
  assert.deepEqual(await records(),initial,"opening payment does not save the reviewed wage or any disbursement");
  await close("paymentDialog");
  assert.deepEqual(await records(),initial);
  await page.locator("#allowances").fill("45000");
  assert.match(await page.locator("#draftTotal").innerText(),/7[.,]030[.,]000/,"the same draft is editable after cancelling payment");
  await page.locator("#allowances").fill("35000");

  await confirm(initialAmount);
  await submitAmount();
  const summary=await page.locator("#evidencePaymentSummary").innerText();
  for(const detail of [/2026-12-03/,/6[.,]400[.,]000/,/2026-11/])assert.match(summary,detail);
  await drawSignature("Synthetic cancelled recipient");
  await close("evidenceDialog");
  assert.deepEqual(await records(),initial,"cancelling a drawn signature leaves no run, review, payment or attachment");
  assert.deepEqual(await storage(),initialStorage,"signature is not staged until the final save");
  assert.equal(await page.locator("#allowances").inputValue(),"35000");
  assert.equal(await page.locator("#deductions").inputValue(),"12345");
  assert.equal(await page.locator("#adjustmentNote").inputValue(),"Synthetic payroll adjustment");
  assert.deepEqual(await atomicCalls(),[]);
  assert.deepEqual(await legacyWrites(),[]);

  await confirm(initialAmount);
  await submitAmount();
  await drawSignature("Synthetic signing recipient");
  await page.evaluate(()=>{__payrollTest.failUploadOnce=true;});
  await capture();
  assert.equal(await proof.isVisible(),true);
  assert.deepEqual(await records(),initial,"an upload failure is recoverable without any payroll writes");
  assert.deepEqual(await atomicCalls(),[]);
  assert.deepEqual(await storage(),initialStorage);

  await page.evaluate(()=>{__payrollTest.loseSettlementResponseOnce=true;});
  await capture();
  assert.equal(await proof.isVisible(),true,"an uncertain response leaves the same signature ready to retry");
  const committed=await records();
  const run=committed.runs.find(row=>row.employee_id===remaining);
  const paid=committed.payments.find(row=>row.run_id===run.id);
  const signed=committed.attachments.find(row=>row.payment_id===paid.id);
  assert.equal(run.total,7020000);
  assert.equal(run.month,"2026-11-01");
  assert.equal(paid.payroll_month,"2026-11-01");
  assert.equal(paid.paid_on,"2026-12-03");
  assert.equal(paid.amount,6400000);
  assert.equal(signed.signed_name,"Synthetic signing recipient");
  assert.equal(committed.reviews.filter(row=>row.employee_id===remaining).length,1);
  const successfulStorage=await storage();
  assert.equal(successfulStorage.length,initialStorage.length+1);
  await capture();
  await proof.waitFor({state:"hidden"});
  const retries=await atomicCalls();
  assert.equal(retries.length,2);
  assert.deepEqual(retries[1].args,retries[0].args,"retry reuses the entire original signed request");
  assert.equal(paid.id,retries[0].args.p_request_id);
  assert.equal(signed.storage_path,paid.id+"/"+paid.id+".png");
  assert.deepEqual(await records(),committed,"a lost success response never duplicates anything");
  assert.deepEqual(await storage(),successfulStorage);
  assert.deepEqual(await legacyWrites(),[]);
  assert.match(await figure("advances").innerText(),/620[.,]000/);
  assert.match(await figure("paid-after").innerText(),/6[.,]400[.,]000/);
  assert.equal(await figure("due").innerText(),"0 VND");

  await select(settled);
  assert.equal(await figure("due").innerText(),"0 VND");
  await confirm(/7[.,]000[.,]000[\s\S]*남은 지급액[\s\S]*0 VND/);
  assert.equal(await payment.isVisible(),false);
  assert.equal(await proof.isVisible(),false,"a valid earlier signature is reused");
  const covered=await records(), coveredCall=(await atomicCalls()).at(-1).args;
  assert.equal(coveredCall.p_amount,0);
  assert.equal(coveredCall.p_payment_id,initial.payments[4].id);
  assert.equal(coveredCall.p_storage_path,null);
  assert.equal(covered.payments.length,committed.payments.length);
  assert.equal(covered.attachments.length,committed.attachments.length);
  assert.ok(covered.runs.some(row=>row.employee_id===settled));

  await select(overpaid);
  assert.equal(await figure("due").innerText(),"0 VND");
  assert.match(await figure("overpaid").innerText(),/200[.,]000/);
  const excessTotal=/7[.,]000[.,]000[\s\S]*7[.,]200[.,]000[\s\S]*남은 지급액[\s\S]*0 VND/;
  await confirm(excessTotal);
  assert.equal(await payment.isVisible(),false);
  await drawSignature("Synthetic earlier payment recipient");
  await close("evidenceDialog");
  assert.deepEqual(await records(),covered,"cancelling a prepaid unsigned receipt leaves no settlement or cash write");
  await confirm(excessTotal);
  await drawSignature("Synthetic earlier payment recipient");
  await capture();
  await proof.waitFor({state:"hidden"});
  const excess=await records(), excessCall=(await atomicCalls()).at(-1).args;
  assert.equal(excessCall.p_amount,0);
  assert.equal(excessCall.p_payment_id,initial.payments[5].id);
  assert.equal(excess.payments.length,covered.payments.length);
  assert.equal(excess.attachments.filter(row=>row.payment_id===initial.payments[5].id).length,1);
  assert.match(await figure("overpaid").innerText(),/200[.,]000/);

  await select(zero);
  await page.locator("#adjustmentNote").fill("Synthetic full deduction");
  await page.locator("#deductions").fill("7000000");
  await confirm(/남은 지급액[\s\S]*0 VND/);
  assert.equal(await payment.isVisible(),false);
  assert.equal(await proof.isVisible(),false);
  const zeroResult=await records(), zeroCall=(await atomicCalls()).at(-1).args;
  assert.equal(zeroCall.p_amount,0);
  assert.equal(zeroCall.p_payment_id,null);
  assert.equal(zeroResult.runs.find(row=>row.employee_id===zero).total,0);
  assert.equal(zeroResult.payments.length,excess.payments.length);
  assert.equal(zeroResult.attachments.length,excess.attachments.length);

  await select(stale);
  await confirm(/7[.,]000[.,]000/);
  await submitAmount();
  await drawSignature("Synthetic stale recipient");
  await page.evaluate(()=>{__payrollTest.db.payroll_revision[0].version++;});
  const staleBaseline=await records(),staleStorage=await storage();
  await capture();
  await proof.waitFor({state:"hidden"});
  assert.match(await page.locator("#notice").innerText(),/변경|다시|reload|stale/i);
  assert.deepEqual(await records(),staleBaseline,"stale reviewed salary cannot settle or create a payment");
  await page.waitForFunction(expected=>JSON.stringify(Object.keys(__payrollTest.storageObjects).sort())===JSON.stringify(expected),staleStorage);
  assert.equal(await page.locator("#finalize").isEnabled(),true);
  await page.locator("#refresh").click();
  await idle();

  await select(legacy);
  assert.match(await figure("status").innerText(),/일부 지급 · 미확정/,"an old frozen amount does not imply settlement");
  await page.locator("#paySettlementBalance").click();
  await payment.waitFor({state:"visible"});
  assert.equal(await amount.inputValue(),"6880000");
  await submitAmount();
  await drawSignature("Synthetic legacy settlement recipient");
  await capture();
  await proof.waitFor({state:"hidden"});
  const legacyResult=await records(), legacyCall=(await atomicCalls()).at(-1).args;
  assert.equal(legacyCall.p_existing_run_id,"legacy-run");
  assert.deepEqual(legacyResult.runs.find(row=>row.employee_id===legacy),initial.runs[0],"historical frozen wages retain their captured calculation");
  assert.equal(legacyResult.reviews.some(row=>row.employee_id===legacy),false);
  const legacyPayment=legacyResult.payments.find(row=>row.run_id==="legacy-run");
  assert.equal(legacyPayment.amount,6880000);
  assert.match(await figure("status").innerText(),/확정 · 지급 완료/);

  await page.locator('[data-payroll-tab="payments"]').click();
  await page.locator("#paymentEmployee").selectOption(legacy);
  await page.locator(`[data-reverse="${legacyPayment.id}"]`).click();
  await page.locator('#amendForm [name="reason"]').fill("Synthetic signed legacy payment reversal");
  await page.locator('#amendForm button[type="submit"]').click();
  await idle();
  const cancelled=await records();
  assert.deepEqual(cancelled.runs,legacyResult.runs);
  assert.deepEqual(cancelled.payments,legacyResult.payments);
  assert.deepEqual(cancelled.attachments,legacyResult.attachments,"reversal preserves the previously signed payment and its receipt");
  assert.ok(cancelled.reversals.some(row=>row.payment_id===legacyPayment.id));
  assert.match(await page.getByTestId("payment-status").innerText(),/일부 지급 · 미확정/);
  assert.match(await page.getByTestId("payment-remaining").innerText(),/6[.,]880[.,]000/);
  await page.locator('[data-payroll-tab="ledger"]').click();
  assert.match(await figure("status").innerText(),/일부 지급 · 미확정/);
  assert.equal(await page.locator("#paySettlementBalance").isVisible(),true);

  await page.locator('[data-payroll-tab="payments"]').click();
  await page.locator("#paymentEmployee").selectOption(daily);
  await page.locator("#startPayment").click();
  await payment.waitFor({state:"visible"});
  await amount.fill("25000");
  await payment.locator('button[type="submit"]').click();
  await proof.waitFor({state:"visible"});
  assert.equal(await proof.getAttribute("data-settlement-signature"),null,"ordinary advances keep their independent receipt workflow");
  await close("evidenceDialog");
  const writes=await legacyWrites();
  assert.equal(writes.length,1);
  assert.equal(writes[0].name,"payroll_pay_advance");
  assert.equal(writes[0].args.p_amount,25000);
  assert.equal((await records()).payments.find(row=>row.employee_id===daily).run_id,null);
  assert.deepEqual(errors,[]);
  console.log("Signed payroll settlement passed: cancellation without writes, editable drafts, exact full balance, signature-first atomic records and exact retry, covered/overpaid and zero wage paths, stale protection, legacy completion and independent advances.");
} finally {
  await browser.close();
}
