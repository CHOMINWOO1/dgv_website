(function () {
  "use strict";
  const app=window.DGV_PAYROLL_APP,{state,$,esc,money,hours}=app;
  const views={
    ledger:{title:"급여대장",eyebrow:"PAYROLL",description:"월별 급여, 실제 지급액과 정산 상태를 확인하세요. / Xem lương tháng, số tiền đã trả và trạng thái quyết toán."},
    employees:{title:"직원관리",eyebrow:"EMPLOYEES",description:"직원 등록부터 월급·근무조건 변경까지 한 곳에서 관리하세요. / Quản lý nhân viên và điều kiện lương."},
    attendance:{title:"출퇴근 기록",eyebrow:"ATTENDANCE",description:"모든 직원의 근무일과 시간을 확인하세요. 출퇴근은 자동으로 합산됩니다. / Chấm công được cộng tự động."},
    payments:{title:"지급·서명·출력",eyebrow:"PAYMENTS",description:"실제 지급을 기록하고 수령 서명과 지급 내역을 확인하세요. / Ghi khoản đã trả, xem chữ ký nhận và lịch sử thanh toán."},
    services:{title:"외주·수리비",eyebrow:"SERVICE PAYMENTS",description:"전기·배관 등 외주 작업의 실제 지급액과 수령 서명을 기록합니다. / Ghi chi phí sửa chữa, dịch vụ và chữ ký nhận tiền."}
  };
  const aliases={ledgerTitle:"ledger",employeeDetail:"ledger",importTitle:"attendance",rangePanel:"payments",taxCenter:"payments",comparisonPanel:"ledger",rulesPanel:"employees",archivePanel:"employees"};
  let popupView="",currentView="ledger",teamDate="",teamMonth="",teamDays=new Map();
  // All calendars use the same month as payroll queries and saved work dates.
  const monthNavigations=["teamCalendarMonthNavigation","employeeCalendarMonthNavigation"].map($);
  for(const navigation of monthNavigations){
    navigation.innerHTML='<button type="button" class="quiet" data-month-step="-1" aria-label="이전 달 / Tháng trước">← 이전 달<br /><small>Tháng trước</small></button><label>근무 월 / Tháng làm việc<input type="month" data-calendar-month required min="0001-01" max="9999-12" /></label><button type="button" class="quiet" data-month-step="1" aria-label="다음 달 / Tháng sau">다음 달 →<br /><small>Tháng sau</small></button>';
    navigation.addEventListener("change",event=>{
      if(event.target.matches("[data-calendar-month]"))changeCalendarMonth(event.target.value);
    });
    navigation.addEventListener("click",event=>{
      const button=event.target.closest("[data-month-step]");
      if(!button||state.busy)return;
      const date=new Date($("month").value+"-01T00:00:00Z");
      if(!Number.isFinite(date.getTime()))return;
      date.setUTCMonth(date.getUTCMonth()+Number(button.dataset.monthStep));
      changeCalendarMonth(date.toISOString().slice(0,7));
    });
  }
  function syncCalendarMonths(){
    for(const navigation of monthNavigations){
      navigation.querySelector("[data-calendar-month]").value=$("month").value;
      navigation.querySelector('[data-month-step="-1"]').disabled=$("month").value==="0001-01";
      navigation.querySelector('[data-month-step="1"]').disabled=$("month").value==="9999-12";
    }
  }
  function changeCalendarMonth(month){
    if(state.busy||! /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)||month===$("month").value){syncCalendarMonths();return;}
    $("month").value=month;
    // Reuse the authenticated load path so attendance, salary and payments agree.
    $("month").dispatchEvent(new Event("change",{bubbles:true}));
  }
  $("month").addEventListener("change",syncCalendarMonths);
  syncCalendarMonths();
  $("comparisonMount").append($("comparisonPanel"));
  $("settingsMount").append($("rulesPanel"),$("archivePanel"));
  $("paymentReportsMount").append($("rangePanel"),$("taxCenter"));
  const deleteDialog=document.createElement("dialog");deleteDialog.id="deleteEmployeeDialog";
  deleteDialog.innerHTML=`<form id="deleteEmployeeForm"><h2 id="deleteEmployeeTitle"></h2><p id="deleteEmployeeContext" class="notice"></p><p id="deleteEmployeeHelp"></p><label>사유 / Lý do<input name="reason" required maxlength="500" /></label><label class="check"><input name="confirmed" type="checkbox" required /> 대상 직원을 확인했습니다. / Đã kiểm tra đúng nhân viên.</label><div class="actions"><button type="button" data-close>돌아가기 / Quay lại</button><button type="submit" id="deleteEmployeeSubmit"></button></div></form>`;
  document.body.append(deleteDialog);
  let archiveGeneration=0;
  const isArchived=id=>Boolean(state.employees.find(employee=>employee.id===id)?.archived_at);
  function employeeArchiveDialog(archived){
    archiveGeneration++;
    const employee=state.employees.find(item=>item.id===state.selected);if(!state.loaded||!employee)return;
    const form=$("deleteEmployeeForm");form.reset();form.dataset.employeeId=employee.id;form.dataset.revision=String(state.revision);form.dataset.archived=String(archived);
    $("deleteEmployeeTitle").textContent=archived?"직원 삭제 / Xóa khỏi danh sách":"직원 복원 / Khôi phục nhân viên";
    $("deleteEmployeeContext").textContent=`${employee.name} · ID ${employee.device_user_id}`;
    $("deleteEmployeeHelp").textContent=archived?"기본 직원 목록에서 제외하고 얼굴 출퇴근을 중지합니다. 근무·급여·지급·서명 이력은 보존되며, 삭제된 직원 목록에서 복원할 수 있습니다. / Ẩn khỏi danh sách chính và ngừng chấm công. Giữ lịch sử công, lương, thanh toán và chữ ký; có thể khôi phục.":"직원 목록과 삭제 전 활성 상태를 복원합니다. 기존 근무·지급·서명 이력은 유지됩니다. / Khôi phục danh sách và trạng thái hoạt động trước khi xóa, giữ nguyên lịch sử.";
    $("deleteEmployeeSubmit").textContent=archived?"목록에서 삭제 / Xóa khỏi danh sách":"직원 복원 / Khôi phục";
    $("deleteEmployeeSubmit").classList.toggle("danger",archived);app.openDialog("deleteEmployeeDialog");
  }
  $("deleteEmployeeForm").addEventListener("submit",event=>{event.preventDefault();app.task(async()=>{
    const generation=archiveGeneration,form=$("deleteEmployeeForm"),employeeId=form.dataset.employeeId,archived=form.dataset.archived==="true",reason=app.field(form,"reason").value.trim();
    if(!state.loaded||employeeId!==state.selected||!state.employees.some(employee=>employee.id===employeeId))throw new Error("직원을 다시 선택해 주세요. / Chọn lại nhân viên.");
    if(!reason||!app.field(form,"confirmed").checked)throw new Error("대상 직원과 사유를 확인해 주세요. / Kiểm tra nhân viên và lý do.");
    await app.result(app.db.rpc("payroll_set_employee_archived",{p_employee_id:employeeId,p_archived:archived,p_reason:reason,p_expected_revision:Number(form.dataset.revision)}));
    if(!state.loaded||generation!==archiveGeneration||!deleteDialog.open||employeeId!==form.dataset.employeeId)return;
    deleteDialog.close();state.selected="";$("employeeFilter").value="";$("staffStatus").value="";
    await app.load();app.notice(archived?"직원을 목록에서 삭제했습니다. 기존 기록은 보존했으며 ‘삭제된 직원’에서 복원할 수 있습니다. / Đã ẩn nhân viên, giữ lịch sử; có thể khôi phục từ danh sách đã xóa.":"직원을 복원했습니다. / Đã khôi phục nhân viên.");
  });});
  deleteDialog.addEventListener("close",()=>{archiveGeneration++;const form=$("deleteEmployeeForm");form.reset();delete form.dataset.employeeId;delete form.dataset.revision;delete form.dataset.archived;$("deleteEmployeeContext").textContent="";});

  const staffDialog=document.createElement("dialog");staffDialog.id="staffDetailDialog";
  staffDialog.innerHTML='<div class="section-head"><h2 id="staffDetailDialogTitle"></h2><div class="staff-detail-actions"><button type="button" id="staffLedgerExport" class="quiet" hidden>급여대장 Excel / Tải Excel</button><button type="button" id="staffDetailClose" class="quiet">닫기 / Đóng</button></div></div><div id="staffLedgerOverview" hidden></div><div id="staffDetailMount"></div>';
  document.body.append(staffDialog);
  const ledgerOverviewNodes=[$("metrics"),$("ledgerTitle").closest("section")];
  $("staffLedgerExport").addEventListener("click",()=>{if(state.loaded&&!state.busy&&popupView==="ledger")$("export").click();});
  function closeStaffDialog(){popupView="";staffDialog.close();syncDetail();}
  $("staffDetailClose").addEventListener("click",closeStaffDialog);
  staffDialog.addEventListener("close",()=>{if(!staffDialog.open){popupView="";syncDetail();}});
  function syncDetail(){
    const detailView=popupView||currentView;
    const ledgerPopup=popupView==="ledger";
    $("staffLedgerOverview").hidden=!ledgerPopup;$("staffLedgerExport").hidden=!ledgerPopup;
    for(const node of ledgerOverviewNodes){
      if(ledgerPopup){if(node.parentElement!==$("staffLedgerOverview"))$("staffLedgerOverview").append(node);}
      else if(node.parentElement!==$("view-ledger"))$("view-ledger").insertBefore(node,document.querySelector('[data-detail-mount="ledger"]'));
    }
    const mount=popupView?$("staffDetailMount"):document.querySelector(`[data-detail-mount="${currentView}"]`);
    if($("employeeDetail").parentElement!==mount)mount.append($("employeeDetail"));
    document.querySelectorAll("[data-detail-views]").forEach(node=>{node.hidden=!node.dataset.detailViews.split(" ").includes(detailView);});
  }
  function showView(name,{historyMode="replace",focus=false}={}){
    if(!views[name])name="ledger";
    if(staffDialog.open)closeStaffDialog();
    currentView=name;
    document.querySelectorAll("[data-payroll-tab]").forEach(button=>{
      const selected=button.dataset.payrollTab===name;
      button.setAttribute("aria-selected",String(selected));button.tabIndex=selected?0:-1;
    });
    for(const key of Object.keys(views))$("view-"+key).hidden=key!==name;
    $("workspaceTitle").textContent=views[name].title;
    $("workspaceEyebrow").textContent=views[name].eyebrow;
    $("workspaceDescription").textContent=views[name].description;
    $("employeeFilterLabel").hidden=name==="employees"||name==="attendance"||name==="services";
    $("sharedToolbar").hidden=name==="services";
    document.querySelectorAll("[data-views]").forEach(node=>{node.hidden=!node.dataset.views.split(" ").includes(name);});
    syncDetail();
    if(historyMode)history[historyMode==="push"?"pushState":"replaceState"](null,"","#"+name);
    if(focus)$("workspaceTitle").focus({preventScroll:true});
  }
  function fromHash(){
    const hash=decodeURIComponent(location.hash.slice(1)),view=views[hash]?hash:aliases[hash]||"ledger";
    showView(view,{historyMode:false});
    if(hash==="comparisonPanel")$("comparisonDetails").open=true;
    if(hash==="rulesPanel"||hash==="archivePanel")$("advancedSettings").open=true;
  }
  function selectEmployee(id){
    if(!state.loaded||state.busy||!state.employees.some(employee=>employee.id===id&&employee.payee_type!=="service"))return false;
    const changed=state.selected!==id||$("employeeDetail").hidden;
    state.selected=id;if(changed){$("employeeFilter").value=id;app.render();}
    $("paymentEmployee").value=id;$("startPayment").disabled=isArchived(id);
    return true;
  }
  function renderStaff(){
    if(!state.loaded){$("staffList").replaceChildren();$("staffCount").textContent="";return;}
    const query=$("staffSearch").value.trim().toLocaleLowerCase(),status=$("staffStatus").value;
    const staff=state.employees.filter(employee=>employee.payee_type!=="service");
    const employees=staff.filter(employee=>(!query||(employee.name+" "+employee.device_user_id).toLocaleLowerCase().includes(query))&&(employee.archived_at?status==="archived":status!=="archived"&&(!status||(employee.employment_status||(employee.active===false?"terminated":"active"))===status)));
    $("staffCount").textContent=employees.length+"명 / "+staff.length;
    const end=app.bounds($("month").value).end;
    $("staffList").innerHTML=employees.map(employee=>{
      const term=state.terms.filter(item=>item.employee_id===employee.id&&item.effective_from<end).sort((a,b)=>b.effective_from.localeCompare(a.effective_from))[0];
      const payType={monthly:"월급 / Tháng",hourly:"시급 / Giờ",daily:"일급 / Ngày"}[term?.pay_type];
      const hourly=term?.pay_type==="hourly"||(!term&&employee.employment_type==="part_time");
      const salaryAction=hourly?(term?"시급·조건 변경 / Đổi lương giờ":"시급 설정 / Đơn giá giờ"):(term?"월급·조건 변경 / Đổi lương":"급여 설정 / Thiết lập lương");
      const employment=employee.employment_status||(employee.active===false?"terminated":"active");
      const statusText=employee.archived_at?"삭제됨 · 이력 보존 / Đã ẩn":{active:"재직 / Đang làm",leave:"휴직 / Tạm nghỉ",terminated:"퇴사 / Đã nghỉ"}[employment]||employment;
      return `<article class="staff-card" data-staff-id="${esc(employee.id)}"><div class="staff-identity"><span class="staff-avatar" aria-hidden="true">${esc(employee.name.slice(0,1))}</span><div><h3>${esc(employee.name)}</h3><p class="muted">ID ${esc(employee.device_user_id)} · ${employee.employment_type==="part_time"?"파트타임 / Bán thời gian":"정규직 / Toàn thời gian"}${employee.hire_date?" · 입사 "+esc(employee.hire_date):""}</p></div><span class="badge ${employment==="active"?"":"neutral"}">${esc(statusText)}</span></div><div class="staff-salary">${term?`<span>${payType}</span><strong>${money(Number(term.rate))} <small>VND</small></strong><p class="muted">${esc(term.effective_from)}부터 적용 / Từ ngày</p>`:'<span class="badge warn">급여조건 미등록 / Chưa có điều kiện lương</span><p class="muted">월급이나 시급을 등록해 주세요.</p>'}</div><div class="staff-actions">${employee.archived_at?`<button data-staff-action="restore" data-staff-id="${esc(employee.id)}">직원 복원 / Khôi phục</button><button class="quiet" data-staff-action="attendance" data-staff-id="${esc(employee.id)}">근무 이력 / Lịch sử công</button><button class="quiet" data-staff-action="history" data-staff-id="${esc(employee.id)}">지급 이력 / Lịch sử trả</button>`:`<button class="quiet" data-staff-action="info" data-staff-id="${esc(employee.id)}">정보 수정 / Thông tin</button><button data-staff-action="salary" data-staff-id="${esc(employee.id)}">${salaryAction}</button><button class="quiet" data-staff-action="convert" data-staff-id="${esc(employee.id)}">${employee.employment_type==="part_time"?"정규직 전환 / Chuyển chính thức":"파트타임 전환 / Chuyển bán thời gian"}</button><button class="quiet" data-staff-action="attendance" data-staff-id="${esc(employee.id)}">근무 보기 / Chấm công</button><button class="quiet" data-staff-action="pay" data-staff-id="${esc(employee.id)}">지급·서명 / Trả &amp; ký</button><button class="quiet" data-staff-action="ledger" data-staff-id="${esc(employee.id)}">급여대장 / Bảng lương</button><button class="quiet danger" data-staff-action="delete" data-staff-id="${esc(employee.id)}">직원 삭제 / Xóa khỏi danh sách</button>`}</div></article>`;
    }).join("")||`<div class="empty"><strong>${state.employees.length?"검색한 직원이 없습니다. / Không tìm thấy nhân viên.":"등록된 직원이 없습니다. / Chưa có nhân viên."}</strong><p>위의 직원 등록 버튼으로 시작하세요. / Dùng nút Thêm nhân viên ở trên.</p></div>`;
  }
  const attendanceLabel=day=>({recognized:"자동 반영 / Đã ghi nhận",in_progress:"퇴근 대기 / Chờ giờ ra",missing:"기록 누락 / Thiếu giờ",ambiguous:"기록 확인 / Kiểm tra"}[day.attendanceStatus]||"기록됨 / Đã ghi");
  function renderTeam(){
    const month=$("month").value,start=new Date(month+"-01T00:00:00Z"),count=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate();
    teamDays=new Map();
    const recordedDates=new Set(),recordedEmployees=new Set();
    // The shared selected employee and ledger filter never narrow this calendar.
    for(const row of state.summaries.filter(row=>!state.employees.some(employee=>employee.id===row.employee_id&&employee.payee_type==="service"))){
      const restDays=app.payrollRestDays(row,app.runFor(row.employee_id));
      for(const day of row.daily||[]){
        if(!day.date.startsWith(month))continue;
        const rest=restDays.get(day.date);
        const recorded=day.rawCount||day.checkIn||day.checkOut||day.actualSeconds||day.isOpen;
        if(!recorded&&!rest)continue;
        if(recorded){
          recordedDates.add(day.date);
          recordedEmployees.add(row.employee_id);
        }
        if(!teamDays.has(day.date))teamDays.set(day.date,[]);
        teamDays.get(day.date).push({employee_id:row.employee_id,name:row.name,device_user_id:row.device_user_id,day,rest});
      }
    }
    for(const entries of teamDays.values())entries.sort((a,b)=>Number(!!a.rest)-Number(!!b.rest)||a.name.localeCompare(b.name));
    if(teamMonth!==month||!teamDate.startsWith(month))teamDate=app.today().startsWith(month)?app.today():[...recordedDates].sort()[0]||[...teamDays.keys()].sort()[0]||month+"-01";
    teamMonth=month;
    $("teamMonthSummary").textContent=`${month} · 기록 ${recordedEmployees.size}명 / ${recordedEmployees.size} nhân viên`;
    let html=["일 / CN","월 / T2","화 / T3","수 / T4","목 / T5","금 / T6","토 / T7"].map(label=>`<div class="team-weekday">${label}</div>`).join("")+ '<span class="team-spacer"></span>'.repeat(start.getUTCDay());
    for(let dayNumber=1;dayNumber<=count;dayNumber++){
      const date=month+"-"+String(dayNumber).padStart(2,"0"),entries=teamDays.get(date)||[];
      const recorded=entries.filter(entry=>!entry.rest),restCount=entries.length-recorded.length;
      const minutes=recorded.reduce((sum,entry)=>sum+Number(entry.day.minutes||0),0);
      const daySummary=[recorded.length?`${recorded.length}명 · ${hours(minutes)}`:"",restCount?`휴무 ${restCount}명`:""].filter(Boolean).join(" · ");
      const status=({day,rest})=>rest?(rest.isUnpaid?"무급 휴무":"휴무"):`${hours(day.minutes)}${day.isOpen?" · 대기":""}`;
      const description=entries.map(entry=>`${entry.name} ${status(entry)}`).join(", ");
      html+=`<button type="button" class="team-date ${date===teamDate?"selected":""} ${date===app.today()?"today":""}" data-team-date="${date}" aria-pressed="${date===teamDate}" aria-label="${esc(date+" · "+(description||"근무 기록 없음"))}"><span class="team-date-number">${dayNumber}</span>${entries.length?`<span class="team-day-total">${daySummary}</span><span class="team-people">${entries.slice(0,3).map(entry=>`<span><b>${esc(entry.name)}</b><small>${esc(status(entry))}</small></span>`).join("")}${entries.length>3?`<small class="team-more">+${entries.length-3}명 더 보기</small>`:""}</span>`:'<span class="team-day-empty">—</span>'}</button>`;
    }
    $("teamCalendar").innerHTML=html;renderTeamDay();
  }
  function renderTeamDay(){
    const entries=teamDays.get(teamDate)||[];
    $("teamDayTitle").textContent=teamDate+" · 직원별 근무 / Chấm công theo nhân viên";
    $("teamDayRows").innerHTML=entries.map(({employee_id,name,device_user_id,day,rest})=>{
      const intervals=day.workIntervals||[],stamp=value=>value.slice(0,10)===teamDate?value.slice(11,19):value.slice(5,19).replace("T"," ");
      const pairs=intervals.map(interval=>`<span class="work-pair">${esc(stamp(interval.start))} → ${esc(stamp(interval.end))}</span>`).join("");
      const pending=day.openCheckIn?`<span class="muted">${esc(stamp(day.openCheckIn))} 출근 · 퇴근 대기 / Chờ giờ ra</span>`:"";
      return `<tr data-team-row="${esc(employee_id)}"><td><strong>${esc(name)}</strong><span class="muted">ID ${esc(device_user_id)}</span></td><td>${rest?"—":(pairs||'<span class="muted">완료 구간 없음 / Chưa có cặp hoàn tất</span>')+pending}</td><td><strong>${rest?"—":hours(day.minutes)}</strong></td><td><span class="badge ${["missing","ambiguous","in_progress"].includes(day.attendanceStatus)?"warn":""}">${esc(rest?.label??attendanceLabel(day))}</span></td><td><button class="quiet" data-team-employee="${esc(employee_id)}">직원 상세 / Chi tiết</button></td></tr>`;
    }).join("")||'<tr><td colspan="5" class="empty">이 날짜에 수신된 출퇴근 기록이 없습니다. / Chưa có chấm công ngày này.</td></tr>';
  }
  function renderDetail(){
    const employee=state.employees.find(e=>e.id===state.selected),end=app.bounds($("month").value).end;
    const term=state.terms.filter(t=>t.employee_id===state.selected&&t.effective_from<end).sort((a,b)=>b.effective_from.localeCompare(a.effective_from))[0];
    $("addTerms").textContent=term?.pay_type==="hourly"||(!term&&employee?.employment_type==="part_time")?"시급·근무조건 변경 / Đổi lương giờ & lịch làm":"월급·근무조건 변경 / Đổi điều kiện lương";
    $("editEmployee").disabled=!!employee?.archived_at;$("addTerms").disabled=!!employee?.archived_at;
    if($("addPayment")&&employee?.archived_at)$("addPayment").disabled=true;
    $("archivedEmployeeNotice")?.remove();
    if(employee?.archived_at)$("employeeDetail").insertAdjacentHTML("afterbegin",'<p id="archivedEmployeeNotice" class="notice">목록에서 삭제된 직원입니다. 과거 기록을 조회·정정할 수 있습니다. 신규 입력은 직원관리 → 삭제된 직원에서 복원 후 진행하세요. / Nhân viên đã ẩn. Có thể xem, sửa lịch sử; khôi phục trước khi thêm mới.</p>');
    const dynamic=$("detailTitle").parentElement.querySelector(".advanced-detail-actions");
    if(dynamic)$("employeeActionBar").append(dynamic);
    if($("sensitiveInfo"))$("sensitiveInfo").dataset.detailViews="employees";
    if($("viewAudit"))$("viewAudit").dataset.detailViews="employees";
    if($("monthSchedule"))$("monthSchedule").dataset.detailViews="attendance";
    if($("autoAttendanceSummary"))$("attendanceSummarySlot").append($("autoAttendanceSummary"));
    $("paymentEmployee").value=state.selected;$("startPayment").disabled=!state.selected||isArchived(state.selected);
    syncDetail();
  }
  function render(){
    if(!state.loaded)return;
    syncCalendarMonths();
    const selected=state.selected;
    $("paymentEmployee").innerHTML='<option value="">직원 선택 / Chọn nhân viên</option>'+state.employees.filter(employee=>employee.payee_type!=="service").map(employee=>`<option value="${esc(employee.id)}">${esc(employee.name)} · ID ${esc(employee.device_user_id)}${employee.archived_at?" · 삭제됨 / Đã ẩn":""}</option>`).join("");
    $("paymentEmployee").value=selected;$("startPayment").disabled=!selected||isArchived(selected);
    renderStaff();renderTeam();syncDetail();
  }
  function invalidate(){
    archiveGeneration++;deleteDialog.close();closeStaffDialog();
    for(const id of ["staffList","teamCalendar","teamDayRows"])$(id).replaceChildren();
    for(const id of ["staffCount","teamMonthSummary","teamDayTitle"])$(id).textContent="";
    $("paymentEmployee").replaceChildren();$("startPayment").disabled=true;teamDays.clear();
  }
  document.querySelectorAll("[data-payroll-tab]").forEach(button=>{
    button.addEventListener("click",()=>showView(button.dataset.payrollTab,{historyMode:"push"}));
    button.addEventListener("keydown",event=>{
      const keys=Object.keys(views),index=keys.indexOf(currentView);
      let next;if(event.key==="ArrowRight"||event.key==="ArrowDown")next=keys[(index+1)%keys.length];
      else if(event.key==="ArrowLeft"||event.key==="ArrowUp")next=keys[(index+keys.length-1)%keys.length];
      else if(event.key==="Home")next=keys[0];else if(event.key==="End")next=keys.at(-1);
      if(next){event.preventDefault();showView(next,{historyMode:"push"});$("tab-"+next).focus();}
    });
  });
  document.addEventListener("click",event=>{
    const button=event.target.closest("button");if(!button||state.busy)return;
    if(button.dataset.openView)showView(button.dataset.openView,{historyMode:"push"});
    if(button.dataset.staffAction&&selectEmployee(button.dataset.staffId)){
      const action=button.dataset.staffAction;
      if(["attendance","pay","history","ledger"].includes(action)){
      if(action==="ledger"&&$("employeeFilter").value!==state.selected){$("employeeFilter").value=state.selected;app.renderLedger();}
        popupView=action==="ledger"?"ledger":action==="attendance"?"attendance":"payments";syncDetail();
        const title=action==="history"?"지급 이력 / Lịch sử trả":popupView==="ledger"?"급여대장 / Bảng lương":popupView==="attendance"?"근무 보기 / Chấm công":"지급·서명 / Trả & ký";
        $("staffDetailDialogTitle").textContent=state.employees.find(e=>e.id===state.selected).name+" · "+title;staffDialog.showModal();
      }else if(action==="info")$("editEmployee").click();
      else if(action==="salary")$("addTerms").click();
      else if(action==="convert")void window.DGV_PAYROLL_CONVERSIONS.open(state.selected);
      else if(action==="delete"||action==="restore")employeeArchiveDialog(action==="delete");
    }
    if(button.dataset.teamDate){
      teamDate=button.dataset.teamDate;
      document.querySelectorAll("[data-team-date]").forEach(node=>{const selected=node.dataset.teamDate===teamDate;node.classList.toggle("selected",selected);node.setAttribute("aria-pressed",String(selected));});
      renderTeamDay();
    }
    if(button.dataset.teamEmployee&&selectEmployee(button.dataset.teamEmployee))$("employeeDetail").scrollIntoView({behavior:"smooth",block:"start"});
  });
  $("staffSearch").addEventListener("input",renderStaff);$("staffStatus").addEventListener("change",renderStaff);
  $("paymentEmployee").addEventListener("change",()=>{
    const id=$("paymentEmployee").value;
    if(id)selectEmployee(id);else{state.selected="";$("employeeFilter").value="";app.render();}
  });
  $("startPayment").addEventListener("click",()=>{if(selectEmployee($("paymentEmployee").value))$("addPayment")?.click();});
  window.addEventListener("hashchange",fromHash);window.addEventListener("popstate",fromHash);
  window.DGV_PAYROLL_WORKSPACE={render,renderDetail,invalidate,showView};
  fromHash();
})();
