import assert from'node:assert/strict';import fs from'node:fs/promises';import vm from'node:vm';
const c={};for(const file of ['core','rules','conversions'])vm.runInNewContext(await fs.readFile(`assets/payroll-${file}.js`,'utf8'),c);
const employee={id:'e',name:'Synthetic',device_user_id:'1',hire_date:'2026-11-03',employment_type:'full_time',active:true,employment_status:'active'};
const hourly={id:'h',employee_id:'e',effective_from:'2026-11-01',pay_type:'hourly',rate:25000,shift_start:'10:00',shift_end:'20:00',break_start:'00:00',break_end:'00:00',weekly_rest_day:0,monthly_settlement:'statutory'};
const monthly={...hourly,id:'m',effective_from:'2026-11-13',pay_type:'monthly',rate:7000000,monthly_settlement:'monthly_net'};
const conversion={employee_id:'e',effective_from:'2026-11-13',employment_type:'full_time',prior_employment_type:'part_time',prior_salary_amount:1700000};
const input={month:'2026-11',today:'2026-12-01',employees:[employee],terms:[hourly,monthly],records:[],days:[],conversions:[conversion]};
function calculate(i){const data=structuredClone(i),employees=c.DGV_PAYROLL_CONVERSIONS.historicalEmployees(data.employees,data.conversions,data.month);data.days=c.DGV_PAYROLL_RULES.buildEffectiveDays({...data,employees});let rows=c.DGV_PAYROLL_CORE.summarizeMonth({...data,employees});rows=c.DGV_PAYROLL_RULES.extendSummaries({...data,employees,baseSummaries:rows});return c.DGV_PAYROLL_CONVERSIONS.extendSummaries({...data,baseSummaries:rows})[0];}
const saved=JSON.stringify(input),result=calculate(input);assert.equal(result.baseAmount,5900000);assert.equal(result.baseAmount-1700000,4200000);assert.equal(result.monthlyExtraAmount,0);assert.equal(result.conversionSegments[0].baseAmount,1700000);assert.equal(result.conversionSegments[1].baseAmount,4200000);assert.equal(JSON.stringify(input),saved);
const reverse={employee_id:'e',effective_from:'2026-11-20',employment_type:'part_time',prior_employment_type:'full_time',prior_salary_amount:null};
const part={...hourly,id:'p',effective_from:'2026-11-20',rate:30000};
const backwards={...input,employees:[{...employee,employment_type:'part_time'}],terms:[hourly,monthly,part],conversions:[conversion,reverse],records:[{employee_id:'e',occurred_at:'2026-11-20T10:00:00',punch_type:'in'},{employee_id:'e',occurred_at:'2026-11-20T14:00:00',punch_type:'out'}]};
const reversed=calculate(backwards);assert.equal(reversed.conversionSegments.length,3);assert.equal(reversed.conversionSegments[2].baseAmount,120000);assert.equal(reversed.conversionSegments[1].baseAmount,1633333);assert.equal(reversed.baseAmount,3453333);
const auto=calculate({...input,conversions:[{...conversion,prior_salary_amount:null}],records:[{employee_id:'e',occurred_at:'2026-11-03T10:00:00',punch_type:'in'},{employee_id:'e',occurred_at:'2026-11-03T14:00:00',punch_type:'out'}]});assert.equal(auto.conversionSegments[0].baseAmount,100000);assert.equal(auto.baseAmount,4300000);
const historic=c.DGV_PAYROLL_CONVERSIONS.historicalEmployees([employee],[conversion],'2026-10');assert.equal(historic[0].employment_type,'part_time');assert.equal(employee.employment_type,'full_time');
const legacyMonthlyTerm={...monthly,effective_from:'2026-11-01'};
const mixedCalendar=c.DGV_PAYROLL_RULES.buildEffectiveDays({...input,terms:[legacyMonthlyTerm]});
assert.equal(mixedCalendar.find(day=>day.work_date==='2026-11-08').day_type,'rest','the historical part-time portion preserves the weekly-rest default for a legacy monthly term');
assert.equal(mixedCalendar.find(day=>day.work_date==='2026-11-15').day_type,'work','the later full-time portion uses flexible rest');
const reverseCalendar=c.DGV_PAYROLL_RULES.buildEffectiveDays({...backwards,terms:[legacyMonthlyTerm]});
assert.equal(reverseCalendar.find(day=>day.work_date==='2026-11-15').day_type,'work','currently part-time employees retain the flexible calendar for their earlier full-time portion');
assert.equal(reverseCalendar.find(day=>day.work_date==='2026-11-22').day_type,'rest','the later legacy part-time portion returns to its former calendar');
const early=calculate({...input,today:'2026-11-13'});assert.equal(early.baseAmount,5900000);assert.ok(early.unresolved>0);assert.equal(early.monthlyPendingDays,18);
const begin=calculate({...input,employees:[{...employee,hire_date:'2026-11-01'}],terms:[{...monthly,effective_from:'2026-11-01'}],conversions:[{...conversion,effective_from:'2026-11-01',prior_salary_amount:0}]});assert.equal(begin.baseAmount,7000000);assert.equal(begin.conversionSegments.length,1);
const next=calculate({...input,month:'2026-12',today:'2027-01-01'});assert.equal(next.settlementMode,'monthly_net');assert.equal(next.baseAmount,7000000);
assert.equal(result.wageBreakdown.filter(r=>r.category==='base').reduce((n,r)=>n+r.amount,0),result.baseAmount);

