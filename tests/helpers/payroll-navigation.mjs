import assert from "node:assert/strict";

// Exercise the same visible menu controls as an administrator. Never reveal
// hidden panels from the test, since that would bypass navigation regressions.
export async function openPayrollView(page, view) {
  assert.ok(["ledger", "employees", "attendance", "payments", "services"].includes(view));
  const tab = page.locator(`[data-payroll-tab="${view}"]`);
  await tab.click();
  await page.locator(`#view-${view}`).waitFor({ state: "visible" });
  assert.equal(await tab.getAttribute("role"), "tab");
  assert.equal(await tab.getAttribute("aria-selected"), "true");
  for (const other of ["ledger", "employees", "attendance", "payments", "services"]) {
    assert.equal(await page.locator(`#view-${other}`).isVisible(), other === view,
      `only the selected ${view} payroll menu is visible`);
    assert.equal(await page.locator(`[data-payroll-tab="${other}"]`).getAttribute("aria-selected"), String(other === view));
    assert.equal(await page.locator(`#view-${other}`).getAttribute("role"), "tabpanel");
  }
  assert.equal(new URL(page.url()).hash, `#${view}`);
}

// Some ledger, split-payout and report scenarios need a salary frozen by
// the historical flow before any payment. Compute its real page snapshot
// and seed the test backend through the historical RPCs. The current workflow
// is exercised independently by the signed-settlement browser suite.
export async function seedHistoricalPayrollRun(page) {
  await page.evaluate(async () => {
    if (!window.__payrollTest) throw new Error("Historical payroll fixtures require the mocked backend");
    const app = DGV_PAYROLL_APP, advanced = DGV_PAYROLL_ADVANCED;
    const values = {...app.draft(),revision:app.state.revision,month:document.getElementById("month").value};
    const snapshot = advanced.reviewSnapshot(values), rounding = values.payRounding?.amount ?? 0;
    await advanced.recordReview(values,snapshot);
    await app.result(app.db.rpc("payroll_finalize",{
      p_employee_id:values.row.employee_id,p_month:values.month+"-01",p_base_amount:values.baseAmount,
      p_allowances:values.allowances+values.statutoryAmount+values.monthlyExtraAmount+Math.max(0,rounding),
      p_deductions:values.deductions+Math.max(0,-rounding),p_snapshot:snapshot,p_expected_revision:values.revision
    }));
  });
  await page.locator("#refresh").click();
  await page.waitForFunction(() => DGV_PAYROLL_APP.state.loaded && !DGV_PAYROLL_APP.state.busy);
}

export async function drawPayrollReceiptSignature(page, recipient) {
  await page.locator('#evidenceForm [name="signed_name"]').fill(recipient);
  const canvas = page.locator("#signatureCanvas");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 50);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 20, { steps: 8 });
  await page.mouse.move(box.x + 150, box.y + 65, { steps: 8 });
  await page.mouse.up();
  await page.locator('#evidenceForm [name="acknowledged"]').check();
}
