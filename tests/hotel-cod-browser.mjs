import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { chromium } = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import("playwright");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = "https://hotel-cod.test";
const browser = await chromium.launch({ headless: true, channel: process.env.HOTEL_BROWSER_CHANNEL || "chrome" });

function seedHotel() {
  const hotel = { id: "hotel-1", name: "Synthetic Hotel", version: 1, weekend_days: [0, 6] };
  const grade = { id: "grade-1", hotel_id: hotel.id, name: "Double room", version: 1 };
  const roomType = { id: "room-1", hotel_id: hotel.id, grade_id: grade.id, room_kind: "DOUBLE",
    name: "Double", grade_name: grade.name, is_active: true, version: 1, weekday_purchase: 1000000, weekday_sale: 1500000,
    weekend_purchase: 1000000, weekend_sale: 1500000 };
  const booking = (id, guest_names, fields) => ({
    id, version: 1, hotel_id: hotel.id, hotel_name: hotel.name, hotel_version: hotel.version,
    check_in: "2027-01-02", check_out: "2027-01-03", room_count: 1, guest_count: 2, guest_names,
    pricing_mode: "standard", includes_meals: false, room_purchase_amount: 1000000, room_sale_amount: 1500000,
    purchase_amount: 1000000, sale_amount: 1500000, weekday_nights: 0, weekend_nights: 1,
    deposit_amount: null, balance_amount: null, ...fields
  });
  const db = {
    hotel_properties: [hotel], hotel_room_grades: [grade], hotel_room_types: [roomType],
    hotel_reservations: [booking("zero", "Zero COD", { cut_off_days: 0 }),
      booking("blank", "No COD", { booking_reference: "LEGACY-BOOKING-774" })],
  };
  const fixture = window.hotelFixture = { db, writes: [], reloads: 0 };
  const query = table => ({
    table, payload: null, conditions: {},
    select() { return this; },
    eq(key,value) { this.conditions[key] = value; return this; },
    insert(payload) { this.payload = payload; return this; },
    update(payload) { this.payload = payload; return this; },
    async single() {
      const rows = db[this.table], previous = rows.find(row=>row.id===this.conditions.id);
      if (this.conditions.version != null && previous?.version !== this.conditions.version) {
        return { data: null, error: { code: "PGRST116", message: "Version conflict" } };
      }
      const row = { ...previous, ...this.payload, id: previous?.id || this.payload.id,
        hotel_name: hotel.name, version: (previous?.version || 0) + 1 };
      const quote = HotelPricing.price(row, hotel, previous, db.hotel_room_types);
      Object.assign(row, { room_items: quote.items, room_count: quote.roomCount, weekday_nights: quote.weekday,
        weekend_nights: quote.weekend, purchase_amount: quote.purchase, sale_amount: quote.sale });
      if (previous) rows.splice(rows.indexOf(previous), 1, row); else rows.push(row);
      fixture.writes.push({ table: this.table, payload: structuredClone(this.payload), id: row.id });
      return { data: structuredClone(row), error: null };
    }
  });
  window.DGV = {
    supabase: { from: query },
    formatYmdInTimeZone: (date,timeZone) => date.toLocaleDateString("sv-SE", { timeZone }),
    collectSupabasePages: async get => {
      const { table } = get();
      if (table === "hotel_reservations") fixture.reloads++;
      return structuredClone(db[table]);
    }
  };
  window.QRStaff = { requireLogin: async () => {}, toast: () => {} };
}