const records=[];
for(let date=13;date<=30;date++){
  const day='2026-11-'+String(date).padStart(2,'0');
  records.push({employee_id:'e',occurred_at:day+'T10:00:00',punch_type:'in'});
  records.push({employee_id:'e',occurred_at:day+(date===13?'T19:25:00':'T18:40:00'),punch_type:'out'});
}
const fixed=calculate({...input,records});
const fixedSegment=fixed.conversionSegments[1];
assert.equal(fixedSegment.minutes-fixedSegment.plannedMinutes,45);
assert.equal(fixedSegment.extraHourlyRate,30000);
assert.equal(fixedSegment.baseAmount,4200000);
assert.equal(fixedSegment.plannedMinutes,9360);
assert.equal(fixedSegment.fullMonthPlannedMinutes,15600);
assert.equal(fixedSegment.extraPaidMinutes,30);
assert.equal(fixedSegment.extraAmount,15000);
assert.equal(fixed.monthlyExtraPaidMinutes,30);
assert.equal(fixed.monthlyExtraAmount,15000);
assert.equal(fixed.conversionSegments[0].extraHourlyRate,undefined);
assert.equal(fixed.wageBreakdown.find(row=>row.code==='employment_segment_extra').amount,15000);

const separateTerms=calculate({
  ...input,
  terms:[hourly,monthly,{...monthly,id:'m2',effective_from:'2026-11-20',rate:8000000}],
  records:records.map(row=>{
    if(row.occurred_at==='2026-11-13T19:25:00'||row.occurred_at==='2026-11-20T18:40:00'){
      return {...row,occurred_at:row.occurred_at.slice(0,10)+'T18:50:00'};
    }
    return row;
  }),
});
const fullTimeSegments=separateTerms.conversionSegments.filter(segment=>segment.type==='full_time');
assert.equal(fullTimeSegments.length,2);
assert.deepEqual(Array.from(fullTimeSegments,segment=>segment.minutes-segment.plannedMinutes),[10,10]);
assert.equal(fullTimeSegments.reduce((sum,segment)=>sum+segment.extraPaidMinutes,0),30);
assert.equal(separateTerms.monthlyExtraPaidMinutes,30);
assert.equal(separateTerms.monthlyExtraAmount,15000,"the month's overtime crosses the threshold across two full-time segments");

const hourlyAcrossSegments=calculate({
  ...backwards,
  conversions:[{...conversion,prior_salary_amount:null},reverse],
  records:['2026-11-03','2026-11-20'].flatMap(date=>[
    {employee_id:'e',occurred_at:date+'T10:00:00',punch_type:'in'},
    {employee_id:'e',occurred_at:date+'T10:10:00',punch_type:'out'},
  ]),
});
const hourlySegments=hourlyAcrossSegments.conversionSegments.filter(segment=>segment.kind==='hourly');
assert.deepEqual(Array.from(hourlySegments,segment=>segment.minutes),[10,10]);
assert.equal(hourlyAcrossSegments.hourlyPaidMinutes,30);
assert.deepEqual(Array.from(hourlySegments,segment=>segment.baseAmount),[6250,7500],
  "both hourly segments share one 30-minute allocation across separate contracts");

