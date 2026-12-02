export function installMock(initialRole) {
  const a = "00000000-0000-4000-8000-000000000001";
  const b = "00000000-0000-4000-8000-000000000002";
  const state = window.__payrollTest = {
    role: initialRole, calls: [], rpcs: [], failRead: false, sensitive:{}, uploads:[], storageReads:[], storageObjects:{}, authSubscribers:[],
    db: {
      payroll_employees: [{ id: a, device_user_id: "2", name: "Test A", active: true }, { id: b, device_user_id: "9", name: "Test B", active: true }],
      payroll_terms: [a, b].map((employee_id, i) => ({ id: `term-${i}`, employee_id, effective_from: "2026-06-01", pay_type: "hourly", rate: 30000, shift_start: "10:00:00", shift_end: "20:00:00", break_start: "13:00:00", break_end: "15:00:00" })),
      payroll_attendance_raw: [a,b].flatMap((employee_id, i) => ["10:00:00", "20:00:00"].map((time, j) => ({id:`record-${i}-${j}`, employee_id, occurred_at:`2026-10-01T${time}`, device_id:"1"}))),
      payroll_days: [], payroll_runs: [], payroll_payments: [], payroll_imports: [], payroll_audit: [], payroll_revision: [{id:1,version:1}],
      payroll_rule_versions:[],payroll_reviews:[],payroll_run_adjustments:[],payroll_payment_reversals:[],payroll_attachments:[]
    }
  };
  const settlementRequests = new Map();
  function stableData(value) {
    if (Array.isArray(value)) return value.map(stableData);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableData(value[key])]));
    }
    return value;
  }
  const stableJson = value => JSON.stringify(stableData(value));
  function matchingReview(args,reason) {
    const snapshot=stableJson(args.p_snapshot);
    return state.db.payroll_reviews.find(row=>row.employee_id===args.p_employee_id&&row.month===args.p_month&&row.source_revision===args.p_expected_revision&&row.reason===reason&&stableJson(row.snapshot)===snapshot);
  }
  function boundPayments() {
    return state.db.payroll_payments.map(payment => {
      const run = state.db.payroll_runs.find(row => row.id === payment.run_id);
      return { ...payment, employee_id: payment.employee_id ?? run?.employee_id,
        payroll_month: payment.payroll_month ?? run?.month };
    });
  }
  function runBalances() {
    const payments = boundPayments();
    const reversed = new Set(state.db.payroll_payment_reversals.map(row => row.payment_id));
    return state.db.payroll_runs.map(run => {
      const adjustment = state.db.payroll_run_adjustments.filter(row => row.run_id === run.id)
        .reduce((sum, row) => sum + Number(row.amount), 0);
      const paid = payments.filter(row => row.employee_id === run.employee_id && row.payroll_month === run.month && !reversed.has(row.id))
        .reduce((sum, row) => sum + Number(row.amount), 0);
      const total = Number(run.total) + adjustment;
      return {run_id: run.id, employee_id: run.employee_id, month: run.month, original_total: Number(run.total),
        adjustment_total: adjustment, total, paid, balance: total - paid};
    });
  }
  class Query {
    constructor(table) { this.table=table; this.filters=[]; this.offset=0; this.end=Infinity; this.operation="select"; this.singleRow=false; }
    select() { return this; }
    eq(key,value) { this.filters.push(row=>row[key]===value); return this; }
    gte(key,value) { this.filters.push(row=>row[key]>=value); return this; }
    lte(key,value) { this.filters.push(row=>row[key]<=value); return this; }
    gt(key,value) { this.filters.push(row=>row[key]>value); return this; }
    lt(key,value) { this.filters.push(row=>row[key]<value); return this; }
    in(key,values) { this.filters.push(row=>values.includes(row[key])); return this; }
    order() { return this; }
    limit(n) { this.end=n-1; return this; }
    range(a,b) { this.offset=a; this.end=b; return this; }
    single() { this.singleRow=true; return this; }
    maybeSingle() { this.singleRow=true; return this; }
    insert(value) { this.operation="insert"; this.value=value; return this; }
    upsert(value,options) { this.operation="upsert"; this.value=value; this.ignoreDuplicates=options?.ignoreDuplicates; return this; }
    update(value) { this.operation="update"; this.value=value; return this; }
    async then(resolve, reject) {
      try {
        state.calls.push({table:this.table,operation:this.operation,...(this.value?{payload:structuredClone(this.value)}:{})});
        if(this.operation==="select"&&state.deferReadFor===this.table){state.deferReadFor=null;await new Promise(resolve=>{state.releaseRead=resolve;});}
        if(state.failRead && this.operation==="select") return resolve({data:null,error:{message:"Synthetic read failure"}});
        if(this.operation==="select"&&state.bumpRevisionReadFor===this.table){state.bumpRevisionReadFor=null;state.db.payroll_revision[0].version++;}
        if(this.table==="payroll_attachments"&&this.operation==="insert"&&state.failAttachmentOnce){state.failAttachmentOnce=false;return resolve({data:null,error:{message:"Synthetic attachment metadata failure"}});}
        const source=state.db[this.table] ||= [];
        if(this.operation==="insert" || this.operation==="upsert") {
          for(const value of (Array.isArray(this.value)?this.value:[this.value])) {
            const old=this.operation==="upsert" ? source.find(row=>row.employee_id===value.employee_id && row.work_date===value.work_date) : null;
            if(old) {if(!this.ignoreDuplicates)Object.assign(old,value);} else source.push({id:crypto.randomUUID(),created_at:new Date().toISOString(),...value});
          }
          state.db.payroll_revision[0].version++;
        } else if(this.operation==="update") {
          source.filter(row=>this.filters.every(filter=>filter(row))).forEach(row=>Object.assign(row,this.value));
          state.db.payroll_revision[0].version++;
        }
        // Existing fixtures predate the migration's employee/month backfill.
        // Resolve those legacy run-bound rows as PostgreSQL now stores them.
        const readable = this.table === "payroll_payments" ? boundPayments()
          : this.table === "payroll_run_balances" ? runBalances() : source;
        const data=readable.filter(row=>this.filters.every(filter=>filter(row))).slice(this.offset,this.end+1);
        resolve({data:this.singleRow?(data[0]||null):structuredClone(data),error:null});
      } catch(error) { reject(error); }
    }
  }
  const client={
    from:table=>new Query(table),
    storage:{from:bucket=>({
      upload:async(storagePath,file,options)=>{
        state.uploads.push({bucket,path:storagePath,byte_size:file.size,mime_type:options?.contentType||file.type,upsert:options?.upsert});
        if(state.failUploadOnce){state.failUploadOnce=false;return {data:null,error:{message:"Synthetic upload failure"}};}
        if(state.storageObjects[storagePath])return {data:null,error:{message:"Object already exists"}};
        state.storageObjects[storagePath]={bytes:Array.from(new Uint8Array(await file.arrayBuffer())),mime:options?.contentType||file.type};
        return {data:{path:storagePath},error:null};
      },
      createSignedUrl:async(storagePath,expiresIn)=>{state.storageReads.push({method:"createSignedUrl",path:storagePath,expiresIn,role:state.role});return {data:{signedUrl:`${location.origin}/test-private-evidence/${encodeURIComponent(storagePath)}?expires=${expiresIn}`},error:null};},
      download:async(storagePath)=>{
        state.storageReads.push({method:"download",path:storagePath,role:state.role});
        if(state.deferStorageDownload){state.deferStorageDownload=false;await new Promise(resolve=>{state.releaseStorageDownload=resolve;});}
        if(state.failDownloadOnce){state.failDownloadOnce=false;return {data:null,error:{message:"Synthetic download failure"}};}
        return state.storageObjects[storagePath]?{data:new Blob([new Uint8Array(state.storageObjects[storagePath].bytes)],{type:state.storageObjects[storagePath].mime}),error:null}:{data:null,error:{message:"Synthetic missing object"}};
      },
      remove:async(paths)=>{
        for(const storagePath of paths) {
          const key=storagePath.split("/")[1]||"";
          if(bucket!=="payroll-evidence"||key[14]!=="8"||state.db.payroll_attachments.some(row=>row.storage_path===storagePath)) {
            return {data:null,error:{message:"Synthetic immutable storage object"}};
          }
        }
        for(const storagePath of paths) delete state.storageObjects[storagePath];
        return {data:paths.map(name=>({name})),error:null};
      }
    })},
    auth:{
      getSession:async()=>({data:{session:state.role?{access_token:"synthetic-test-token"}:null},error:null}),
      getUser:async()=>({data:{user:state.role?{id:"test-user",app_metadata:{role:state.role}}:null},error:null}),
      signInWithPassword:async({email,password})=>{
        const requestedRole=password.split("/")[1];
        state.calls.push({auth:"signInWithPassword",email,requestedRole});
        if(!["admin","manager","staff"].includes(requestedRole)
          || email!==window.DGV_SUPABASE_CONFIG.authAccounts[requestedRole]
          || password!==`dgv-v2/${requestedRole}/${requestedRole}-test`) return {data:null,error:new Error("Invalid test credentials")};
        state.role=requestedRole;return {data:{user:{id:"test-user",app_metadata:{role:state.role}}},error:null};
      },
      signOut:async()=>{state.role=null;state.authSubscribers.forEach(callback=>callback("SIGNED_OUT",null));return {error:null};},
      onAuthStateChange:callback=>{state.authSubscribers.push(callback);return {data:{subscription:{unsubscribe(){state.authSubscribers=state.authSubscribers.filter(item=>item!==callback);}}}};}
    },
    rpc:async(name,args)=>{
      state.rpcs.push({name,args});
      if(state.role!=="admin") return {data:null,error:{message:"Forbidden"}};
      if(name==="payroll_save_employee") {
        const fail=message=>({data:null,error:{message}}), p=args.p_employee||{}, id=args.p_employee_id;
        if(typeof args.p_national_id!=="string"||!args.p_national_id.trim()||args.p_national_id.trim().length>300||/[\u0000-\u001f\u007f]/.test(args.p_national_id))return fail("PAYROLL_NATIONAL_ID_REQUIRED");
        const nationalId=args.p_national_id.trim();
        const allowed=["device_user_id","name","active","phone","employment_type","hire_date","termination_date","employment_status","payment_method"];
        if(Object.keys(p).some(key=>!allowed.includes(key)))return fail("PAYROLL_INVALID_EMPLOYEE_FIELDS");
        const old=state.db.payroll_employees.find(row=>row.id===id), unchanged=old&&Object.keys(p).every(key=>JSON.stringify(old[key])===JSON.stringify(p[key]))&&state.sensitive[id]?.national_id===nationalId;
        if(unchanged)return {data:id,error:null}; // Exact replay is safe even with the pre-commit revision.
        if(args.p_expected_revision!==state.db.payroll_revision[0].version)return fail("PAYROLL_STALE_RELOAD_REQUIRED");
        if(args.p_create&&old)return fail("PAYROLL_EMPLOYEE_ALREADY_EXISTS");
        if(!args.p_create&&!old)return fail("PAYROLL_EMPLOYEE_NOT_FOUND");
        if(state.db.payroll_employees.some(row=>row.id!==id&&row.device_user_id===p.device_user_id))return fail("PAYROLL_DEVICE_ID_EXISTS");
        if(state.failEmployeeSaveOnce){state.failEmployeeSaveOnce=false;return fail("Synthetic atomic employee save failure");}
        const row={...(old||{id,created_at:new Date().toISOString()}),...structuredClone(p)};
        if(old)Object.assign(old,row);else state.db.payroll_employees.push(row);
        state.sensitive[id]={...(state.sensitive[id]||{}),national_id:nationalId};
        state.db.payroll_audit.push({id:crypto.randomUUID(),table_name:"payroll_employees",record_id:id,action:old?"UPDATE":"INSERT",after_data:structuredClone(row),created_at:new Date().toISOString()});
        state.db.payroll_revision[0].version++;
        if(state.loseEmployeeSaveResponseOnce){state.loseEmployeeSaveResponseOnce=false;return fail("Synthetic lost employee save response");}
        return {data:id,error:null};
      }
      if(name==="payroll_import") {
        let inserted=0;
        for(const record of args.p_records) {
          let employee=state.db.payroll_employees.find(row=>row.device_user_id===record.device_user_id);
          if(!employee){employee={id:crypto.randomUUID(),device_user_id:record.device_user_id,name:record.name,active:true};state.db.payroll_employees.push(employee);}
          const exists=state.db.payroll_attendance_raw.some(row=>row.employee_id===employee.id && row.occurred_at===record.occurred_at && row.device_id===record.device_id);
          if(!exists){state.db.payroll_attendance_raw.push({id:crypto.randomUUID(),employee_id:employee.id,occurred_at:record.occurred_at,device_id:record.device_id});inserted++;}
        }
        state.db.payroll_revision[0].version++;
        const imported={id:crypto.randomUUID(),filename:args.p_filename,inserted_count:inserted,duplicate_count:args.p_records.length-inserted,created_at:new Date().toISOString()};
        state.db.payroll_imports.push(imported);
        return {data:{import_id:imported.id,inserted_count:inserted,duplicate_count:args.p_records.length-inserted,employee_count:2},error:null};
      }
      if(name==="payroll_settle_signed") {
        const fail=(message,definitive=true)=>({data:null,error:{message,...(definitive?{code:"P0001"}:{})}});
        const submitted=stableJson(args),previous=settlementRequests.get(args.p_request_id);
        if(previous)return previous.submitted===submitted?{data:previous.result,error:null}:fail("PAYROLL_PAYMENT_REQUEST_CONFLICT");
        const session=state.db,revision=session.payroll_revision[0];
        if(args.p_expected_revision!==revision.version)return fail("PAYROLL_STALE_RELOAD_REQUIRED");
        if(!/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(args.p_request_id||""))return fail("PAYROLL_PAYMENT_REQUEST_REQUIRED");
        const existing=session.payroll_runs.find(row=>row.employee_id===args.p_employee_id&&row.month===args.p_month);
        if(existing&&!args.p_existing_run_id)return fail("PAYROLL_MONTH_ALREADY_FINALIZED");
        if(args.p_existing_run_id&&existing?.id!==args.p_existing_run_id)return fail("PAYROLL_RUN_NOT_FOUND");
        if(!existing&&(args.p_snapshot?.unresolved!==0||!args.p_review_reason))return fail("PAYROLL_UNRESOLVED_ATTENDANCE");
        const reversed=new Set(session.payroll_payment_reversals.map(row=>row.payment_id));
        const active=boundPayments().filter(payment=>payment.employee_id===args.p_employee_id&&payment.payroll_month===args.p_month&&!reversed.has(payment.id))
          .sort((left,right)=>right.paid_on.localeCompare(left.paid_on)||(right.created_at||"").localeCompare(left.created_at||"")||right.id.localeCompare(left.id));
        const total=existing?runBalances().find(run=>run.run_id===existing.id).total:args.p_base_amount+args.p_allowances-args.p_deductions;
        const paid=active.reduce((sum,payment)=>sum+Number(payment.amount),0);
        const amount=Math.max(0,total-paid);
        if(args.p_amount!==amount)return fail("PAYROLL_SETTLEMENT_BALANCE_CHANGED");
        const linked=existing?active.filter(payment=>payment.run_id===existing.id)
          .sort((left,right)=>(right.created_at||"").localeCompare(left.created_at||"")||right.id.localeCompare(left.id)):[];
        const latest=linked[0]??active[0],paymentId=amount>0?args.p_payment_id:latest?.id??null;
        if(amount>0) {
          if(paymentId!==args.p_request_id||!args.p_paid_on||!["cash","bank"].includes(args.p_method))return fail("PAYROLL_SETTLEMENT_PAYMENT_INVALID");
          if(session.payroll_payments.some(row=>row.id===paymentId||row.request_id===args.p_request_id))return fail("PAYROLL_PAYMENT_REQUEST_CONFLICT");
        } else if((args.p_payment_id??null)!==paymentId||[args.p_paid_on,args.p_method,args.p_reference,args.p_note].some(value=>value!=null)) {
          return fail("PAYROLL_SETTLEMENT_BALANCE_CHANGED");
        }
        const validSignature=attachment=>{
          const object=state.storageObjects[attachment.storage_path];
          return attachment.payment_id===paymentId&&attachment.evidence_type==="signature"&&attachment.mime_type==="image/png"&&
            attachment.signed_name&&attachment.acknowledged_at&&attachment.storage_path.startsWith(paymentId+"/")&&
            object?.mime==="image/png"&&object.bytes.length===Number(attachment.byte_size);
        };
        const priorProof=amount===0&&paymentId?session.payroll_attachments.find(validSignature):null;
        const timestamp=new Date().toISOString();
        let attachment=null;
        if(args.p_storage_path) {
          const object=state.storageObjects[args.p_storage_path];
          if(args.p_storage_path!==paymentId+"/"+args.p_request_id+".png"||object?.mime!=="image/png"||
            object.bytes.length!==args.p_byte_size||!args.p_signed_name||!args.p_acknowledged_at) return fail("PAYROLL_EVIDENCE_OBJECT_MISMATCH");
          attachment={id:crypto.randomUUID(),payment_id:paymentId,storage_path:args.p_storage_path,filename:"signature.png",
            mime_type:"image/png",byte_size:args.p_byte_size,evidence_type:"signature",signed_name:args.p_signed_name,acknowledged_at:args.p_acknowledged_at,created_at:timestamp};
        } else if(paymentId&&!priorProof) {
          return fail("PAYROLL_SETTLEMENT_SIGNATURE_REQUIRED");
        }
        if(state.failSettlementOnce){state.failSettlementOnce=false;return fail("Synthetic settlement rejected before writes");}
        const run=existing||{id:crypto.randomUUID(),employee_id:args.p_employee_id,month:args.p_month,base_amount:args.p_base_amount,
          allowances:args.p_allowances,deductions:args.p_deductions,total,snapshot:structuredClone(args.p_snapshot),created_at:timestamp};
        if(!existing) {
          if(!matchingReview(args,args.p_review_reason))session.payroll_reviews.push({id:crypto.randomUUID(),employee_id:args.p_employee_id,
            month:args.p_month,source_revision:args.p_expected_revision,snapshot:structuredClone(args.p_snapshot),reason:args.p_review_reason,created_at:timestamp});
          session.payroll_runs.push(run);
          revision.version++;
        }
        if(amount>0) {
          session.payroll_payments.push({id:paymentId,run_id:run.id,employee_id:args.p_employee_id,payroll_month:args.p_month,
            amount,paid_on:args.p_paid_on,method:args.p_method,reference:args.p_reference||"",note:args.p_note||"",request_id:args.p_request_id,created_at:timestamp});
          revision.version++;
        }
        if(attachment){session.payroll_attachments.push(attachment);revision.version++;}
        const result={run_id:run.id,payment_id:paymentId,attachment_id:attachment?.id??priorProof?.id??null};
        settlementRequests.set(args.p_request_id,{submitted,result});
        if(state.loseSettlementResponseOnce){state.loseSettlementResponseOnce=false;return fail("Synthetic lost settlement response",false);}
        return {data:result,error:null};
      }
      if(name==="payroll_finalize") {
        const run={id:crypto.randomUUID(),employee_id:args.p_employee_id,month:args.p_month,base_amount:args.p_base_amount,allowances:args.p_allowances,deductions:args.p_deductions,total:args.p_base_amount+args.p_allowances-args.p_deductions,snapshot:args.p_snapshot,created_at:new Date().toISOString()};
        state.db.payroll_runs.push(run);state.db.payroll_revision[0].version++;return {data:run.id,error:null};
      }
      if(name==="payroll_pay") {
        const existing=state.db.payroll_payments.find(row=>row.request_id===args.p_request_id);
        if(existing)return {data:existing.id,error:null};
        if(state.failPaymentOnce){state.failPaymentOnce=false;return {data:null,error:{message:"Synthetic payment failure"}};}
        const run=state.db.payroll_runs.find(row=>row.id===args.p_run_id);
        if(!run)return {data:null,error:{message:"PAYROLL_RUN_NOT_FOUND"}};
        const paid=state.db.payroll_payments.filter(row=>(row.run_id===run.id||row.employee_id===run.employee_id&&row.payroll_month===run.month)&&!state.db.payroll_payment_reversals.some(reversal=>reversal.payment_id===row.id)).reduce((sum,row)=>sum+Number(row.amount),0);
        const total=run.total+state.db.payroll_run_adjustments.filter(row=>row.run_id===run.id).reduce((sum,row)=>sum+Number(row.amount),0);
        if(paid+args.p_amount>total)return {data:null,error:{message:"PAYROLL_OVERPAYMENT"}};
        const payment={id:crypto.randomUUID(),run_id:args.p_run_id,employee_id:run.employee_id,payroll_month:run.month,amount:args.p_amount,paid_on:args.p_paid_on,method:args.p_method,reference:args.p_reference,note:args.p_note,request_id:args.p_request_id,created_at:new Date().toISOString()};
        state.db.payroll_payments.push(payment);state.db.payroll_revision[0].version++;
        if(state.losePaymentResponseOnce){state.losePaymentResponseOnce=false;return {data:null,error:{message:"Synthetic lost payment response"}};}
        return {data:payment.id,error:null};
      }
      if(name==="payroll_pay_advance") {
        const existing=state.db.payroll_payments.find(row=>row.request_id===args.p_request_id);
        if(existing)return {data:existing.id,error:null};
        if(state.db.payroll_runs.some(row=>row.employee_id===args.p_employee_id&&row.month===args.p_payroll_month))return {data:null,error:{message:"PAYROLL_MONTH_ALREADY_FINALIZED"}};
        if(state.failAdvanceOnce){state.failAdvanceOnce=false;return {data:null,error:{message:"Synthetic advance failure"}};}
        const payment={id:crypto.randomUUID(),run_id:null,employee_id:args.p_employee_id,payroll_month:args.p_payroll_month,amount:args.p_amount,paid_on:args.p_paid_on,method:args.p_method,reference:args.p_reference,note:args.p_note,request_id:args.p_request_id,created_at:new Date().toISOString()};
        state.db.payroll_payments.push(payment);state.db.payroll_revision[0].version++;
        if(state.loseAdvanceResponseOnce){state.loseAdvanceResponseOnce=false;return {data:null,error:{message:"Synthetic lost advance response"}};}
        return {data:payment.id,error:null};
      }
      if(name==="payroll_review") {
        if(args.p_expected_revision!==state.db.payroll_revision[0].version)return {data:null,error:{message:"PAYROLL_STALE_RELOAD_REQUIRED"}};
        const existing=matchingReview(args,args.p_reason);
        if(existing)return {data:existing.id,error:null};
        const review={id:crypto.randomUUID(),employee_id:args.p_employee_id,month:args.p_month,snapshot:args.p_snapshot,reason:args.p_reason,source_revision:args.p_expected_revision,created_at:new Date().toISOString()};
        state.db.payroll_reviews.push(review);return {data:review.id,error:null};
      }
      if(name==="payroll_set_sensitive") {
        if(args.p_expected_revision!==undefined&&args.p_expected_revision!==state.db.payroll_revision[0].version)return {data:null,error:{message:"PAYROLL_STALE_RELOAD_REQUIRED"}};
        state.sensitive[args.p_employee_id]=structuredClone(args.p_data);
        state.db.payroll_revision[0].version++;
        return {data:crypto.randomUUID(),error:null};
      }
      if(name==="payroll_get_sensitive") {
        const data=structuredClone(state.sensitive[args.p_employee_id]||{});
        if(state.deferSensitiveRead){state.deferSensitiveRead=false;await new Promise(resolve=>{state.releaseSensitiveRead=resolve;});}
        if(state.failSensitiveReadOnce){state.failSensitiveReadOnce=false;return {data:null,error:{message:"Synthetic sensitive read failure"}};}
        return {data,error:null};
      }
      if(name==="payroll_adjust_run") {
        const row={id:crypto.randomUUID(),run_id:args.p_run_id,amount:args.p_amount,reason:args.p_reason,request_id:args.p_request_id,created_at:new Date().toISOString()};
        state.db.payroll_run_adjustments.push(row);state.db.payroll_revision[0].version++;return {data:row.id,error:null};
      }
      if(name==="payroll_reverse_payment") {
        const row={id:crypto.randomUUID(),payment_id:args.p_payment_id,reason:args.p_reason,request_id:args.p_request_id,created_at:new Date().toISOString()};
        state.db.payroll_payment_reversals.push(row);state.db.payroll_revision[0].version++;return {data:row.id,error:null};
      }
      if(name==="payroll_backup")return {data:{format:"DGV_PAYROLL_BACKUP",version:2,tables:structuredClone(state.db),sensitive:Object.entries(state.sensitive).map(([employee_id,data])=>({employee_id,data:structuredClone(data)}))},error:null};
      if(name==="payroll_restore") {
        const fingerprint=JSON.stringify(args.p_payload),replayed=state.restoreFingerprint===fingerprint;
        if(!replayed&&Object.entries(state.db).some(([table,values])=>table!=="payroll_revision"&&values.length))return {data:null,error:{message:"PAYROLL_RESTORE_REQUIRES_EMPTY_DATABASE"}};
        if(!replayed){state.db=structuredClone(args.p_payload.tables);state.sensitive=Object.fromEntries(args.p_payload.sensitive.map(row=>[row.employee_id,structuredClone(row.data)]));state.restoreFingerprint=fingerprint;}
        return {data:{restored:!replayed,replayed,missing_evidence:state.db.payroll_attachments.filter(row=>!state.storageObjects[row.storage_path])},error:null};
      }
      return {data:null,error:{message:`Unexpected RPC ${name}`}};
    }
  };
  window.supabase={createClient:()=>client};
}

