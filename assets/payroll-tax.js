(function (root) {
  "use strict";
  const KINDS = Object.freeze(["ledger", "attendance", "parttime", "cash", "bank", "outstanding", "tax"]);
  const names = { ledger:"Bang_luong", attendance:"Cham_cong", parttime:"Ban_thoi_gian", cash:"Tien_mat", bank:"Chuyen_khoan", outstanding:"Con_phai_tra", tax:"Ho_so_luong" };
  const monthlyHeadings=["Cách tính / 정산방식","Phút chuẩn tháng / 월 기준분","Phút thực tế tháng / 월 실제분","Chênh lệch ròng / 월 순차이분","Phút vượt tính lương / 월 추가 지급분","Đơn giá vượt giờ / 초과수당 시급","Tiền vượt tháng / 월 초과수당","Lịch mặc định / 기본근무표 사용"];
  const monthlyNote="Khi chốt lương, phần vượt tháng nằm trong tổng phụ cấp; không cộng thêm lần nữa. Số phút là toàn tháng, không phải tổng riêng của khoảng ngày lọc. / 월 초과수당은 확정 시 수당 합계에 포함됩니다. 시간은 선택기간이 아닌 해당 월 전체 기준입니다.";
  const headings = {
    ledger:["ID", "Nhân viên / 직원", "Kỳ lương / 급여월", "Trạng thái / 상태", "Cơ bản / 기본급", "Phụ cấp / 추가수당", "Khấu trừ / 공제", "Đã chốt ban đầu / 최초 확정", "Điều chỉnh / 정정", "Phải trả / 확정급여", "Đã trả ròng / 순지급", "Còn phải trả / 미지급", "Phút làm / 근무분", "Ngày làm / 근무일", "Cần kiểm tra / 확인 필요"],
    attendance:["ID", "Nhân viên / 직원", "Ngày làm / 근무일", "Vào / 출근", "Ra / 퇴근", "Phút làm / 근무분", "Đi muộn / 지각분", "Về sớm / 조퇴분", "Thêm giờ ứng viên / 추가근무 후보분", "Loại ngày / 근무일 구분", "Tình trạng / 상태", "Ghi chú kiểm tra / 검토 사항", "Nguồn / 기준"],
    payment:["Mã trả / 지급 ID", "ID nhân viên", "Nhân viên / 직원", "Kỳ lương / 급여월", "Ngày trả / 지급일", "Cách trả / 지급방법", "Đã ghi nhận / 원지급액", "Hoàn tác / 취소액", "Trả ròng / 순지급액", "Tham chiếu / 거래·수령확인", "Ghi chú / 비고", "Chứng từ / 증빙 수", "Người ký / 서명자", "Lý do hoàn tác / 취소사유", "Kỳ lương đã chốt / 급여 확정상태", "Loại khoản trả / 지급유형"],
    outstanding:["ID", "Nhân viên / 직원", "Kỳ lương / 급여월", "Phải trả / 확정급여", "Đã trả ròng / 순지급", "Còn phải trả / 미지급", "Tình trạng / 상태"]
  };
  const list = (value) => Array.isArray(value) ? value : [];
  const text = (value) => value == null ? "" : String(value);
  const number = (value, label, fallback) => {
    if (value == null || value === "") {
      if (fallback !== undefined) return fallback;
      throw new Error(`Missing amount: ${label}`);
    }
    const result = Number(value);
    if (!Number.isFinite(result)) throw new Error(`Invalid amount: ${label}`);
    return result;
  };
  const amount = (value, label) => number(value, label, 0);
  // Round the displayed hourly rate only; exported payable amounts always use
  // the saved calculation result, never this rounded display value.
  const displayedRate=(value)=>value==null?null:Math.round(number(value,"display hourly rate")*100)/100;
  const sum = (rows, getter) => rows.reduce((total,row)=>total+getter(row),0);
  function validateDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text(value))) throw new Error("Invalid report date");
    const date = new Date(value + "T00:00:00Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) throw new Error("Invalid report date");
    return value;
  }
  function monthOf(value) { return text(value).slice(0,7); }
  function payrollMonth(value) {
    if(!/^\d{4}-(0[1-9]|1[0-2])(?:-01)?$/.test(text(value)))throw new Error("Invalid payment payroll month / 지급 급여월을 확인하세요.");
    return monthOf(value);
  }
  function paymentScope(data,payment) {
    const linked=payment.run_id?data.runs.find(run=>run.id===payment.run_id):null;
    if(payment.run_id&&!linked)throw new Error("Missing payment payroll run / 지급 건의 급여 확정정보가 없습니다.");
    const employeeId=payment.employee_id||linked?.employee_id;
    const month=payrollMonth(payment.payroll_month||linked?.month);
    if(!employeeId||linked&&(linked.employee_id!==employeeId||payrollMonth(linked.month)!==month))throw new Error("Conflicting payment employee or month / 지급 직원·급여월을 확인하세요.");
    return {employeeId,month,isAdvance:!payment.run_id};
  }
  function previousMonth(month) { const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()-1);return date.toISOString().slice(0,7); }
  function dateCell(value) {
    if (!value) return "";
    if (/[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text(value))) {
      const vietnam=new Date(new Date(value).getTime()+7*60*60*1000);
      if (!Number.isFinite(vietnam.getTime())) throw new Error("Invalid timestamp in report");
      return new Date(vietnam.getUTCFullYear(),vietnam.getUTCMonth(),vietnam.getUTCDate(),vietnam.getUTCHours(),vietnam.getUTCMinutes(),vietnam.getUTCSeconds());
    }
    const match=/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text(value));
    if (!match) return text(value);
    // Construct a local Date solely for the existing XLSX helper's local serial
    // conversion. This preserves Vietnamese wall-clock fields in every timezone.
    return new Date(+match[1],+match[2]-1,+match[3],+(match[4]||0),+(match[5]||0),+(match[6]||0));
  }
  function inputs(options) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(text(options.month))) throw new Error("Choose a payroll month");
    const fromDate=options.fromDate ? validateDate(options.fromDate) : null;
    const toDate=options.toDate ? validateDate(options.toDate) : null;
    if (!!fromDate !== !!toDate || (fromDate && fromDate>toDate)) throw new Error("Choose a valid inclusive date range");
    const unique=(rows,key)=>Array.from(new Map(rows.map(row=>[row[key],row])).values());
    return {...options,fromDate,toDate,employees:list(options.employees),terms:list(options.terms),records:list(options.records),days:list(options.days),
      runs:unique([...list(options.previousRuns),...list(options.runs)],"id"),
      payments:unique([...list(options.previousPayments),...list(options.payments)],"id"),
      adjustments:unique([...list(options.previousAdjustments),...list(options.adjustments)].map((row,index)=>({...row,id:row.id||`adjustment-${index}`})),"id"),
      reversals:list(options.reversals),attachments:list(options.attachments),summaries:list(options.summaries),identities:list(options.identities)};
  }
  function taxIdentity(data,employeeId) {
    const matching=data.identities.filter(identity=>identity?.employee_id===employeeId);
    if(matching.length!==1)return null;
    const value=matching[0];
    // Keep identifiers as strings: numeric coercion destroys leading zeroes.
    if(typeof value.national_id!=="string"||!value.national_id.trim()||value.national_id.trim().length>300)return null;
    return {national_id:value.national_id.trim(),tax_id:typeof value.tax_id==="string"?value.tax_id.trim():""};
  }
  function effectiveTerms(data,employeeId,month) {
    const end=new Date(`${month}-01T00:00:00Z`);end.setUTCMonth(end.getUTCMonth()+1);
    return data.terms.filter(term=>term.employee_id===employeeId && term.effective_from<end.toISOString().slice(0,10));
  }
  function partTime(data,employee,run,month=data.month) {
    const employeeType = run?.snapshot?.employee?.employment_type || run?.snapshot?.employment_type || employee?.employment_type || employee?.employee_type;
    if (["part_time","parttime","part-time"].includes(employeeType)) return true;
    if (["full_time","fulltime","regular"].includes(employeeType)) return false;
    const types=list(run?.snapshot?.payTypes);
    const terms=effectiveTerms(data,employee?.id||run?.employee_id,monthOf(run?.month)||month);
    const last=terms.sort((a,b)=>b.effective_from.localeCompare(a.effective_from))[0];
    return types.some(type=>type==="hourly"||type==="daily") || (!types.length && ["hourly","daily"].includes(last?.pay_type));
  }
  function paymentDetails(data,payment) {
    const reversals=data.reversals.filter(row=>row.payment_id===payment.id);
    const paid=number(payment.amount,"payment amount");
    const evidence=data.attachments.filter(row=>row.payment_id===payment.id);
    return {payment,paid,net:reversals.length?0:paid,reversed:reversals.length?paid:0,reversals,evidence};
  }
  function buildRows(data,month) {
    const serviceIds=new Set(data.employees.filter(employee=>employee.payee_type==='service').map(employee=>employee.id));
    const monthRuns=data.runs.filter(run=>monthOf(run.month)===month&&!serviceIds.has(run.employee_id));
    const monthPayments=data.payments.map(payment=>({payment,scope:paymentScope(data,payment)})).filter(item=>item.scope.month===month&&!serviceIds.has(item.scope.employeeId));
    let summaries=data.summaries.filter(summary=>(summary.month||data.month)===month);
    if (!summaries.length && root.DGV_PAYROLL_CORE?.summarizeMonth) summaries=root.DGV_PAYROLL_CORE.summarizeMonth({month,employees:data.employees,terms:data.terms,records:data.records,days:data.days,today:data.today});
    const employees=new Map(data.employees.filter(employee=>employee.payee_type!=='service').map(employee=>[employee.id,employee]));
    monthRuns.forEach(run=>{if(!employees.has(run.employee_id))employees.set(run.employee_id,{id:run.employee_id,name:run.snapshot?.name,device_user_id:run.snapshot?.device_user_id,active:false});});
    monthPayments.forEach(({scope})=>{if(!employees.has(scope.employeeId))employees.set(scope.employeeId,{id:scope.employeeId,active:false});});
    return [...employees.values()].filter(employee=>!data.employeeId||employee.id===data.employeeId).map(employee=>{
      const run=monthRuns.find(item=>item.employee_id===employee.id);
      const calculated=summaries.find(summary=>summary.employee_id===employee.id);
      const snapshot=run?.snapshot||calculated||{};
      const adjustments=run?data.adjustments.filter(row=>row.run_id===run.id):[];
      const correction=sum(adjustments,row=>number(row.amount,"adjustment amount"));
      // An advance keeps its original null run_id after finalization. Join once
      // by employee and payroll month; never append it to run-linked payments.
      const payments=monthPayments.filter(item=>item.scope.employeeId===employee.id).map(({payment,scope})=>({...paymentDetails(data,payment),isAdvance:scope.isAdvance}));
      const paid=sum(payments,row=>row.net);
      const approved=run?number(run.total,"approved payroll")+correction:null;
      const name=text(snapshot.name||snapshot.employee?.name||employee.name||employee.id);
      const base=run?number(run.base_amount,"base amount"):(snapshot.baseAmount==null?null:number(snapshot.baseAmount,"estimated base amount"));
      return {employee,employee_id:employee.id,name,device_user_id:text(snapshot.device_user_id||employee.device_user_id),month,run,snapshot,calculated,adjustments,correction,payments,paid,approved,
        outstanding:approved==null?null:approved-paid,base,parttime:partTime(data,employee,run,month),payrollStatus:run?"finalized":"unfinalized",
        status:!run?(paid>0?"Tạm trả · Chưa chốt / 선지급·수시지급 · 급여 미확정":"Chưa chốt / 미확정"):approved-paid<0?"Trả vượt / 초과 지급":approved-paid===0?"Đã trả / 지급 완료":paid>0?"Trả một phần / 일부 지급":"Chưa trả / 미지급"};
    }).filter(row=>row.run || row.payments.length || row.employee.active!==false || list(row.snapshot.daily).length);
  }
  function warningsFor(data,rows) {
    const warnings=[];
    const warn=(row,code,message,reference="")=>warnings.push({employee_id:row.employee_id,name:row.name,code,message,reference});
    for(const row of rows) {
      const identity=data.kind==="tax"?taxIdentity(data,row.employee_id):null;
      if(data.kind==="tax"&&!identity)warn(row,"MISSING_NATIONAL_ID","Thiếu hoặc cần kiểm tra số định danh nhân viên / 직원 신분증 번호를 입력·확인하세요");
      if(!row.run) warn(row,"UNFINALIZED","Kiểm tra và chốt lương trước khi nộp / 급여 검토·확정 필요");
      if(!row.run&&row.paid>0)warn(row,"UNFINALIZED_PAYMENT","Đã trả trước khi chốt; chưa xác định lương và số còn phải trả / 선지급·수시지급 기록이며 확정급여·잔액은 아직 미확정");
      for(const issue of list(row.snapshot.issues)) warn(row,"ATTENDANCE_OR_TERMS",text(issue));
      if(row.snapshot.reviewedBase) warn(row,"REVIEWED_BASE",`Lương đã xét: ${row.snapshot.reviewedBase.amount}; ${text(row.snapshot.reviewedBase.reason)} / 기본급 수동 검토`);
      if(row.outstanding<0) warn(row,"OVERPAYMENT","Số trả vượt lương được duyệt / 확정급여 초과 지급");
      if(row.snapshot.statutoryAmount==null && !list(row.snapshot.wageBreakdown).length) warn(row,"STATUTORY_REVIEW","Kiểm tra tăng ca, ngày nghỉ, ban đêm, thuế và bảo hiểm / 연장·휴일·야간·세금·보험 검토 필요");
      if(!row.employee.tax_reference && !row.employee.tax_id_masked && !identity?.tax_id) warn(row,"TAX_INFORMATION","Xác minh thông tin khai thuế với kế toán / 세무대리인에게 신고 인적사항 확인");
      for(const item of row.payments.filter(item=>item.net>0)) {
        if(!item.evidence.length) warn(row,"MISSING_EVIDENCE","Thiếu chứng từ thanh toán / 지급 증빙 누락",item.payment.id);
        if(item.payment.method==="cash" && !item.evidence.some(file=>file.evidence_type==="signature"||file.evidence_type==="receipt") && !item.payment.reference) warn(row,"CASH_ACKNOWLEDGEMENT","Thiếu xác nhận nhận tiền mặt / 현금 수령 확인 누락",item.payment.id);
        if(item.payment.method==="bank" && !item.payment.reference) warn(row,"BANK_REFERENCE","Thiếu mã giao dịch ngân hàng / 은행 거래번호 누락",item.payment.id);
      }
    }
    return warnings;
  }
  function summarizePayroll(options) {
    const data=inputs(options),rows=buildRows(data,data.month),previous=buildRows({...data,summaries:[]},previousMonth(data.month));
    const comparison=[...new Set([...rows.map(row=>row.employee_id),...previous.map(row=>row.employee_id)])].map(id=>{
      const current=rows.find(row=>row.employee_id===id),before=previous.find(row=>row.employee_id===id);
      return {employee_id:id,name:current?.name||before?.name,previousMonth:previousMonth(data.month),previousApproved:before?.approved??null,currentApproved:current?.approved??null,
        difference:current?.approved!=null&&before?.approved!=null?current.approved-before.approved:null,previousPaid:before?.paid||0,currentPaid:current?.paid||0};
    });
    return {month:data.month,rows,warnings:warningsFor(data,rows),comparison,totals:{approved:sum(rows,row=>row.approved||0),paid:sum(rows,row=>row.paid),outstanding:sum(rows,row=>row.outstanding||0),unfinalized:rows.filter(row=>!row.run).length,unfinalizedPaid:sum(rows.filter(row=>!row.run),row=>row.paid)}};
  }
  const cell=(value,style)=>({value,style:style||(value instanceof Date?"dateTime":typeof value==="number"&&Number.isInteger(value)?"integer":"normal")});
  function sheet(name,title,headers,body,widths,extraNotes=[]) {
    const raw=[[title],...extraNotes.map(note=>[note]),headers,...body];
    const headerIndex=extraNotes.length+1;
    return {name,columnWidths:widths||headers.map(()=>24),freezeRows:headerIndex+1,autoFilterRange:`A${headerIndex+1}:${column(headers.length)}${Math.max(headerIndex+1,raw.length)}`,
      rows:raw.map((row,index)=>row.map(value=>cell(value,index===0?"title":index===headerIndex?"header":index<headerIndex?"wrapped":undefined)))};
  }
  function column(count) {let result="";for(let n=count;n>0;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;return result;}
  function monthlyValues(snapshot) {
    if(snapshot.settlementMode!=="monthly_net")return [snapshot.settlementMode==="hourly_actual"?"Giờ thực làm / 실제 근무 시급":snapshot.settlementMode==="statutory"?"Theo quy tắc / 규칙 정산":"",null,null,null,null,null,null,""];
    const optional=(key)=>snapshot[key]==null?null:number(snapshot[key],key);
    return ["Bù trừ toàn tháng / 월간 상계",...['monthlyPlannedMinutes','monthlyActualMinutes','monthlyBalanceMinutes'].map(optional),optional(snapshot.monthlyExtraPaidMinutes===undefined?'monthlyExtraMinutes':'monthlyExtraPaidMinutes'),displayedRate(snapshot.monthlyExtraHourlyRate),optional('monthlyExtraAmount'),snapshot.scheduleDefaultUsed?"Có / 사용":"Không / 미사용"];
  }
  function ledgerBody(rows,includeMonthly) {return rows.map(row=>[row.device_user_id,row.name,row.month,row.status,row.base,amount(row.run?.allowances,"allowances"),amount(row.run?.deductions,"deductions"),row.run?number(row.run.total,"total"):null,row.correction,row.approved,row.paid,row.outstanding,amount(row.snapshot.minutes,"minutes"),amount(row.snapshot.workedDays,"worked days"),row.run?0:amount(row.snapshot.unresolved,"unresolved"),...(includeMonthly?monthlyValues(row.snapshot):[])]);}
  function paymentBody(data,rows) {
    return rows.flatMap(row=>row.payments.map(item=>[item.payment.id,row.device_user_id,row.name,row.month,dateCell(item.payment.paid_on),item.payment.method==="cash"?"Tiền mặt / 현금":"Chuyển khoản / 이체",item.paid,item.reversed,item.net,text(item.payment.reference),text(item.payment.note),item.evidence.length,item.evidence.filter(file=>file.evidence_type==="signature").map(file=>text(file.signed_name)).join("; "),item.reversals.map(reversal=>text(reversal.reason)).join("; "),row.run?"Đã chốt / 확정":"Chưa chốt / 급여 미확정",item.isAdvance?"Tạm trả / 선지급·수시지급":"Sau khi chốt / 확정 후 지급"]));
  }
  function rangeRows(data) {
    if(!data.fromDate)return buildRows(data,data.month);
    const months=new Set(data.runs.map(run=>monthOf(run.month)));
    data.payments.forEach(payment=>months.add(paymentScope(data,payment).month));
    for(let date=new Date(data.fromDate+"T00:00:00Z");date.toISOString().slice(0,7)<=monthOf(data.toDate);date.setUTCMonth(date.getUTCMonth()+1,1)) {
      months.add(date.toISOString().slice(0,7));
      if(months.size>1200)throw new Error("Report range is too large");
    }
    return [...months].sort().flatMap(month=>buildRows({...data,summaries:data.summaries.filter(summary=>summary.settlementMode==="monthly_net"&&(summary.month||data.month)===month)},month));
  }
  function buildPayrollWorkbook(options) {
    const kind=options.kind||"tax";
    if(!KINDS.includes(kind))throw new Error("Unknown payroll export kind");
    const data=inputs({...options,kind}),model=summarizePayroll(data),rows=model.rows;
    if(kind==="tax"){
      const missing=rows.filter(row=>!taxIdentity(data,row.employee_id)).length;
      if(missing)throw new Error(`신분증 번호를 확인해야 하는 직원 ${missing}명 / Cần số định danh cho ${missing} nhân viên.`);
    }
    const scope=data.fromDate&&["attendance","cash","bank","parttime"].includes(kind)?`${data.fromDate}_${data.toDate}`:data.month;
    const title=`HANA · ${scope} · VND`;
    const includeMonthly=rows.some(row=>row.snapshot.settlementMode==="monthly_net");
    const expectedDates=[...new Set(rows.map(row=>row.snapshot.monthlyExpectedPayDate).filter(Boolean))];
    const payDateNotes=expectedDates.length?[`Ngày trả dự kiến / 예정 지급일: ${expectedDates.join(", ")}`]:[];
    const draftNote="Lương chưa chốt chỉ là dự tính; để trống lương được duyệt và số còn phải trả. Khoản tạm trả là tiền đã trả, không phải tiền lương đã duyệt. / 미확정 기본급·근무내역은 초안이며 확정급여와 잔액은 빈칸입니다. 선지급·수시지급액은 확정급여가 아닙니다.";
    const ledger=()=>sheet("Bảng lương",title+" · Bảng lương / 급여대장",[...headings.ledger,...(includeMonthly?monthlyHeadings:[])],ledgerBody(rows,includeMonthly),[14,26,15,25,20,20,20,22,20,22,22,22,20,20,24,...(includeMonthly?[30,24,24,24,24,27,26,26]:[])],[...(includeMonthly?[monthlyNote,...payDateNotes]:[]),...(rows.some(row=>!row.run)?[draftNote]:[])]);
    const selectedRows=["attendance","cash","bank","parttime"].includes(kind)?rangeRows(data):rows;
    const inRange=(date)=>!data.fromDate||(text(date).slice(0,10)>=data.fromDate&&text(date).slice(0,10)<=data.toDate);
    const attendance=()=>sheet("Chấm công",title+" · Chấm công / 출퇴근",headings.attendance,selectedRows.flatMap(row=>list(row.snapshot.daily).filter(day=>inRange(day.date)).map(day=>[row.device_user_id,row.name,dateCell(day.date),dateCell(day.checkIn),dateCell(day.checkOut),amount(day.minutes,"minutes"),amount(day.lateMinutes,"late"),amount(day.earlyMinutes,"early"),amount(day.extraMinutes,"extra"),text(day.dayType),text(day.status),list(day.issues).join("; "),row.run?"Bản đã chốt / 확정 당시":"Hiện tại / 현재"])),[14,26,23,23,23,20,20,20,27,22,22,65,24]);
    const monthlyRows=selectedRows.filter(row=>row.snapshot.settlementMode==="monthly_net"&&(!data.fromDate||row.month>=monthOf(data.fromDate)&&row.month<=monthOf(data.toDate)));
    const monthly=()=>sheet("Đối chiếu tháng",title+" · Đối chiếu giờ toàn tháng / 월간 근무 정산",["ID","Nhân viên / 직원","Kỳ lương / 급여월",...monthlyHeadings,"Nguồn / 기준","Ngày trả dự kiến / 예정 지급일"],monthlyRows.map(row=>[row.device_user_id,row.name,row.month,...monthlyValues(row.snapshot),row.run?"Bản đã chốt / 확정 당시":"Chưa chốt / 미확정",dateCell(row.snapshot.monthlyExpectedPayDate)]),[14,26,18,30,24,24,24,24,27,26,26,26,27],[monthlyNote]);
    const prorationRows=monthlyRows.filter(row=>row.snapshot.monthlyProration?.applied);
    const proration=()=>sheet("Lương theo kỳ",title+" · Lương theo thời gian làm việc / 재직기간 비례 급여",
      ["ID","Nhân viên / 직원","Kỳ lương / 급여월","Lý do / 계산 구분","Ngày vào / 입사일","Ngày nghỉ / 퇴사일","Từ ngày / 적용 시작일","Đến ngày (bao gồm) / 적용 종료일(포함)","Lương cả tháng / 약정 월급","Phút chuẩn cả tháng / 전체 월 기준분","Phút chuẩn trong kỳ / 재직기간 기준분","Tỷ lệ % / 적용 비율 %","Lương cơ bản kỳ này / 당월 기본급","Đơn giá vượt giờ / 초과수당 시급","Ngày trả dự kiến / 예정 지급일"],
      prorationRows.map(row=>{
        const p=row.snapshot.monthlyProration,first=row.month+"-01",last=new Date(Date.UTC(Number(row.month.slice(0,4)),Number(row.month.slice(5,7)),0)).toISOString().slice(0,10);
        // Old finalized hire snapshots lack period dates. Derive their displayed
        // range from that saved hire date and salary month, never today's profile.
        const from=p.periodStart||(p.hireDate&&p.hireDate>first?p.hireDate:first),to=p.periodEnd||(p.terminationDate&&p.terminationDate<last?p.terminationDate:last);
        const reason=p.reason==="termination_date"?"Nghỉ việc / 퇴사월":p.reason==="employment_period"?"Vào và nghỉ trong tháng / 입·퇴사월":"Vào làm / 입사월";
        return [row.device_user_id,row.name,row.month,reason,dateCell(p.hireDate),dateCell(p.terminationDate),dateCell(from),dateCell(to),number(p.fullSalary,"full monthly salary"),number(p.fullPlannedMinutes,"full planned minutes"),number(p.activePlannedMinutes,"active planned minutes"),Math.round(number(p.ratio,"employment proration ratio")*10000)/100,number(p.baseAmount,"prorated base amount"),displayedRate(row.snapshot.monthlyExtraHourlyRate),dateCell(row.snapshot.monthlyExpectedPayDate)];
      }),[14,26,18,35,23,23,23,31,26,27,27,24,28,27,27],
      ["Lương theo kỳ = lương cả tháng × phút chuẩn trong thời gian làm việc ÷ phút chuẩn cả tháng. Bao gồm ngày nghỉ việc; đơn giá vượt giờ theo kỳ lương. / 재직기간 기본급은 퇴사일을 포함한 재직기간 기준시간 비율로 계산하며, 초과 시급은 해당 급여월의 적용 단가를 표시합니다. 원본 확정금액은 변경하지 않습니다. / Giữ nguyên số tiền đã chốt."]);
    const selectedPayments=selectedRows.filter(row=>kind!=="parttime"||row.parttime).map(row=>({...row,payments:row.payments.filter(item=>inRange(item.payment.paid_on)&&(!["cash","bank"].includes(kind)||item.payment.method===kind))}));
    const payments=()=>sheet(kind==="cash"?"Tiền mặt":kind==="bank"?"Chuyển khoản":kind==="parttime"?"Bán thời gian":"Thanh toán",title+" · Thanh toán / 지급내역",headings.payment,paymentBody(data,selectedPayments),[40,14,26,16,23,23,22,20,22,40,55,18,30,55,30,32],[data.fromDate?"Theo ngày trả thực tế / 실제 지급일 기준":"Theo kỳ lương; ngày trả có thể khác tháng / 급여 대상월 기준, 실제 지급일 별도"]);
    const outstanding=()=>sheet("Còn phải trả",title+" · Còn phải trả / 미지급",headings.outstanding,rows.filter(row=>row.run?row.outstanding!==0:row.payments.length).map(row=>[row.device_user_id,row.name,row.month,row.approved,row.paid,row.outstanding,row.status]),[14,26,16,22,22,22,30],rows.some(row=>!row.run&&row.payments.length)?[draftNote]:[]);
    let sheets;
    if(kind==="ledger")sheets=[ledger(),...(prorationRows.length?[proration()]:[])];
    else if(kind==="attendance")sheets=[attendance(),...(monthlyRows.length?[monthly()]:[]),...(prorationRows.length?[proration()]:[])];
    else if(["cash","bank","parttime"].includes(kind))sheets=[payments()];
    else if(kind==="outstanding")sheets=[outstanding()];
    else {
      const identities=sheet("Định danh thuế",title+" · Thông tin định danh / 세무 신고 식별정보",["ID nhân viên / 직원 ID","Nhân viên / 직원","Số định danh (CCCD/CMND) / 신분증 번호(주민등록번호/CCCD)","Mã số thuế / 세금코드"],rows.map(row=>{const identity=taxIdentity(data,row.employee_id);return [row.device_user_id,row.name,identity.national_id,identity.tax_id];}),[18,30,60,40],["Chỉ kèm hồ sơ lương nộp thuế / 세무 제출용 급여자료에만 포함"]);
      const employees=sheet("Nhân viên",title+" · Nhân viên / 직원정보",["ID","Nhân viên / 직원","Loại / 고용형태","Điện thoại / 연락처","Ngày vào / 입사일","Ngày nghỉ / 퇴사일","Tình trạng / 재직상태","Cách trả / 지급방법","Hồ sơ thuế / 세무정보"],rows.map(row=>[row.device_user_id,row.name,row.parttime?"Bán thời gian / 파트타임":"Toàn thời gian / 정규직",text(row.employee.phone),dateCell(row.employee.hire_date),dateCell(row.employee.termination_date),text(row.employee.employment_status||(row.employee.active!==false?"Đang làm / 재직":"Ngừng làm / 비활성")),text(row.employee.payment_method),text(row.employee.tax_reference||row.employee.tax_id_masked||"Xác minh riêng / 별도 확인")]),[14,26,30,25,23,23,27,24,50]);
      const legal=sheet("Khoản lương",title+" · Chi tiết tiền lương / 급여 세부항목",["Nhân viên / 직원","Ngày / 일자","Loại ngày / 구분","Mã / 항목코드","Khoản / 항목","Phút / 분","Đơn giá / 단가","Hệ số / 배율","VND","Phiên bản / 계산 버전","Nguồn / 기준"],rows.flatMap(row=>list(row.snapshot.wageBreakdown).map(item=>[row.name,dateCell(item.date),text(item.dayType),text(item.code),text(item.label),item.minutes==null?null:number(item.minutes,"item minutes"),item.rate==null?null:number(item.rate,"item rate"),item.multiplier==null?null:number(item.multiplier,"item multiplier"),number(item.amount,"item amount"),text(row.snapshot.calculationVersion),row.run?"Bản đã chốt / 확정 당시":"Dự tính · Chưa chốt / 초안 · 미확정"])),[26,23,22,24,45,18,20,18,22,23,30],["Phân biệt bản đã chốt và dự tính; kế toán kiểm tra trước khi khai / 확정과 미확정 초안을 구분하며 신고 전 세무 검토"]);
      const corrections=sheet("Điều chỉnh",title+" · Điều chỉnh và hoàn tác / 정정·취소",["Nhân viên / 직원","Loại / 구분","Mã gốc / 원기록 ID","Ngày ghi / 기록일","VND (+/-)","Lý do / 사유","Người ghi / 담당자"],rows.flatMap(row=>[
        ...row.adjustments.map(item=>[row.name,"Điều chỉnh lương / 급여 정정",row.run.id,dateCell(item.created_at),number(item.amount,"adjustment"),text(item.reason),text(item.created_by)]),
        ...row.payments.flatMap(item=>item.reversals.map(reversal=>[row.name,"Hoàn tác trả / 지급 취소",item.payment.id,dateCell(reversal.created_at),-item.paid,text(reversal.reason),text(reversal.created_by)]))]),[26,30,40,24,22,65,40]);
      const evidence=sheet("Chứng từ",title+" · Chứng từ và xác nhận / 증빙·수령확인",["Nhân viên / 직원","Mã trả / 지급 ID","Loại / 증빙종류","Tên tệp / 파일명","Người ký / 서명자","Đã nhận lúc / 수령확인 시각","Thời gian / 저장시각","Bytes","Vị trí nội bộ / 내부 저장위치","Tình trạng trả / 지급상태"],rows.flatMap(row=>row.payments.flatMap(item=>item.evidence.map(file=>[row.name,item.payment.id,text(file.evidence_type),text(file.filename),text(file.signed_name),dateCell(file.acknowledged_at),dateCell(file.created_at),amount(file.byte_size,"attachment bytes"),text(file.storage_path),item.reversed?"Đã hoàn tác / 지급 취소":"Có hiệu lực / 유효"]))),[26,40,25,45,30,24,24,18,70,27],["Tệp riêng tư: tải từ trang quản trị, không công khai URL / 비공개 파일은 관리자 페이지에서 내려받기"]);
      const reviews=sheet("Cần kiểm tra",title+" · Kế toán kiểm tra / 세무 검토",["Nhân viên / 직원","Mã / 코드","Nội dung / 확인 사항","Tham chiếu / 관련 ID"],model.warnings.map(warning=>[warning.name,warning.code,warning.message,warning.reference]),[26,30,95,40]);
      const comparison=sheet("So sánh tháng",title+" · So sánh kỳ trước / 전월 비교",["Nhân viên / 직원","Kỳ trước / 전월","Lương kỳ trước / 전월 확정","Kỳ này / 당월","Lương kỳ này / 당월 확정","Chênh lệch / 차이","Đã trả kỳ trước / 전월 순지급","Đã trả kỳ này / 당월 순지급"],model.comparison.map(row=>[row.name,row.previousMonth,row.previousApproved,data.month,row.currentApproved,row.difference,row.previousPaid,row.currentPaid]),[26,18,25,18,25,22,29,29]);
      const cover=sheet("Hồ sơ lương",title+" · Hồ sơ gửi kế toán / 세무대리인 전달자료",["Chỉ tiêu / 항목","Giá trị / 값"],[["Kỳ lương / 급여 대상월",data.month],["Lương đã duyệt, gồm điều chỉnh / 정정 포함 확정급여",model.totals.approved],["Đã thanh toán ròng / 취소 반영 순지급",model.totals.paid],["Còn phải trả / 미지급",model.totals.outstanding],["Nhân viên chưa chốt / 미확정 직원",model.totals.unfinalized],["Mục cần kiểm tra / 검토 사항",model.warnings.length],["Cơ sở / 기준","Kỳ lương; ngày trả thực tế được ghi riêng / 급여 대상월, 실제 지급일 별도"],["Tránh ghi trùng / 중복 계상 방지","Không cộng lương và tiền đã trả thành chi phí. Không tự ghi vào chi phí nhà hàng. / 급여와 지급액을 비용으로 합산하지 않으며 식당 지출에 자동 전기하지 않습니다."],["Kế toán xác nhận / 세무 검토","Xác minh thuế TNCN, bảo hiểm, hợp đồng và chứng từ trước khi khai / 신고 전 개인소득세·보험·계약·증빙 확인"]],[75,105]);
      if(model.totals.unfinalized){
        cover.rows.push([cell("Tạm trả chưa chốt / 미확정 급여의 순지급액"),cell(model.totals.unfinalizedPaid)],[cell("Chưa chốt / 미확정 자료"),cell(draftNote,"wrapped")]);
        cover.autoFilterRange=`A2:B${cover.rows.length}`;
      }
      sheets=[cover,ledger(),employees,identities,attendance(),...(monthlyRows.length?[monthly()]:[]),...(prorationRows.length?[proration()]:[]),payments(),outstanding(),legal,corrections,evidence,reviews,comparison];
    }
    return {filename:`HANA_${names[kind]}_${scope}${data.employeeId?"_Nhan_vien":""}.xlsx`,sheets};
  }
  const htmlEscape=(value)=>text(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#039;");
  function printValue(value) {
    if(value instanceof Date) {
      const pad=part=>String(part).padStart(2,"0");
      return `${value.getFullYear()}-${pad(value.getMonth()+1)}-${pad(value.getDate())}${value.getHours()||value.getMinutes()?` ${pad(value.getHours())}:${pad(value.getMinutes())}`:""}`;
    }
    if(typeof value==="number")return new Intl.NumberFormat("vi-VN",{maximumFractionDigits:4}).format(value);
    return text(value);
  }
  function buildPayrollPrintHtml(options) {
    if(options.kind==="ledger")return buildLedgerPrintHtml(options);
    const workbook=buildPayrollWorkbook(options);
    const sections=workbook.sheets.flatMap(sheet=>{
      const raw=sheet.rows.map(row=>row.map(item=>item&&typeof item==="object"&&"value"in item?item.value:item));
      const headerIndex=sheet.freezeRows-1;
      const headers=raw[headerIndex]||[];
      const notes=raw.slice(1,headerIndex).map(row=>`<p class="note">${row.map(value=>htmlEscape(printValue(value))).join(" · ")}</p>`).join("");
      const body=raw.slice(sheet.freezeRows);
      // Repeat the employee identifiers when the ledger needs more than one
      // landscape page, instead of shrinking 23 columns into unreadable text.
      const parts=[];
      if(headers.length>16){for(let start=2;start<headers.length;start+=11)parts.push([0,1,...Array.from({length:Math.min(11,headers.length-start)},(_,i)=>start+i)]);}
      else parts.push(headers.map((_,index)=>index));
      return parts.map((indices,part)=>`<section class="report"><header><p class="brand">CÔNG TY TNHH DGV · HANA</p><h1>${htmlEscape(raw[0]?.[0]||sheet.name)}${parts.length>1?` · ${part+1}/${parts.length}`:""}</h1>${notes}</header><table class="${indices.length>10?"wide":""}"><thead><tr>${indices.map(index=>`<th scope="col">${htmlEscape(printValue(headers[index]))}</th>`).join("")}</tr></thead><tbody>${body.length?body.map(row=>`<tr>${indices.map(index=>`<td${typeof row[index]==="number"?' class="number"':""}>${htmlEscape(printValue(row[index]))}</td>`).join("")}</tr>`).join(""):`<tr><td colspan="${indices.length}">Không có dữ liệu / 해당 자료 없음</td></tr>`}</tbody></table><footer>Hồ sơ lương nội bộ — kế toán xác nhận trước khi khai / 급여 내부자료 · 신고 전 세무대리인 확인</footer></section>`);
    }).join("");
    return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'"><title>${htmlEscape(workbook.filename.replace(/\.xlsx$/,""))}</title><style>
      @page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}body{margin:0;color:#171717;background:#eaeaea;font-family:Arial,"Malgun Gothic",sans-serif;font-size:10pt}.report{background:white;max-width:277mm;margin:8mm auto;padding:8mm;border:1px solid #333;break-after:page}.report:last-child{break-after:auto}.brand{font-size:10pt;font-weight:bold;margin:0 0 4mm}h1{font-size:15pt;margin:0 0 5mm;overflow-wrap:anywhere}.note{font-size:9pt;line-height:1.45;margin:2mm 0}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:9pt;margin-top:4mm}table.wide{font-size:8pt}th,td{border:1px solid #555;padding:2mm 1.5mm;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#eee;font-weight:bold}td.number{text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:normal}thead{display:table-header-group}tr{break-inside:avoid}footer{font-size:8pt;margin-top:4mm;line-height:1.5}@media print{body{background:white}.report{max-width:none;margin:0;padding:0;border:0}.report+ .report{break-before:page}th{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
    </style></head><body>${sections}</body></html>`;
  }
  // A payment occupies its own row so its date, amount and signature cannot be
  // confused with another instalment. Monthly values appear only on the first payment row.
  function buildLedgerPrintHtml(options) {
    const data=inputs(options),model=summarizePayroll(data);
    const receipt=root.DGV_PAYROLL_RECEIPTS;
    if(!receipt)throw new Error("서명 출력 모듈을 다시 불러오세요. / Tai lai trang.");
    const ids=new Set(model.rows.flatMap(row=>row.payments.map(item=>item.payment.id)));
    const receipts=receipt.buildModel({...data,payments:data.payments.filter(payment=>ids.has(payment.id)),fromDate:"1900-01-01",toDate:"9999-12-31",signatureImages:options.signatureImages});
    const byPayment=new Map(receipts.rows.map(row=>[row.paymentId,row]));
    const money=value=>value==null?"":htmlEscape(printValue(value));
    const duration=value=>value==null?"":`${Math.floor(number(value,"work minutes")/60)}시간 ${number(value,"work minutes")%60}분`;
    const hourly=row=>{
      if(row.snapshot.settlementMode==="monthly_net")return row.snapshot.monthlyExtraHourlyRate==null?"월급제 / Luong thang":money(displayedRate(row.snapshot.monthlyExtraHourlyRate))+"<small>월 정산시급 / Don gia quy doi</small>";
      const storedRates=list(row.snapshot.hourlyRates);
      const rates=[...new Set((storedRates.length?storedRates:row.snapshot.hourlyRate!=null?[row.snapshot.hourlyRate]:list(row.snapshot.daily).filter(day=>day.payType==="hourly"&&day.rate!=null).map(day=>day.rate)).map(rate=>number(rate,"hourly rate")))];
      return rates.length?rates.map(money).join(" / ")+(rates.length>1?"<small>복수 단가 / Nhieu don gia</small>":""):"";
    };
    const signature=row=>!row?"":row.signatures.map(file=>{
      if(file.imageStatus!=="loaded")throw new Error("저장된 서명을 불러오지 못했습니다. 다시 시도하세요. / Khong tai du chu ky.");
      return `<figure><img src="${file.imageDataUrl}" alt="지급 건 서명 / Chu ky" /><figcaption>${htmlEscape(file.signedName)}<br>${htmlEscape(file.acknowledgedDisplay)}</figcaption></figure>`;
    }).join("");
    const rows=model.rows.flatMap(row=>{
      const active=row.payments.filter(item=>!item.reversed).sort((a,b)=>a.payment.paid_on.localeCompare(b.payment.paid_on)||a.payment.id.localeCompare(b.payment.id));
      return (active.length?active:[null]).map((item,index)=>{
        const payment=item?.payment,proof=payment?byPayment.get(payment.id):null;
        if(payment&&!proof)throw new Error("지급 건의 서명 연결을 확인하세요. / Kiem tra khoan tra.");
        const paidDate=payment?.paid_on?validateDate(payment.paid_on):null;
        const dateLabel=paidDate?`${Number(paidDate.slice(5,7))}월 ${Number(paidDate.slice(8,10))}일`:"";
        const identity=taxIdentity(data,row.employee_id);
        const notes=[payment?.note,row.snapshot.adjustmentNote, ...row.adjustments.map(adjustment=>adjustment.reason)].filter(Boolean);
        const minutes=row.snapshot.settlementMode==="monthly_net"?row.snapshot.monthlyActualMinutes??row.snapshot.minutes:row.snapshot.settlementMode==="hourly_actual"?row.snapshot.hourlyActualMinutes??row.snapshot.minutes:row.snapshot.minutes;
        return `<tr data-payment-id="${htmlEscape(payment?.id||"")}"><td>${htmlEscape(row.name)}</td><td>${htmlEscape(identity?.national_id||"")}</td><td>${htmlEscape(row.employee.phone||"")}</td><td>${dateLabel}${paidDate?`<small>${paidDate}</small>`:""}</td><td>${index===0?duration(minutes):""}</td><td class="number">${index===0?hourly(row):""}</td><td class="number">${index===0?money(row.approved):""}${index===0&&row.approved==null?"<small>미확정 / Chua chot</small>":""}</td><td class="number">${money(item?.net??0)}</td><td class="signature">${signature(proof)}</td><td>${htmlEscape(row.status)}${item?.isAdvance?"<small>선지급 / Tam tra</small>":""}</td><td>${notes.map(htmlEscape).join("<br>")}</td></tr>`;
      });
    }).join("");
    const labels=["직원 이름|Nhan vien","신분증번호|CCCD / CMND","전화번호|Dien thoai","지급일|Ngay tra","근무시간|Gio lam","시간당 금액|VND / gio","월급여|Luong thang","지급액|So tien tra","서명|Chu ky","상태|Trang thai","비고|Ghi chu"];
    return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><title>HANA 급여대장 ${htmlEscape(data.month)}</title><style>
      @page{size:A4 landscape;margin:9mm}*{box-sizing:border-box}body{margin:0;color:#171717;font:9pt Arial,"Malgun Gothic",sans-serif}h1{font-size:17pt;margin:3mm 0}.brand{font-weight:bold}.note{font-size:8pt;line-height:1.5;margin:2mm 0}table{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:4mm}th,td{border:1px solid #666;padding:2mm 1.3mm;text-align:left;vertical-align:middle;overflow-wrap:anywhere;line-height:1.4}th{background:#eee;font-size:9pt}small,figcaption{display:block;font-size:7pt;line-height:1.35;margin-top:1mm}td.number{text-align:right;font-variant-numeric:tabular-nums}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}.signature{height:22mm}figure{margin:0}figure img{display:block;width:100%;height:13mm;object-fit:contain}figcaption{overflow-wrap:anywhere}footer{font-size:8pt;margin-top:4mm}@media print{th{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
      </style></head><body><header><p class="brand">CONG TY TNHH DGV · HANA</p><h1>급여대장 / Bang luong</h1><p class="note">급여 기준월 / Ky luong: ${htmlEscape(data.month)} · 금액 / Don vi: VND</p><p class="note">분할 지급은 지급 건별로 표시합니다. 근무시간·시간당 금액·월급여는 직원의 첫 지급 행에 한 번만 표시합니다.<br>Moi khoan tra mot dong. Gio lam, don gia va luong thang chi hien thi o dong dau cua moi nhan vien. 미확정 월급여와 지급일이 없는 칸은 비워 둡니다.</p></header><table class="ledger-print"><colgroup>${[11,10,9,8,8,8,9,9,12,8,8].map(width=>`<col style="width:${width}%">`).join("")}</colgroup><thead><tr>${labels.map(label=>`<th>${label.split("|")[0]}<small>${label.split("|")[1]}</small></th>`).join("")}</tr></thead><tbody>${rows||'<tr><td colspan="11">해당 자료 없음 / Khong co du lieu</td></tr>'}</tbody></table><footer>직원 ${model.rows.length}명 · 실제 지급 합계 / Tong da tra: ${money(model.totals.paid)} VND · 월급여는 조정 반영 확정급여입니다. 시간당 금액은 저장된 월 환산 시급 또는 실제 시간급 단가이며, 여러 단가는 / 로 구분합니다.</footer></body></html>`;
  }
  root.DGV_PAYROLL_TAX=Object.freeze({KINDS,buildPayrollWorkbook,buildPayrollPrintHtml,summarizePayroll});
})(typeof globalThis!=="undefined"?globalThis:window);
