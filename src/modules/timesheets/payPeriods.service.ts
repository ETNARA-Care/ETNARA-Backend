import { sql } from "kysely";
import { z } from "zod";
import { withTenantContext } from "../../context/tenantContext.js";
import { billCapped, isResidentialOrganization, TimesheetForbiddenError } from "./timesheets.service.js";
import { AGENCY_TIME_ZONE, recordFinanceEvent, recordFinancialAudit } from "../finance/financeEvents.js";

export const payPeriodSchema=z.object({dateFrom:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),dateTo:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),cadence:z.enum(["weekly","biweekly","custom"]).default("biweekly")}).refine(v=>v.dateFrom<=v.dateTo);
async function manager(trx:unknown){const r=await sql<{ok:boolean}>`SELECT app_is_org_admin() ok`.execute(trx as never);if(!r.rows[0]?.ok)throw new TimesheetForbiddenError()}
// DUET-A-013: a timesheet whose shift was not served (cancelled, or closed without service and not
// rectified) never goes to payroll on its own: the preview shows it as an exception and the close
// leaves it out (and says how many), the same rule billing drafts already apply.
const notServed=(t:string)=>sql.raw(`(EXISTS(SELECT 1 FROM shifts ns WHERE ns.id=${t}.shift_id AND ns.organization_id=${t}.organization_id AND ns.status='cancelled') OR EXISTS(SELECT 1 FROM shift_attention_closures nc WHERE nc.shift_id=${t}.shift_id AND nc.organization_id=${t}.organization_id AND nc.rectified_at IS NULL))`);
// F0.1 (hogares): en un hogar no hay facturación; los importes de facturación se devuelven como null y al cerrar se guardan en 0.
const inRange=(t:string,from:string,to:string)=>sql`${sql.raw(t)}.check_in_at>=(${from}::date)::timestamp AT TIME ZONE ${AGENCY_TIME_ZONE} AND ${sql.raw(t)}.check_in_at<((${to}::date+1)::timestamp AT TIME ZONE ${AGENCY_TIME_ZONE})`;
// DUET-A-008: a «late» timesheet is an approved, served one whose visit falls inside a pay period that is already closed
// but that is in no period (it was created or approved after that close). It is never lost: the next close takes it
// as an adjustment line (pay_period_timesheets.late), and the preview shows it before that.
const lateSheet=(t:string)=>sql`${sql.raw(t)}.status='approved' AND NOT ${notServed(t)}
  AND NOT EXISTS(SELECT 1 FROM pay_period_timesheets lp WHERE lp.timesheet_id=${sql.raw(t)}.id)
  AND EXISTS(SELECT 1 FROM pay_periods cp WHERE cp.organization_id=${sql.raw(t)}.organization_id AND cp.status='closed'
    AND ${sql.raw(t)}.check_in_at>=(cp.date_from)::timestamp AT TIME ZONE ${AGENCY_TIME_ZONE} AND ${sql.raw(t)}.check_in_at<((cp.date_to+1)::timestamp AT TIME ZONE ${AGENCY_TIME_ZONE}))`;
