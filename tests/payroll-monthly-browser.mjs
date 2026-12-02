import { installMock } from "./helpers/payroll-browser-mock.mjs";
import { closePayrollPaymentDialog, openPayrollView } from "./helpers/payroll-navigation.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const mime={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8"};
const origin="http://127.0.0.1:61206";
const browser=await chromium.launch({headless:true,channel:process.env.PAYROLL_BROWSER_CHANNEL||"chrome"});
const context=await browser.newContext({viewport:{width:1440,height:1000}});
await context.addInitScript(()=>{window.print=()=>{window.__printed=true;};});
await context.route("**/*",async route=>{
  const url=route.request().url();
  if(url.startsWith("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@"))return route.fulfill({contentType:"text/javascript",body:`(${installMock.toString()})("admin");`});
  if(new URL(url).origin!==origin)return route.fulfill({body:""});
  try{
    const relative=decodeURIComponent(new URL(url).pathname).replace(/^\/+/,"")||"payroll.html";
    const file=path.resolve(root,relative);
    if(!file.startsWith(root+path.sep))throw new Error("invalid path");
    return route.fulfill({contentType:mime[path.extname(file)]||"application/octet-stream",body:await readFile(file)});
  }catch{return route.fulfill({status:404,body:""});}
});
const page=await context.newPage(),errors=[];page.on("pageerror",error=>errors.push(error.message));page.setDefaultTimeout(10000);
const employee="00000000-0000-4000-8000-000000000001";
const idle=()=>page.waitForFunction(()=>!document.getElementById("workspace").disabled);
const field=(form,name)=>page.locator(`#${form} [name="${name}"]`);
const submit=async form=>{await page.locator(`#${form} button[type="submit"]`).click();await idle();};
const refresh=async()=>{await page.locator("#refresh").click();await idle();};
const summary=()=>page.evaluate(id=>DGV_PAYROLL_APP.state.summaries.find(row=>row.employee_id===id),employee);
const closeDay=async(type,manual=false,date="2026-09-02")=>{await field("dayForm","day_type").selectOption(type);await field("dayForm","check_in").fill(manual?`${date}T10:00`:"");await field("dayForm","check_out").fill(manual?`${date}T20:00`:"");await field("dayForm","reason").fill("Synthetic administrator calendar override");await submit("dayForm");};
try{
  await page.goto(`${origin}/payroll.html`);await page.locator("#ledgerBody [data-employee]").first().waitFor();
  await page.evaluate(id=>{
    __payrollTest.db.payroll_employees.find(employee=>employee.id===id).employment_type="full_time";
    // September has five Wednesdays, so this weekly rest pattern plans 25 × 8h.
    for(let day=1;day<=30;day++){
      const date=`2026-09-${String(day).padStart(2,"0")}`;if(new Date(`${date}T00:00:00Z`).getUTCDay()===3)continue;
      for(const time of ["10:00:00","20:00:00"])__payrollTest.db.payroll_attendance_raw.push({id:`monthly-${date}-${time}`,employee_id:id,occurred_at:`${date}T${time}`,device_id:"1"});
    }
    __payrollTest.db.payroll_revision[0].version++;
  },employee);
  await page.locator("#month").fill("2026-09");await page.locator("#month").dispatchEvent("change");await idle();await page.locator("#employeeFilter").selectOption(employee);
  await openPayrollView(page,"employees");
  await page.locator("#addTerms").click();
  assert.equal(await field("termsForm","pay_type").inputValue(),"hourly","salary edits start from the existing contract");
  assert.equal(await field("termsForm","break_start").inputValue(),"13:00");assert.equal(await field("termsForm","break_end").inputValue(),"15:00");
  await field("termsForm","pay_type").selectOption("monthly");await field("termsForm","monthly_settlement").selectOption("monthly_net");
  await field("termsForm","break_start").fill("12:00");await field("termsForm","break_end").fill("14:00");
  assert.equal(await field("termsForm","weekly_rest_day").inputValue(),"0");
  await field("termsForm","rate").fill("7000000");await field("termsForm","weekly_rest_day").selectOption("3");
  assert.equal(await field("termsForm","monthly_extra_hourly_rate").count(),0,"monthly extra hourly rate is calculated automatically without a separate input");
  await submit("termsForm");await openPayrollView(page,"ledger");
  let row=await summary();
  assert.equal(row.settlementMode,"monthly_net");assert.equal(row.monthlyPlannedMinutes,12000);assert.equal(row.monthlyActualMinutes,12000);assert.equal(row.monthlyBalanceMinutes,0);assert.equal(row.monthlyExtraAmount,0);assert.equal(row.baseAmount,7000000);assert.equal(row.statutoryAmount,0);assert.equal(row.scheduleDefaultUsed,true);
  assert.equal(row.daily.find(day=>day.date==="2026-09-01").minutes,480,"12–14 break is excluded from ten-hour presence");
  assert.equal(await page.evaluate(()=>__payrollTest.db.payroll_days.length),0,"automatic baseline does not create redundant stored day rows");
  assert.match(await page.locator('[data-testid="month-plan"]').innerText(),/200h 0m/);

  await page.evaluate(id=>{__payrollTest.db.payroll_attendance_raw.find(r=>r.employee_id===id&&r.occurred_at==="2026-09-01T20:00:00").occurred_at="2026-09-01T19:30:00";__payrollTest.db.payroll_revision[0].version++;},employee);await refresh();row=await summary();
  assert.equal(row.monthlyBalanceMinutes,-30);assert.equal(row.monthlyExtraMinutes,0);assert.equal(row.monthlyExtraAmount,0);assert.equal(row.baseAmount,7000000);assert.match(await page.locator("#draftTotal").innerText(),/7[.,]000[.,]000/);

  await page.evaluate(id=>{__payrollTest.db.payroll_attendance_raw.find(r=>r.employee_id===id&&r.occurred_at==="2026-09-01T19:30:00").occurred_at="2026-09-01T20:30:00";__payrollTest.db.payroll_attendance_raw.find(r=>r.employee_id===id&&r.occurred_at==="2026-09-03T20:00:00").occurred_at="2026-09-03T19:30:00";__payrollTest.db.payroll_revision[0].version++;},employee);await refresh();row=await summary();
  assert.equal(row.monthlyBalanceMinutes,0);assert.equal(row.monthlyExtraAmount,0,"one day's extra offsets another day's shortfall before pay");
  await page.evaluate(id=>{__payrollTest.db.payroll_attendance_raw.find(r=>r.employee_id===id&&r.occurred_at==="2026-09-03T19:30:00").occurred_at="2026-09-03T20:00:00";__payrollTest.db.payroll_revision[0].version++;},employee);await refresh();row=await summary();
  assert.equal(row.monthlyActualMinutes,12030);assert.equal(row.monthlyExtraMinutes,30);assert.equal(row.monthlyExtraHourlyRate,35000);assert.equal(row.monthlyExtraAmount,17500,"30 extra minutes use monthly base divided by 200 planned hours");assert.equal(row.statutoryAmount,0);
  assert.equal(await page.locator("#finalize").isDisabled(),false,"monthly net hours do not require daily statutory approvals");
  assert.match(await page.locator('[data-testid="month-extra-amount"]').innerText(),/17[.,]500/);

  // A manual work day overrides the Wednesday default without touching punches.
  const raw=await page.evaluate(()=>structuredClone(__payrollTest.db.payroll_attendance_raw));
  await openPayrollView(page,"attendance");
  await page.locator('#calendar [data-day="2026-09-02"]').click();await closeDay("work",true);row=await summary();
  assert.equal(row.monthlyPlannedMinutes,12480);assert.equal(row.monthlyActualMinutes,12510);assert.equal(row.monthlyExtraAmount,16827,"calendar changes recalculate the automatic rate; payable amount rounds only at the end");
  assert.deepEqual(await page.evaluate(()=>__payrollTest.db.payroll_attendance_raw),raw);
  await page.locator('#calendar [data-day="2026-09-02"]').click();await closeDay("rest");row=await summary();assert.equal(row.monthlyPlannedMinutes,12000);assert.equal(row.monthlyActualMinutes,12030);

  await openPayrollView(page,"ledger");
  await page.locator("#allowances").fill("100");await page.locator("#deductions").fill("50");await page.locator("#adjustmentNote").fill("Synthetic additional approved amounts");
  await page.locator("#saveReview").click();await idle();assert.match(await page.locator("#draftTotal").innerText(),/7[.,]017[.,]550/);
  await page.locator("#finalize").click();await page.locator('#confirmForm input[type="checkbox"]').check();await submit("confirmForm");
  await closePayrollPaymentDialog(page);
  const run=await page.evaluate(()=>__payrollTest.db.payroll_runs[0]);assert.equal(run.base_amount,7000000);assert.equal(run.allowances,17600);assert.equal(run.deductions,50);assert.equal(run.total,7017550);assert.equal(run.snapshot.monthlyExtraAmount,17500);assert.equal(run.snapshot.statutoryAmount,0);
  assert.equal(run.snapshot.payRounding == null,true,"September finalization retains exact VND");
  await page.evaluate(id=>{const term=__payrollTest.db.payroll_terms.find(t=>t.employee_id===id&&t.monthly_settlement==="monthly_net");term.rate=9000000;__payrollTest.db.payroll_revision[0].version++;},employee);await refresh();
  assert.match(await page.locator('[data-testid="month-extra-amount"]').innerText(),/17[.,]500/,"finalized monthly view keeps its saved rate and premium");
  await openPayrollView(page,"payments");
  await page.locator("#exportKind").selectOption("ledger");await page.locator("#previewTax").click();await idle();await page.locator("#taxReviewed").check();
  // Restricted desktop runners can validate the exact generated XLSX without
  // requesting an OS-managed browser download. Default CI still downloads it.
  let bytes;
  if(process.env.PAYROLL_CAPTURE_DOWNLOAD){await page.evaluate(()=>{window.DGV_XLSX={...DGV_XLSX,downloadWorkbook(options){window.__testWorkbookBytes=Array.from(DGV_XLSX.buildWorkbookBytes(options));}};});await page.locator('#downloadTax').click();await idle();bytes=Buffer.from(await page.evaluate(()=>window.__testWorkbookBytes));}
  else {const downloadEvent=page.waitForEvent("download");await page.locator("#downloadTax").click();const workbook=await downloadEvent;bytes=await readFile(await workbook.path());}
  const xml=bytes.toString();
  assert.equal(bytes.readUInt32LE(),0x04034b50);assert.match(xml,/월 기준분/);assert.match(xml,/초과수당 시급/);assert.match(xml,/<v>12000<\/v>/);assert.match(xml,/<v>12030<\/v>/);assert.match(xml,/<v>35000<\/v>/);assert.match(xml,/<v>17500<\/v>/);assert.match(xml,/<v>7017550<\/v>/);
  const popupEvent=page.waitForEvent("popup");await page.locator("#printTax").click();const popup=await popupEvent;await popup.waitForFunction(()=>window.__printed===true);assert.match(await popup.locator("body").innerText(),/월 정산시급/);assert.match(await popup.locator("body").innerText(),/7[.,]017[.,]550/);assert.match(await popup.locator("body").innerText(),/35[.,]000/);assert.equal(await popup.locator("table").count(),1);
  await page.locator("#closeTaxPreview").click();await openPayrollView(page,"ledger");
  if(process.env.PAYROLL_SCREENSHOTS){
    await page.evaluate(id=>{__payrollTest.db.payroll_terms.find(t=>t.employee_id===id&&t.monthly_settlement==="monthly_net").rate=7000000;__payrollTest.db.payroll_revision[0].version++;},employee);await refresh();
  }
  if(process.env.PAYROLL_SCREENSHOTS){const folder=process.env.PAYROLL_SCREENSHOTS;await mkdir(folder,{recursive:true});await page.evaluate(()=>{const p=document.createElement("p");p.textContent="화면 미리보기 · 예시 데이터 / Bản xem thử · Dữ liệu mẫu";p.className="notice";document.getElementById("employeeDetail").prepend(p);});await page.locator("#employeeDetail").screenshot({path:path.join(folder,"payroll-monthly-desktop.png")});await popup.evaluate(()=>{const p=document.createElement("p");p.textContent="화면 미리보기 · 예시 데이터 / Bản xem thử · Dữ liệu mẫu";document.body.prepend(p);});await popup.screenshot({path:path.join(folder,"payroll-monthly-print.png"),fullPage:true});await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.locator("#employeeDetail").screenshot({path:path.join(folder,"payroll-monthly-mobile.png")});await page.setViewportSize({width:1440,height:1000});}await popup.close();
  // Current month displays progress against the full-month plan before closing.
  const currentMonth=await page.evaluate(()=>DGV.formatYmdInTimeZone(new Date(),"Asia/Ho_Chi_Minh").slice(0,7));
  await page.locator("#month").fill(currentMonth);await page.locator("#month").dispatchEvent("change");await idle();
  assert.equal(await page.locator("#monthlyTimeSummary").isVisible(),true);assert.match(await page.locator("#detailSummary").innerText(),/예상값|Dự kiến/);
  const beforeSalaryEdit=await page.evaluate(()=>structuredClone(__payrollTest.db.payroll_terms));
  await openPayrollView(page,"employees");
  await page.locator("#addTerms").click();await field("termsForm","effective_from").fill("2026-11-01");await field("termsForm","pay_type").selectOption("monthly");await field("termsForm","rate").fill("8000000");await submit("termsForm");
  assert.deepEqual(await page.evaluate(ids=>__payrollTest.db.payroll_terms.filter(term=>ids.includes(term.id)),beforeSalaryEdit.map(term=>term.id)),beforeSalaryEdit,"salary edit appends an effective-date version and preserves all prior conditions");
  await openPayrollView(page,"ledger");
  await page.locator("#month").fill("2026-11");await page.locator("#month").dispatchEvent("change");await idle();assert.equal((await summary()).baseAmount,8000000);
  assert.equal((await summary()).monthlyExtraHourlyRate,30000,"the November wage schedule uses the fixed extra rate regardless of the reviewed salary");
  assert.match(await page.locator('[data-testid="month-hourly-rate"]').innerText(),/30[.,]000/);
  assert.match(await page.locator("#detailSummary").innerText(),/고정 초과 시급/);
  await page.locator("#month").fill("2026-09");await page.locator("#month").dispatchEvent("change");await idle();assert.match(await page.locator('[data-testid="month-extra-amount"]').innerText(),/17[.,]500/);assert.equal(await page.evaluate(()=>__payrollTest.db.payroll_runs[0].total),7017550,"new salary version keeps the finalized September payroll intact");

  // A midmonth hire uses the contract effective on the hire date, including
  // Wednesday rest, instead of falling back to the older first-of-month term.
  await page.reload();await page.locator("#ledgerBody [data-employee]").first().waitFor();
  await page.evaluate(id=>{
    __payrollTest.db.payroll_employees.find(e=>e.id===id).hire_date="2026-09-15";
    __payrollTest.db.payroll_terms.push({id:"midmonth-net",employee_id:id,effective_from:"2026-09-15",pay_type:"monthly",rate:7000000,monthly_settlement:"monthly_net",weekly_rest_day:3,shift_start:"10:00:00",shift_end:"20:00:00",break_start:"12:00:00",break_end:"14:00:00"});
    for(const date of ["2026-09-15","2026-09-17"])for(const time of ["10:00:00","20:00:30"])__payrollTest.db.payroll_attendance_raw.push({id:`seconds-${date}-${time}`,employee_id:id,occurred_at:`${date}T${time}`,device_id:"1"});
    __payrollTest.db.payroll_revision[0].version++;
  },employee);
  await page.locator("#month").fill("2026-09");await page.locator("#month").dispatchEvent("change");await idle();await page.locator("#employeeFilter").selectOption(employee);
  await openPayrollView(page,"employees");
  await page.locator("#addTerms").click();assert.equal(await field("termsForm","pay_type").inputValue(),"monthly");assert.equal(await field("termsForm","weekly_rest_day").inputValue(),"3");assert.equal(await field("termsForm","monthly_extra_hourly_rate").count(),0);await page.locator("#termsForm [data-close]").click();
  await openPayrollView(page,"attendance");
  await page.locator("#monthSchedule").click();assert.equal(await page.locator('#scheduleForm input[name="rest"]:checked').count(),1);assert.equal(await page.locator('#scheduleForm input[name="rest"]:checked').inputValue(),"3");assert.equal(await page.locator('#scheduleForm input[name="rest"]:checked').getAttribute("type"),"radio");await page.locator("#scheduleForm [data-close]").click();
  row=await summary();assert.equal(row.monthlyActualMinutes,961,"two 30-second tails carry once to a full minute in the monthly total");
  assert.equal(row.monthlyPlannedMinutes,6240);assert.equal(row.baseAmount,3640000,"September 15 hire earns 13 active days / 25 full-month days of the agreed salary");assert.equal(row.compensationUnresolved,0);assert.equal(row.monthlyExtraHourlyRate,35000,"hire proration keeps the full-month hourly basis");
  assert.equal(row.monthlyProration.fullPlannedMinutes,12000);assert.equal(row.monthlyProration.activePlannedMinutes,6240);assert.equal(row.monthlyExpectedPayDate,"2026-10-05");
  await openPayrollView(page,"ledger");
  assert.match(await page.locator('[data-testid="month-proration"]').innerText(),/3[.,]640[.,]000/);assert.match(await page.locator('[data-testid="month-pay-date"]').innerText(),/2026-10-05/);
  await openPayrollView(page,"payments");
  await page.locator("#rangeFrom").fill("2026-09-15");await page.locator("#rangeTo").fill("2026-09-17");await page.locator("#rangeEmployee").selectOption(employee);await page.locator("#rangeSearch").click();await idle();
  assert.match(await page.locator("#rangeResult .range-summary").innerText(),/16h 1m/,"range header agrees with the monthly seconds carry");assert.match(await page.locator("#rangeResult").innerText(),/실제 초|giây thực tế/);
  let rangeXml;
  if(process.env.PAYROLL_CAPTURE_DOWNLOAD){await page.evaluate(()=>{window.DGV_XLSX={...DGV_XLSX,downloadWorkbook(options){window.__testWorkbookBytes=Array.from(DGV_XLSX.buildWorkbookBytes(options));}};});await page.locator('#rangeExport').click();await idle();rangeXml=Buffer.from(await page.evaluate(()=>window.__testWorkbookBytes)).toString();}
  else {const rangeDownloadEvent=page.waitForEvent("download");await page.locator("#rangeExport").click();const rangeDownload=await rangeDownloadEvent;rangeXml=(await readFile(await rangeDownload.path())).toString();}
  assert.match(rangeXml,/Chấm công/);assert.doesNotMatch(rangeXml,/Đối chiếu tháng|월 기준분|월 초과수당/,"partial attendance export does not present incomplete data as full-month settlement");
  await page.evaluate(id=>{
    for(let day=15;day<=30;day++){
      const date=`2026-09-${String(day).padStart(2,"0")}`;if([15,17].includes(day)||new Date(`${date}T00:00:00Z`).getUTCDay()===3)continue;
      for(const time of ["10:00:00","20:00:00"])__payrollTest.db.payroll_attendance_raw.push({id:`hire-${date}-${time}`,employee_id:id,occurred_at:`${date}T${time}`,device_id:"1"});
    }
    __payrollTest.db.payroll_revision[0].version++;
  },employee);await refresh();await openPayrollView(page,"ledger");row=await summary();
  assert.equal(row.monthlyActualMinutes,6241);assert.equal(row.monthlyExtraMinutes,1);assert.equal(row.monthlyExtraAmount,583);assert.equal(row.baseAmount,3640000);assert.equal(await page.locator("#finalize").isDisabled(),false,"a complete first hire month finalizes with automatic proration");
  await page.locator("#finalize").click();await page.locator('#confirmForm input[type="checkbox"]').check();await submit("confirmForm");
  await closePayrollPaymentDialog(page);
  const hireRun=await page.evaluate(()=>__payrollTest.db.payroll_runs[0]);assert.equal(hireRun.total,3640583);assert.equal(hireRun.snapshot.monthlyProration.baseAmount,3640000);assert.equal(hireRun.snapshot.monthlyExtraBasisAmount,7000000);assert.equal(hireRun.snapshot.monthlyExtraBasisMinutes,12000);assert.equal(hireRun.snapshot.monthlyExpectedPayDate,"2026-10-05");
  // The fifth is the due day, with overdue treatment starting on the sixth.
  async function setToday(iso){await page.evaluate(value=>{const RealDate=window.__payrollRealDate||Date;window.__payrollRealDate=RealDate;const fixed=new RealDate(value).getTime();window.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};},iso);await refresh();}
  await setToday("2026-10-05T05:00:00Z");assert.doesNotMatch(await page.locator("#payrollAlerts").innerText(),/지급기한 경과|Quá hạn/);
  await setToday("2026-10-06T05:00:00Z");assert.match(await page.locator("#payrollAlerts").innerText(),/지급기한 경과|Quá hạn/);
  await page.evaluate(()=>{window.Date=window.__payrollRealDate;});await refresh();
  if(process.env.PAYROLL_SCREENSHOTS){await page.evaluate(()=>{const p=document.createElement("p");p.textContent="화면 미리보기 · 예시 데이터 / Bản xem thử · Dữ liệu mẫu";p.className="notice";document.getElementById("employeeDetail").prepend(p);});await page.locator("#employeeDetail").screenshot({path:path.join(process.env.PAYROLL_SCREENSHOTS,"payroll-hire-proration.png")});}

  // A reviewed monthly base also drives the automatic hourly rate, premium,
  // reviewed snapshot and final wage breakdown consistently.
  await page.reload();await page.locator("#ledgerBody [data-employee]").first().waitFor();
  await page.evaluate(id=>{
    for(const [effective_from,rate] of [["2026-09-01",7000000],["2026-09-15",8000000]])__payrollTest.db.payroll_terms.push({id:`review-${effective_from}`,employee_id:id,effective_from,pay_type:"monthly",rate,monthly_settlement:"monthly_net",weekly_rest_day:3,shift_start:"10:00:00",shift_end:"20:00:00",break_start:"12:00:00",break_end:"14:00:00"});
    for(let day=1;day<=30;day++){
      const date=`2026-09-${String(day).padStart(2,"0")}`;if(new Date(`${date}T00:00:00Z`).getUTCDay()===3)continue;
      for(const time of ["10:00:00",day===1?"20:30:00":"20:00:00"])__payrollTest.db.payroll_attendance_raw.push({id:`review-${date}-${time}`,employee_id:id,occurred_at:`${date}T${time}`,device_id:"1"});
    }
    __payrollTest.db.payroll_revision[0].version++;
  },employee);
  await page.locator("#month").fill("2026-09");await page.locator("#month").dispatchEvent("change");await idle();await page.locator("#employeeFilter").selectOption(employee);
  await page.locator("#reviewedBase").fill("7500000");await page.locator("#reviewedBaseReason").fill("Synthetic review of midmonth salary change");
  assert.match(await page.locator('[data-testid="month-hourly-rate"]').innerText(),/37[.,]500/);assert.match(await page.locator('[data-testid="month-extra-amount"]').innerText(),/18[.,]750/);
  await page.locator("#saveReview").click();await idle();assert.equal(await page.locator("#reviewedBase").inputValue(),"7500000");assert.match(await page.locator("#draftTotal").innerText(),/7[.,]518[.,]750/);
  await page.locator("#finalize").click();await page.locator('#confirmForm input[type="checkbox"]').check();await submit("confirmForm");
  await closePayrollPaymentDialog(page);
  const reviewedRun=await page.evaluate(()=>__payrollTest.db.payroll_runs[0]);
  assert.equal(reviewedRun.base_amount,7500000);assert.equal(reviewedRun.allowances,18750);assert.equal(reviewedRun.total,7518750);assert.equal(reviewedRun.snapshot.monthlyExtraHourlyRate,37500);assert.equal(reviewedRun.snapshot.monthlyExtraAmount,18750);assert.equal(reviewedRun.snapshot.reviewedAmounts.monthlyExtraAmount,18750);assert.equal(reviewedRun.snapshot.wageBreakdown.reduce((sum,item)=>sum+item.amount,0),7518750);

  // Missing dates count automatically. Calendar leave and attendance corrections
  // can still confirm that a date does not count as an unworked day.
  await page.reload();
  await page.locator("#ledgerBody [data-employee]").first().waitFor();
  const offDates=["03","07","11","16","20","25"].map(day=>`2026-11-${day}`);
  await page.evaluate(({ employeeId, missing })=>{
    const data=__payrollTest.db;
    Object.assign(data.payroll_employees.find(row=>row.id===employeeId), {employment_type:"full_time"});
    data.payroll_terms.push({id:"november-flexible",employee_id:employeeId,effective_from:"2026-11-01",pay_type:"monthly",rate:7000000,monthly_settlement:"monthly_net",weekly_rest_day:3,shift_start:"10:00:00",shift_end:"20:00:00",break_start:"12:00:00",break_end:"14:00:00"});
    let workDays=0;
    for(let day=1;day<=30;day++){
      const date=`2026-11-${String(day).padStart(2,"0")}`;
      if(missing.includes(date))continue;
      const out=workDays===0?"22:20:00":workDays<8?"22:00:00":"20:00:00";
      for(const time of ["10:00:00",out]) data.payroll_attendance_raw.push({id:`flex-${date}-${time}`,employee_id:employeeId,occurred_at:`${date}T${time}`,device_id:"1"});
      workDays++;
    }
    data.payroll_revision[0].version++;
  },{employeeId:employee,missing:offDates});
  await setToday("2026-12-02T05:00:00Z");
  await page.locator("#month").fill("2026-11");
  await page.locator("#month").dispatchEvent("change");
  await idle();
  await page.locator("#employeeFilter").selectOption(employee);
  row=await summary();
  assert.equal(row.monthlyPlannedMinutes,12480);
  assert.equal(row.monthlyExtraPaidMinutes,30);
  assert.equal(row.unpaidRestDeduction.amount,538462);
  assert.deepEqual(row.unpaidRestDeduction.countedDates,offDates);
  assert.equal(await page.evaluate(()=>__payrollTest.db.payroll_days.length),0,"automatic absence counting never writes calendar entries");
  await openPayrollView(page,"attendance");
  const offCell=date=>page.locator(`#calendar [data-day="${date}"]`);
  assert.match(await offCell(offDates[0]).innerText(),/휴무 \/ Nghỉ/);
  assert.match(await offCell(offDates[4]).innerText(),/무급 휴무/);
  const offRow=page.locator(`#dailyBody tr[data-work-date="${offDates[4]}"]`);
  assert.deepEqual((await offRow.locator("td").allTextContents()).slice(1,4),["—","—","—"]);
  assert.doesNotMatch(await offRow.innerText(),/출퇴근 기록 없음/);
  const teamOff=page.locator(`#teamCalendar [data-team-date="${offDates[4]}"]`);
  assert.match(await teamOff.innerText(),/휴무 1명/);
  await teamOff.click();
  const teamRow=page.locator(`#teamDayRows tr[data-team-row="${employee}"]`);
  assert.deepEqual((await teamRow.locator("td").allTextContents()).slice(1,3),["—","—"]);
  assert.match(await teamRow.innerText(),/무급 휴무/);
  const openOffDate=date=>page.locator(`#calendar [data-day="${date}"]`).click();
  await openOffDate(offDates[0]);
  await closeDay("paid_leave");
  assert.deepEqual((await summary()).unpaidRestDeduction.countedDates,offDates.slice(1));
  assert.match(await offCell(offDates[0]).innerText(),/유급/);
  assert.equal((await summary()).unpaidRestDeduction.amount,269231,"approved paid leave does not consume the four paid off days");
  await openOffDate(offDates[0]);
  await closeDay("work");
  await openOffDate(offDates[1]);
  await closeDay("work",true,offDates[1]);
  assert.deepEqual((await summary()).unpaidRestDeduction.countedDates,offDates.filter(date=>date!==offDates[1]));
  assert.equal((await summary()).unpaidRestDeduction.amount,269231,"a completed attendance correction removes that date");
  await openOffDate(offDates[1]);
  await closeDay("rest");
  await openOffDate(offDates[4]);
  await closeDay("unpaid_leave");
  assert.equal(await page.evaluate(id=>__payrollTest.db.payroll_days.filter(row=>row.employee_id===id).length,employee),3);
  await openPayrollView(page,"ledger");
  row=await summary();
  assert.equal(row.monthlyPlannedMinutes,12480,"six approved off days leave the November standard at 208 hours");
  assert.equal(row.monthlyActualMinutes,12500);
  assert.equal(row.baseAmount,7000000);
  assert.equal(row.monthlyExtraAmount,15000,"the automatic deduction leaves the overtime result intact");
  assert.deepEqual(row.unpaidRestDeduction.countedDates,offDates);
  assert.deepEqual(row.unpaidRestDeduction.dates,offDates.slice(4));
  assert.equal(row.unpaidRestDeduction.amount,538462);
  assert.match(await page.getByTestId("month-plan").innerText(),/208h 0m/);
  assert.equal(await page.getByTestId("month-rest-count").innerText(),"6");
  assert.equal(await page.getByTestId("month-rest-paid-count").innerText(),"4");
  assert.equal(await page.getByTestId("month-rest-unpaid-count").innerText(),"2");
  assert.match(await page.getByTestId("month-rest-deduction").innerText(),/538[.,]462/);
  await page.locator("#unpaidRestSummary summary").click();
  assert.deepEqual(await page.locator("#unpaidRestSummary li time").allTextContents(),offDates.slice(4));
  assert.match(await page.locator("#ledgerBody tr").first().locator("td").nth(2).innerText(),/6[.,]480[.,]000/);
  assert.match(await page.locator("#draftTotal").innerText(),/6[.,]480[.,]000/);
  assert.match(await page.getByTestId("pay-rounding-before").innerText(),/6[.,]476[.,]538/);
  assert.match(await page.getByTestId("pay-rounding-amount").innerText(),/\+\s*3[.,]462/);
  assert.match(await page.getByTestId("pay-rounding-total").innerText(),/6[.,]480[.,]000/);
  assert.equal(await page.locator("#deductions").inputValue(),"0");
  await page.locator("#deductions").fill("2500");
  await page.locator("#adjustmentNote").fill("Synthetic manual deduction");
  await page.locator("#allowances").fill("3500");
  assert.match(await page.locator("#draftTotal").innerText(),/6[.,]480[.,]000/,"manual allowance and deduction are applied before rounding");
  await page.locator("#allowances").fill("0");
  await page.locator("#saveReview").click();
  await idle();
  assert.equal(await page.locator("#deductions").inputValue(),"2500","restoring a review restores only the manual input");
  assert.match(await page.locator("#draftTotal").innerText(),/6[.,]470[.,]000/);
  assert.match(await page.getByTestId("pay-rounding-amount").innerText(),/[-−]\s*4[.,]038/);
  await page.locator("#finalize").click();
  await page.locator('#confirmForm input[type="checkbox"]').check();
  await submit("confirmForm");
  await closePayrollPaymentDialog(page);
  const leaveRun=await page.evaluate(()=>structuredClone(__payrollTest.db.payroll_runs.find(run=>run.month==="2026-11-01")));
  assert.equal(leaveRun.base_amount,7000000);
  assert.equal(leaveRun.allowances,15000);
  assert.equal(leaveRun.deductions,545000,"a negative rounding difference is stored on the deductions side");
  assert.equal(leaveRun.total,6470000);
  assert.deepEqual(leaveRun.snapshot.unpaidRestDeduction.dates,offDates.slice(4));
  assert.equal(leaveRun.snapshot.reviewedAmounts.manualDeductions,2500);
  assert.deepEqual(leaveRun.snapshot.payRounding,{unroundedTotal:6474038,amount:-4038,total:6470000});
  await page.evaluate(value=>{
    __payrollTest.db.payroll_days.find(day=>day.work_date===value).day_type="holiday";
    __payrollTest.db.payroll_revision[0].version++;
  },offDates[4]);
  await refresh();
  assert.equal((await summary()).unpaidRestDeduction.amount,269231,"a changed calendar affects the live calculation");
  assert.match(await page.getByTestId("month-rest-deduction").innerText(),/538[.,]462/,"the finalized detail still uses the snapshot");
  assert.match(await page.getByTestId("pay-rounding-before").innerText(),/6[.,]474[.,]038/);
  assert.match(await page.locator("#ledgerBody tr").first().locator("td").nth(2).innerText(),/6[.,]470[.,]000/);
  assert.deepEqual(await page.evaluate(()=>__payrollTest.db.payroll_runs.find(run=>run.month==="2026-11-01")),leaveRun);

  // Part-time paid duration still converts 80 actual minutes to 90 payable
  // minutes. The resulting exact halfway amount rounds up before the advance.
  const partTimer=await page.evaluate(()=>{
    const data=__payrollTest.db;
    const employee=data.payroll_employees[1];
    Object.assign(employee,{employment_type:"part_time",employment_status:"active"});
    data.payroll_attendance_raw.push(
      {id:"parttime-in",employee_id:employee.id,occurred_at:"2026-11-29T10:00:00",punch_type:"in"},
      {id:"parttime-out",employee_id:employee.id,occurred_at:"2026-11-29T11:20:00",punch_type:"out"},
    );
    data.payroll_payments.push({id:"parttime-advance",employee_id:employee.id,run_id:null,payroll_month:"2026-11-01",amount:7000,paid_on:"2026-11-29",method:"cash"});
    data.payroll_revision[0].version++;
    return employee.id;
  });
  await refresh();
  await page.locator("#employeeFilter").selectOption(partTimer);
  await openPayrollView(page,"ledger");
  const partTime=await page.evaluate(id=>DGV_PAYROLL_APP.state.summaries.find(row=>row.employee_id===id),partTimer);
  assert.equal(partTime.hourlyActualMinutes,80);
  assert.equal(partTime.hourlyPaidMinutes,90);
  assert.equal(partTime.baseAmount,45000);
  const partLedger=page.locator("#ledgerBody tr").first();
  assert.match(await partLedger.locator("td").nth(2).innerText(),/50[.,]000/);
  assert.match(await partLedger.locator("td").nth(4).innerText(),/43[.,]000/,"the advance comes off the rounded wage");
  assert.match(await page.locator("#draftTotal").innerText(),/50[.,]000/);
  await page.locator("#finalize").click();
  assert.match(await page.locator("#confirmText").innerText(),/50[.,]000/);
  await page.locator('#confirmForm input[type="checkbox"]').check();
  await submit("confirmForm");
  await closePayrollPaymentDialog(page);
  const hourlyRun=await page.evaluate(id=>__payrollTest.db.payroll_runs.find(run=>run.employee_id===id),partTimer);
  assert.equal(hourlyRun.base_amount,45000);
  assert.equal(hourlyRun.allowances,5000,"a positive rounding difference is stored on the allowances side");
  assert.equal(hourlyRun.deductions,0);
  assert.equal(hourlyRun.total,50000);
  assert.deepEqual(hourlyRun.snapshot.payRounding,{unroundedTotal:45000,amount:5000,total:50000});
  assert.match(await partLedger.locator("td").nth(4).innerText(),/43[.,]000/,"finalization preserves the prior advance without rounding the balance");
  assert.deepEqual(errors,[]);
  console.log("Payroll monthly browser passed: legacy month, attendance and exports, November leave and manual review, final wage rounding and advances, and finalized snapshots.");
}finally{await browser.close();}