const dayMark = (day, day_type) => ({ employee_id: 'e', work_date: `2026-11-${day}`, day_type, reason: 'Synthetic agreed schedule' });
const markedDays = [
  dayMark('04', 'unpaid_leave'), dayMark('05', 'rest'), // Agreed pre-conversion pay.
  dayMark('13', 'paid_leave'), dayMark('14', 'rest'), // The latter is worked.
  dayMark('16', 'unpaid_leave'), dayMark('17', 'rest'),
  dayMark('18', 'unpaid_leave'), dayMark('19', 'rest'),
  dayMark('21', 'unpaid_leave'), // This date has an unresolved punch.
  dayMark('23', 'holiday'),
];
const closedShift = day => ['10:00:00', '18:00:00'].map((time, index) => ({
  employee_id: 'e', occurred_at: `2026-11-${day}T${time}`, punch_type: index ? 'out' : 'in',
}));
const markedRecords = [
  ...['14', '22', '24', '25', '26', '27', '28', '29', '30'].flatMap(closedShift),
  { employee_id: 'e', occurred_at: '2026-11-21T10:00:00', punch_type: 'in' },
];
const leaveInput = {
  ...input,
  terms: [hourly, monthly, { ...monthly, id: 'm2', effective_from: '2026-11-20', rate: 8000000, shift_end: '18:00' }],
  days: markedDays,
  records: markedRecords,
};
const leaveMonth = calculate(leaveInput);
const deduction = leaveMonth.unpaidRestDeduction;
assert.deepEqual(Array.from(deduction.countedDates), ['2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20']);
assert.deepEqual(Array.from(deduction.dates), ['2026-11-19', '2026-11-20'], 'marked and unmarked days share the first four across full-time contracts');
assert.deepEqual(Array.from(deduction.basis, item => item.scheduledMinutes), [600, 480]);
assert.deepEqual(Array.from(deduction.basis, item => item.monthlySalary), [7000000, 8000000], 'each charged date uses its own effective contract');
assert.deepEqual(Array.from(deduction.basis, item => item.fullMonthPlannedMinutes), [15600, 12480], 'the full-month standard is 26 days irrespective of marked dates');
assert.equal(deduction.amount, 576923);
assert.equal(leaveMonth.conversionSegments[0].kind, 'agreed');
assert.equal(leaveMonth.conversionSegments[0].baseAmount, 1700000);
assert.equal(leaveMonth.conversionSegments[0].unpaidRestDeductionDates, undefined);
assert.deepEqual(Array.from(leaveMonth.conversionSegments[1].unpaidRestDeductionDates), ['2026-11-19']);
assert.deepEqual(Array.from(leaveMonth.conversionSegments[2].unpaidRestDeductionDates), ['2026-11-20']);
assert.equal(leaveMonth.baseAmount, leaveMonth.conversionSegments.reduce((sum, segment) => sum + segment.baseAmount, 0), 'store the deduction separately from base wages');
const noMarks = calculate({ ...leaveInput, days: [] });
assert.equal(leaveMonth.baseAmount, noMarks.baseAmount, 'day marks do not change the base prorated standard');
assert.equal(leaveMonth.monthlyExtraAmount, noMarks.monthlyExtraAmount, 'day marks do not change the overtime threshold');
const openMonth = calculate({ ...leaveInput, today: '2026-11-20', records: markedRecords.filter(record => record.occurred_at < '2026-11-20') });
assert.equal(openMonth.unpaidRestDeduction.amount, 269231, 'the payroll day in progress is not yet chargeable');
assert.deepEqual(Array.from(openMonth.unpaidRestDeduction.countedDates), ['2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19']);

const overnight = calculate({
  ...leaveInput,
  days: [...markedDays.filter(day => day.work_date !== '2026-11-13'), dayMark('13', 'unpaid_leave')],
  records: [
    ...markedRecords,
    { employee_id: 'e', occurred_at: '2026-11-12T22:00:00', punch_type: 'in' },
    { employee_id: 'e', occurred_at: '2026-11-13T02:00:00', punch_type: 'out' },
  ],
});
assert.deepEqual(Array.from(overnight.unpaidRestDeduction.dates), ['2026-11-19', '2026-11-20'], 'work reaching the marked day from the prior segment prevents charging it');

const acrossMonth = calculate({
  ...input,
  employees: [{ ...employee, hire_date: '2026-10-28' }],
  terms: [{ ...hourly, effective_from: '2026-10-01' }, { ...monthly, effective_from: '2026-11-01' }],
  conversions: [{ ...conversion, effective_from: '2026-11-01' }],
  days: ['01', '02', '03', '04', '05', '06'].map(day => dayMark(day, 'rest')),
  records: [
    ...Array.from({ length: 24 }, (_, index) => String(index + 7).padStart(2, '0')).flatMap(closedShift),
    { employee_id: 'e', occurred_at: '2026-10-31T22:00:00', punch_type: 'in' },
    { employee_id: 'e', occurred_at: '2026-11-01T02:00:00', punch_type: 'out' },
  ],
});
assert.deepEqual(Array.from(acrossMonth.unpaidRestDeduction.dates), ['2026-11-06'], 'work starting in the previous month also prevents counting the first marked day');

const legacyConversion = calculate({
  ...input,
  month: '2026-10',
  employees: [{ ...employee, hire_date: '2026-10-03' }],
  terms: [{ ...hourly, effective_from: '2026-10-01' }, { ...monthly, effective_from: '2026-10-13' }],
  conversions: [{ ...conversion, effective_from: '2026-10-13' }],
  days: [{ ...dayMark('14', 'rest'), work_date: '2026-10-14' }],
});
assert.equal(legacyConversion.unpaidRestDeduction, undefined);
assert.equal(legacyConversion.conversionSegments[1].fullMonthPlannedMinutes, 15600);
assert.equal(legacyConversion.conversionSegments[1].plannedMinutes, 9600);
assert.equal(legacyConversion.conversionSegments[1].baseAmount, 4307692);

console.log('Employment conversion calculation: agreed probation, hourly and monthly pay, flexible rest and overtime standards, prior-month policy and period totals passed.');