const sums=(rows:any[])=>({timesheets:rows.length,approvedMinutes:rows.reduce((s:number,x:any)=>s+Number(x.approved_minutes||0),0),payAmountCents:rows.reduce((s:number,x:any)=>s+Number(x.pay_amount_cents||0),0),billAmountCents:rows.reduce((s:number,x:any)=>s+Number(x.bill_amount_cents||0),0)});
export async function previewPayPeriod(userId:string,organizationId:string,input:z.infer<typeof payPeriodSchema>){return withTenantContext({userId,organizationId},async trx=>{await manager(trx);const residential=await isResidentialOrganization(trx);const cols=sql`t.id,t.status,${notServed("t")} not_served,t.approved_minutes,t.pay_amount_cents,${billCapped("t")} bill_amount_cents,t.organization_worker_membership_id membership_id,w.display_name worker_name,m.internal_role,EXISTS(SELECT 1 FROM pay_period_timesheets lp WHERE lp.timesheet_id=t.id) linked,
CASE WHEN c.id IS NULL THEN NULL ELSE trim(concat_ws(' ',c.first_name,c.last_name)) END recipient_name`;const r=await sql<any>`
SELECT ${cols}
FROM timesheets t JOIN organization_worker_memberships m ON m.id=t.organization_worker_membership_id JOIN workers w ON w.id=m.worker_id LEFT JOIN care_recipients c ON c.id=t.care_recipient_id
WHERE t.organization_id=${organizationId} AND ${inRange("t",input.dateFrom,input.dateTo)} ORDER BY w.display_name,t.check_in_at`.execute(trx);
// DUET-A-008: late timesheets of earlier closed periods that this close would take (outside this range).
const late=(await sql<any>`SELECT ${cols}
FROM timesheets t JOIN organization_worker_memberships m ON m.id=t.organization_worker_membership_id JOIN workers w ON w.id=m.worker_id LEFT JOIN care_recipients c ON c.id=t.care_recipient_id
WHERE t.organization_id=${organizationId} AND ${lateSheet("t")} AND NOT (${inRange("t",input.dateFrom,input.dateTo)}) ORDER BY w.display_name,t.check_in_at`.execute(trx)).rows;
const closed=(await sql<any>`SELECT id,date_from::text date_from,date_to::text date_to,approved_minutes,pay_amount_cents,bill_amount_cents,(SELECT count(*)::int FROM pay_period_timesheets x WHERE x.pay_period_id=p.id) timesheets FROM pay_periods p WHERE organization_id=${organizationId} AND status='closed' AND date_from<=${input.dateTo}::date AND date_to>=${input.dateFrom}::date ORDER BY date_from`.execute(trx)).rows;
const rows=r.rows, served=rows.filter((x:any)=>x.status==="approved"&&!x.not_served);
// What a close of this range would take: the served approved sheets of the range plus the late ones. For a range
// that is already closed: only what that close saved (the rest is reported apart, below).
const approved=closed.length?served.filter((x:any)=>x.linked):[...served,...late];
// F0.1 (revisión GPT): se agrupa por la membresía del trabajador, nunca por el nombre (dos personas con el mismo nombre, o sin nombre, no se suman).
const byWorker=new Map<string,any>();for(const x of approved){const k=String(x.membership_id);const a=byWorker.get(k)??{membershipId:k,workerName:x.worker_name??"Cuidador",approvedMinutes:0,payAmountCents:0,billAmountCents:0,timesheets:0};a.approvedMinutes+=Number(x.approved_minutes||0);a.payAmountCents+=Number(x.pay_amount_cents||0);a.billAmountCents+=Number(x.bill_amount_cents||0);a.timesheets++;byWorker.set(k,a)}
const workers=[...byWorker.values()].map((w:any)=>residential?{...w,billAmountCents:null}:w);
const money=(o:any)=>residential?{...o,billAmountCents:null}:o;
// DUET-A-008: a range that is already closed (or overlaps a closed one) is never closed again; the preview says so and
// shows what was saved and, separately, what is in no period (it goes to the next close), instead of a silent new total.
const closedPeriods=closed.map((p:any)=>money({id:p.id,dateFrom:p.date_from,dateTo:p.date_to,timesheets:p.timesheets,approvedMinutes:p.approved_minutes,payAmountCents:p.pay_amount_cents,billAmountCents:p.bill_amount_cents}));
const notInAnyPeriod=money(sums(served.filter((x:any)=>!x.linked)));
return {dateFrom:input.dateFrom,dateTo:input.dateTo,cadence:input.cadence,workers,exceptions:{pending:rows.filter((x:any)=>x.status==="pending").length,disputed:rows.filter((x:any)=>x.status==="disputed").length,shiftNotServed:rows.filter((x:any)=>x.status==="approved"&&x.not_served).length},
  summary:{approvedMinutes:approved.reduce((s:number,x:any)=>s+Number(x.approved_minutes||0),0),payAmountCents:approved.reduce((s:number,x:any)=>s+Number(x.pay_amount_cents||0),0),billAmountCents:residential?null:approved.reduce((s:number,x:any)=>s+Number(x.bill_amount_cents||0),0),approvedTimesheets:approved.length},
  lateFromClosedPeriods:closed.length?money(sums([])):money(sums(late)),
  closedPeriods,...(closed.length?{notInAnyPeriod}:{})}})}