try {
  const context = await browser.newContext({ timezoneId: "America/Los_Angeles", viewport: { width: 1280, height: 920 } });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  const html = (await readFile(path.join(root, "hotel_reserv_list.html"), "utf8")).replace(/<script\b[\s\S]*?<\/script>/g, "");
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ status: 404, body: "" });
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    if (url.pathname === "/assets/qr-staff.css") {
      const css = await readFile(path.join(root, "assets/qr-staff.css"), "utf8").catch(error=>{ if (error.code !== "ENOENT") throw error; return ""; });
      return route.fulfill({ contentType: "text/css; charset=utf-8", body: css });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.clock.install({ time: new Date("2026-12-30T16:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-30T16:59:59Z"));
  await page.goto(origin + "/");
  for (const file of ["hotel-pricing.js", "hotel-report.js"]) {
    await page.addScriptTag({ content: await readFile(path.join(root, "assets", file), "utf8") });
  }
  await page.evaluate(seedHotel);
  await page.addScriptTag({ content: await readFile(path.join(root, "assets/hotel-reserv-list.js"), "utf8") });
  await page.locator('#hotelRows [data-reservation-id="zero"]').waitFor();

  const field = name => page.locator(`#hotelForm [name="${name}"]`);
  const row = id => page.locator(`#hotelRows [data-reservation-id="${id}"]`);
  const active = id => row(id).evaluate(element=>element.classList.contains("cod-due"));
  async function search(value) {
    await page.locator("#hotelQuery").fill(value);
    await page.locator('#hotelPeriodForm button[type="submit"]').click();
    return page.locator("#hotelRows [data-reservation-id]").evaluateAll(rows=>rows.map(element=>element.dataset.reservationId));
  }
  async function save(count) {
    await page.locator("#saveButton").click();
    await page.waitForFunction(expected=>hotelFixture.writes.length===expected || !document.getElementById("formError").hidden, count);
    const error = page.locator("#formError");
    assert.equal(await error.isVisible(),false,await error.textContent());
    await page.locator("#hotelDialog").waitFor({ state: "hidden" });
    await page.locator("#pageStatus").waitFor({ state: "hidden" });
    return page.evaluate(()=>hotelFixture.writes.at(-1));
  }
  async function advanceTo(instant) {
    const now = await page.evaluate(()=>Date.now());
    await page.clock.fastForward(Date.parse(instant)-now);
  }

  await row("blank").click();
  assert.match(await page.locator("#hotelDetailContent").innerText(),/Confirm No\.?[^\n]*\n?[^\n]*LEGACY-BOOKING-774/i);
  assert.match(await page.locator("#hotelDetailContent").innerText(),/내부 예약 ID/);
  assert.equal(await page.locator("#hotelDetailAgencyCode").innerText(),"—","an old supplier reference does not become an agency code");
  await page.locator("#editHotelDetailButton").click();
  assert.equal(await field("booking_reference").inputValue(),"LEGACY-BOOKING-774","old supplier references prefill Confirm No");
  assert.equal(await field("agency_booking_code").inputValue(),"");
  assert.equal(await field("cut_off_days").inputValue(),"");
  await page.locator('#hotelDialog [data-close="hotelDialog"]').click();

  await page.locator("#addButton").click();
  await page.locator("#hotelSelect").selectOption("hotel-1");
  await field("check_in").fill("2027-01-04");
  await field("check_out").fill("2027-01-05");
  await page.locator("#roomItemRows select").nth(0).selectOption("grade-1");
  await page.locator("#roomItemRows select").nth(1).selectOption("room-1");
  await field("guest_names").fill("Synthetic booking");
  await field("booking_reference").fill("  000-CONF-297  ");
  await field("agency_booking_code").fill("  000-Đà Lạt-예약  ");
  await field("cut_off_days").fill("-1");
  assert.equal(await field("cut_off_days").evaluate(input=>input.checkValidity()),false);
  await field("cut_off_days").fill("1.5");
  assert.equal(await field("cut_off_days").evaluate(input=>input.checkValidity()),false);
  await field("cut_off_days").fill("2");
  const created = await save(1);
  assert.equal(created.table,"hotel_reservations");
  assert.equal(created.payload.cut_off_days,2,"creation saves an integer COD");
  assert.equal(created.payload.booking_reference,"000-CONF-297","Confirm No uses the existing supplier reference and preserves leading zeros");
  assert.equal(created.payload.agency_booking_code,"000-Đà Lạt-예약","agency code retains Unicode and leading zeros as independent text");
  assert.notEqual(created.id,created.payload.booking_reference);
  await row(created.id).waitFor();
  assert.ok((await row(created.id).innerText()).includes("000-CONF-297"));
  assert.equal(await row(created.id).locator(".reservation-agency-code").innerText(),"000-Đà Lạt-예약");
  assert.deepEqual(await search("đà lạt"),[created.id],"Unicode agency codes are searchable independently of supplier confirmation");
  assert.deepEqual(await search("000-CONF-297"),[created.id],"the existing hotel confirmation search also works");
  await search("");
  assert.match(await row(created.id).locator(".reservation-cod").innerText(),/2일 전/);
  assert.equal(await row(created.id).locator(".reservation-cod time").getAttribute("datetime"),"2027-01-02");

  assert.equal(await active(created.id),false,"VN Dec 30 is just before the first highlighted date");
  assert.equal(await active("zero"),false);
  const reloadsBeforeMidnight=await page.evaluate(()=>hotelFixture.reloads);
  await advanceTo("2026-12-30T17:00:00Z"); // Vietnam Dec 31; browser in Los Angeles is still Dec 30.
  assert.equal(await page.evaluate(()=>new Date().getDate()),30);
  assert.equal(await active(created.id),true,"Vietnam midnight begins the inclusive window in the previous month");
  assert.match(await row(created.id).locator(".hotel-cod-alert").innerText(),/마감 D-2/);
  assert.equal(await page.evaluate(()=>hotelFixture.reloads),reloadsBeforeMidnight,"the midnight rollover does not require reloading reservations");
  assert.equal(await active("zero"),true,"zero COD still begins two days before check-in");
  assert.equal(await active("blank"),false,"a historic missing value is not treated as zero");
  await advanceTo("2026-12-31T17:30:00Z"); // Vietnam Jan 1
  assert.equal(await active(created.id),true,"highlight continues across New Year's Day");
  assert.match(await row(created.id).locator(".hotel-cod-alert").innerText(),/마감 D-1/);
  assert.equal(await active("zero"),true);
  await advanceTo("2027-01-02T16:59:59Z"); // Vietnam Jan 2, one second before midnight
  assert.equal(await active(created.id),true,"the cut-off date itself is included");
  assert.match(await row(created.id).locator(".hotel-cod-alert").innerText(),/오늘 마감/);
  assert.equal(await active("zero"),true,"with zero COD the check-in date itself is included");
  assert.equal(await active("blank"),false);
  await advanceTo("2027-01-02T17:00:00Z"); // Vietnam Jan 3
  assert.equal(await active(created.id),false,"the day following the cut-off is excluded");
  assert.equal(await active("zero"),false,"zero COD stops after check-in");

  await row(created.id).click();
  const detail=page.locator("#hotelDetailContent");
  for (const value of ["000-CONF-297","Confirm No","COD",created.id]) assert.ok((await detail.innerText()).includes(value));
  assert.equal(await page.locator("#hotelDetailAgencyCode").innerText(),"000-Đà Lạt-예약");
  await page.locator("#editHotelDetailButton").click();
  assert.equal(await field("cut_off_days").inputValue(),"2");
  assert.equal(await field("booking_reference").inputValue(),"000-CONF-297");
  assert.equal(await field("agency_booking_code").inputValue(),"000-Đà Lạt-예약");
  await field("agency_booking_code").fill("  000-Sửa-손님  ");
  const codeEdited=await save(2);
  assert.equal(codeEdited.id,created.id);
  assert.equal(codeEdited.payload.agency_booking_code,"000-Sửa-손님");
  assert.equal(codeEdited.payload.booking_reference,"000-CONF-297","an agency-code edit preserves hotel confirmation");
  assert.equal(codeEdited.payload.cut_off_days,2,"an agency-code edit preserves the COD");
  assert.equal(await active(created.id),false,"changing the agency code does not move the COD window");
  assert.deepEqual(await search("đà lạt"),[],"the previous agency code no longer matches");
  assert.equal(await page.locator("#hotelRows td").evaluate(cell=>cell.colSpan),await page.locator("#hotelRows").evaluate(body=>body.closest("table").querySelectorAll("thead th").length),"the empty state spans every visible column");
  assert.deepEqual(await search("sửa-손님"),[created.id]);
  await search("");
  await row(created.id).click();
  await page.locator("#editHotelDetailButton").click();
  await field("cut_off_days").fill("1");
  await field("booking_reference").fill("CONF-NEW");
  const edited = await save(3);
  assert.equal(edited.id,created.id);
  assert.equal(edited.payload.cut_off_days,1);
  assert.equal(edited.payload.booking_reference,"CONF-NEW");
  assert.equal(edited.payload.agency_booking_code,"000-Sửa-손님");
  assert.equal(await active(created.id),true,"editing COD changes the date window, including its new last day");

  await row(created.id).click();
  await page.locator("#editHotelDetailButton").click();
  await field("cut_off_days").fill("0");
  const zero = await save(4);
  assert.equal(zero.payload.cut_off_days,0,"saving zero does not become a blank value");
  assert.equal(zero.payload.agency_booking_code,"000-Sửa-손님");
  assert.equal(await active(created.id),true);
  await row(created.id).click();
  await page.locator("#editHotelDetailButton").click();
  await field("agency_booking_code").fill("   ");
  const codeCleared=await save(5);
  assert.equal(codeCleared.payload.agency_booking_code,null,"clearing the optional code stores null");
  assert.equal(codeCleared.payload.cut_off_days,0,"clearing the agency code preserves zero COD");
  assert.equal(codeCleared.payload.booking_reference,"CONF-NEW");
  assert.equal(await row(created.id).locator(".reservation-agency-code").innerText(),"—");
  assert.equal(await active(created.id),true);
  assert.deepEqual(await search("sửa-손님"),[],"cleared codes can no longer match a search");
  assert.deepEqual(await search("CONF-NEW"),[created.id],"hotel confirmation remains searchable after clearing the code");
  await search("");
  await row(created.id).click();
  await page.locator("#editHotelDetailButton").click();
  assert.equal(await field("cut_off_days").inputValue(),"0","zero survives another edit round-trip");
  await field("cut_off_days").fill("");
  const cleared = await save(6);
  assert.equal(cleared.payload.cut_off_days,null,"clearing COD persists null rather than zero");
  assert.equal(cleared.payload.booking_reference,"CONF-NEW","COD-only edits preserve the confirmation number");
  assert.equal(await active(created.id),false,"clearing COD removes an otherwise active highlight");

  await page.locator("#hotelQuery").fill("CONF-NEW");
  await page.locator('#hotelPeriodForm button[type="submit"]').click();
  assert.equal(await page.locator("#hotelRows [data-reservation-id]").count(),1);
  assert.equal(await row(created.id).count(),1,"existing booking-reference search still works");
  assert.deepEqual(errors,[]);
  console.log("Hotel booking-code and COD browser passed: independent identifiers, Unicode and leading zeros, edit/clear/search, inclusive COD limits, zero, and cross-year Vietnam time.");
} finally {
  await browser.close();
}
