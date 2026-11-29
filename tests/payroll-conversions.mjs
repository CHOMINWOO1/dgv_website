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
const reversed=calculate(backwards);assert.equal(reversed.conversionSegments.length,3);assert.equal(reversed.conversionSegments[2].baseAmount,120000);assert.equal(reversed.conversionSegments[1].baseAmount,1680000);assert.equal(reversed.baseAmount,3500000);
const auto=calculate({...input,conversions:[{...conversion,prior_salary_amount:null}],records:[{employee_id:'e',occurred_at:'2026-11-03T10:00:00',punch_type:'in'},{employee_id:'e',occurred_at:'2026-11-03T14:00:00',punch_type:'out'}]});assert.equal(auto.conversionSegments[0].baseAmount,100000);assert.equal(auto.baseAmount,4300000);
const historic=c.DGV_PAYROLL_CONVERSIONS.historicalEmployees([employee],[conversion],'2026-10');assert.equal(historic[0].employment_type,'part_time');assert.equal(employee.employment_type,'full_time');
const early=calculate({...input,today:'2026-11-13'});assert.equal(early.baseAmount,5900000);assert.ok(early.unresolved>0);assert.equal(early.monthlyPendingDays,15);
const begin=calculate({...input,employees:[{...employee,hire_date:'2026-11-01'}],terms:[{...monthly,effective_from:'2026-11-01'}],conversions:[{...conversion,effective_from:'2026-11-01',prior_salary_amount:0}]});assert.equal(begin.baseAmount,7000000);assert.equal(begin.conversionSegments.length,1);
const next=calculate({...input,month:'2026-12',today:'2027-01-01'});assert.equal(next.settlementMode,'monthly_net');assert.equal(next.baseAmount,7000000);
assert.equal(result.wageBreakdown.filter(r=>r.category==='base').reduce((n,r)=>n+r.amount,0),result.baseAmount);

const records=[];
for(let date=13;date<=30;date++){
  const day='2026-11-'+String(date).padStart(2,'0');
  if(new Date(day+'T00:00:00Z').getUTCDay()===0)continue;
  records.push({employee_id:'e',occurred_at:day+'T10:00:00',punch_type:'in'});
  records.push({employee_id:'e',occurred_at:day+(date===13?'T20:45:00':'T20:00:00'),punch_type:'out'});
}
const fixed=calculate({...input,records});
const fixedSegment=fixed.conversionSegments[1];
assert.equal(fixedSegment.minutes-fixedSegment.plannedMinutes,45);
assert.equal(fixedSegment.extraHourlyRate,30000);
assert.equal(fixedSegment.baseAmount,4200000);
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
    if(row.occurred_at==='2026-11-13T20:45:00'||row.occurred_at==='2026-11-20T20:00:00'){
      return {...row,occurred_at:row.occurred_at.slice(0,10)+'T20:10:00'};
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

console.log('Employment conversion calculation: agreed probation, automatic hourly, both directions, repeated changes, historical type, first-day conversion, future pending, no mutation and period totals passed.');