export async function closePayPeriod(userId:string,organizationId:string,input:z.infer<typeof payPeriodSchema>){return withTenantContext({userId,organizationId},async trx=>{await manager(trx);const residential=await isResidentialOrganization(trx);
// DUET-A-008: one close at a time per agency (the database trigger of 225 takes the same lock and refuses overlaps).
await sql`SELECT pg_advisory_xact_lock(hashtextextended(${"pay_periods:"+organizationId},0))`.execute(trx);
const same=await sql`SELECT 1 FROM pay_periods WHERE organization_id=${organizationId} AND date_from=${input.dateFrom}::date AND date_to=${input.dateTo}::date`.execute(trx);if(same.rows[0])throw new RangeError("PAY_PERIOD_ALREADY_EXISTS");
const pending=await sql<{count:number}>`SELECT count(*)::int count FROM timesheets t WHERE t.organization_id=${organizationId} AND ${inRange("t",input.dateFrom,input.dateTo)} AND t.status<>'approved'`.execute(trx);if(Number(pending.rows[0]?.count||0)>0)throw new RangeError("PAY_PERIOD_HAS_EXCEPTIONS");
let created;try{created=await sql<any>`INSERT INTO pay_periods(organization_id,date_from,date_to,cadence,status,closed_by_user_id,closed_at) VALUES(${organizationId},${input.dateFrom},${input.dateTo},${input.cadence},'closed',${userId},now()) RETURNING *`.execute(trx);}catch(e){if(/PAY_PERIOD_OVERLAP/.test((e as {message?:string}).message??""))throw new RangeError("PAY_PERIOD_OVERLAP");if((e as {code?:string}).code==="23505")throw new RangeError("PAY_PERIOD_ALREADY_EXISTS");throw e}const id=created.rows[0].id;
// 118: a timesheet already in another closed period is a 409, not a raw 500.
try{await sql`INSERT INTO pay_period_timesheets(pay_period_id,timesheet_id,organization_id,approved_minutes,pay_amount_cents,bill_amount_cents,late) SELECT ${id},t.id,${organizationId},t.approved_minutes,t.pay_amount_cents,CASE WHEN ${residential} THEN 0 ELSE ${billCapped("t")} END,false FROM timesheets t WHERE t.organization_id=${organizationId} AND ${inRange("t",input.dateFrom,input.dateTo)} AND t.status='approved' AND NOT ${notServed("t")}`.execute(trx);}catch(e){if((e as {code?:string}).code==="23505")throw new RangeError("PAY_PERIOD_OVERLAP");throw e}
// DUET-A-008: late timesheets of earlier closed periods enter this close as adjustment lines (never twice: UNIQUE(timesheet_id)).
const lateIn=await sql<{timesheet_id:string}>`INSERT INTO pay_period_timesheets(pay_period_id,timesheet_id,organization_id,approved_minutes,pay_amount_cents,bill_amount_cents,late) SELECT ${id},t.id,${organizationId},t.approved_minutes,t.pay_amount_cents,CASE WHEN ${residential} THEN 0 ELSE ${billCapped("t")} END,true FROM timesheets t WHERE t.organization_id=${organizationId} AND ${lateSheet("t")} AND t.id NOT IN (SELECT timesheet_id FROM pay_period_timesheets WHERE pay_period_id=${id}) RETURNING timesheet_id`.execute(trx);const lateTimesheets=lateIn.rows.length;
const excluded=await sql<{count:number}>`SELECT count(*)::int count FROM timesheets t WHERE t.organization_id=${organizationId} AND ${inRange("t",input.dateFrom,input.dateTo)} AND t.status='approved' AND ${notServed("t")}`.execute(trx);const excludedNotServed=Number(excluded.rows[0]?.count||0);
const totals=await sql<any>`SELECT coalesce(sum(approved_minutes),0)::int approved_minutes,coalesce(sum(pay_amount_cents),0)::int pay_amount_cents,coalesce(sum(bill_amount_cents),0)::int bill_amount_cents FROM pay_period_timesheets WHERE pay_period_id=${id}`.execute(trx);const t=totals.rows[0];await sql`UPDATE pay_periods SET approved_minutes=${t.approved_minutes},pay_amount_cents=${t.pay_amount_cents},bill_amount_cents=${t.bill_amount_cents} WHERE id=${id}`.execute(trx);
await recordFinanceEvent(trx,{organizationId,actorUserId:userId,action:"PAY_PERIOD_CLOSED",entityType:"pay_period",entityId:id,newValue:{dateFrom:input.dateFrom,dateTo:input.dateTo,...t,excludedNotServed,lateTimesheets}});
await recordFinancialAudit(trx,{organizationId,actorUserId:userId,action:"PAY_PERIOD_CLOSED",entityType:"pay_period",entityId:id,reference:{dateFrom:input.dateFrom,dateTo:input.dateTo}});return {id,status:"closed",...t,excluded_not_served:excludedNotServed,late_timesheets:lateTimesheets,...(residential?{bill_amount_cents:null}:{})}})}
export async function listPayPeriods(userId:string,organizationId:string){return withTenantContext({userId,organizationId},async trx=>{await manager(trx);const residential=await isResidentialOrganization(trx);const rows=(await sql<any>`SELECT * FROM pay_periods WHERE organization_id=${organizationId} ORDER BY date_to DESC`.execute(trx)).rows;return residential?rows.map((p:any)=>({...p,bill_amount_cents:null})):rows})}
