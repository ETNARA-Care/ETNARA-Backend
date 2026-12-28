/**
 * Synthetic multi-agency data for LOCAL load tests only (perf/README.md).
 *
 * Usage: ETNARA_DISPOSABLE_DB=true DATABASE_URL=postgres://postgres@localhost:5432/perf_main \
 *        LAB_USER_PW=... npx tsx perf/seedSynthetic.ts > perf/out/users.json
 *
 * - Refuses anything but a disposable local database (same guard as seedDemo).
 * - Every name, address and message is invented ("Agencia Lab NN", "Residente NN-MM"); no real person.
 * - All users share one lab password (LAB_USER_PW); it is never printed. stdout is the user list (emails, roles,
 *   organization ids, the ids the load script needs), written to a git-ignored file.
 * - Deterministic sizes: AGENCIES × (RESIDENTS residents, CAREGIVERS caregivers, FAMILY family, ADMINS admins) and
 *   HISTORY_DAYS days of past shifts, care events and messages, so both backend versions get the same data shape.
 */
import { Client } from "pg";
import { hashPassword } from "../src/security/password.js";
import { assertDisposableDatabase } from "../scripts/lib/disposableDatabase.js";

const AGENCIES = Number(process.env.AGENCIES ?? 10);
const RESIDENTS = Number(process.env.RESIDENTS ?? 25);
const CAREGIVERS = Number(process.env.CAREGIVERS ?? 15);
const FAMILY = Number(process.env.FAMILY ?? 8);
const ADMINS = Number(process.env.ADMINS ?? 5);
const HISTORY_DAYS = Number(process.env.HISTORY_DAYS ?? 30);

const url = process.env.DATABASE_URL;
assertDisposableDatabase(url);
const password = process.env.LAB_USER_PW;
if (!password || password.length < 12) throw new Error("LAB_USER_PW (>= 12 chars) is required");

const pad = (n: number) => String(n).padStart(2, "0");

async function main() {
  const db = new Client({ connectionString: url });
  await db.connect();
  // Idempotent by refusal: lab data is created once per fresh database, never duplicated or reset here.
  if ((await db.query(`SELECT 1 FROM organizations WHERE name LIKE 'Agencia Lab %' LIMIT 1`)).rowCount) {
    throw new Error("lab data already present: recreate the database (perf/setup-db.sh) instead of seeding twice");
  }
  const hash = await hashPassword(password!);
  const one = async (q: string, p: unknown[] = []) => (await db.query(q, p)).rows[0];
  const method = (await one(`SELECT id FROM verification_methods WHERE code='CAREGIVER_SESSION'`)).id as string;
  const types = new Map((await db.query(`SELECT id, code FROM care_event_types`)).rows.map((r) => [r.code as string, r.id as string]));
  const out: { agencies: unknown[] } = { agencies: [] };

  await db.query("BEGIN");
  for (let a = 1; a <= AGENCIES; a++) {
    const tag = pad(a);
    const org = (await one(`INSERT INTO organizations (name, organization_type, status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`Agencia Lab ${tag}`])).id as string;
    await db.query(
      `INSERT INTO organization_care_event_types (organization_id, care_event_type_id, is_enabled)
       SELECT $1, id, true FROM care_event_types ON CONFLICT DO NOTHING`, [org]);

    const user = async (kind: string, i: number, role: string) => {
      const email = `${kind}${pad(i)}.a${tag}@lab.invalid`;
      const id = (await one(`INSERT INTO users (email, password_hash, status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).id as string;
      const m = (await one(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`, [id, org])).id as string;
      await db.query(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1,$2,id FROM roles WHERE code=$3`, [m, org, role]);
      return { id, email };
    };

    const admins = [];
    for (let i = 1; i <= ADMINS; i++) admins.push(await user("admin", i, "ORGANIZATION_ADMIN"));

    const residents: string[] = [];
    for (let r = 1; r <= RESIDENTS; r++) {
      residents.push((await one(
        `INSERT INTO care_recipients (organization_id, first_name, last_name, preferred_name) VALUES ($1,$2,$3,$4) RETURNING id`,
        [org, `Residente ${tag}-${pad(r)}`, "Lab", null])).id as string);
    }

    const caregivers = [];
    for (let i = 1; i <= CAREGIVERS; i++) {
      const u = await user("cuidador", i, "WORKER");
      const worker = (await one(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [u.id, `Cuidador Lab ${tag}-${pad(i)}`])).id as string;
      const membership = (await one(
        `INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','HHA') RETURNING id`,
        [worker, org])).id as string;
      // Today's shift for this caregiver, already checked in (as in seedDemo), so care events can be recorded.
      const recipient = residents[(i - 1) % residents.length];
      const shift = (await one(
        `INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
         VALUES ($1,$2, now() - interval '2 hours', now() + interval '10 hours', 'in_progress') RETURNING id`, [org, recipient])).id as string;
      // Accepted assignment: the care_events RLS policy (app_worker_has_recipient_assignment) requires it.
      await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status) VALUES ($1,$2,$3,$4,'accepted')`, [org, shift, membership, recipient]);
      await db.query(
        `INSERT INTO verification_events (organization_id, shift_id, organization_worker_membership_id, verification_method_id, event_type, actor_user_id)
         VALUES ($1,$2,$3,$4,'check_in',$5)`, [org, shift, membership, method, u.id]);
      // History: one past shift per day with a few care events.
      for (let d = 1; d <= HISTORY_DAYS; d++) {
        const past = (await one(
          `INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
           VALUES ($1,$2, now() - make_interval(days => $3) - interval '8 hours', now() - make_interval(days => $3), 'completed') RETURNING id`,
          [org, recipient, d])).id as string;
        await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status) VALUES ($1,$2,$3,$4,'accepted')`, [org, past, membership, recipient]);
        await db.query(
          `INSERT INTO care_events (organization_id, shift_id, care_recipient_id, organization_worker_membership_id, care_event_type_id, structured_data, occurred_at)
           SELECT $1,$2,$3,$4, t.id, t.payload::jsonb, now() - make_interval(days => $5) - make_interval(hours => t.h)
           FROM (VALUES ($6::uuid,'{"mealType":"Almuerzo","amountConsumed":"Casi todo"}',6),
                        ($7::uuid,'{"amount":"Vaso completo"}',5),
                        ($8::uuid,'{"mood":"Tranquilo"}',3)) AS t(id, payload, h)`,
          [org, past, recipient, membership, d, types.get("MEAL"), types.get("HYDRATION"), types.get("MOOD")]);
      }
      caregivers.push({ ...u, shiftId: shift, recipientId: recipient });
    }

    const families = [];
    for (let i = 1; i <= FAMILY; i++) {
      const u = await user("familia", i, "FAMILY");
      const recipient = residents[(i - 1) % residents.length];
      await db.query(
        `INSERT INTO family_relationships (user_id, organization_id, care_recipient_id, relationship_type, status, can_view_photos)
         VALUES ($1,$2,$3,'daughter','active',true)`, [u.id, org, recipient]);
      const thread = (await one(`INSERT INTO message_threads (organization_id, care_recipient_id, thread_type) VALUES ($1,$2,'family_agency') RETURNING id`, [org, recipient])).id as string;
      for (const p of [u.id, admins[0].id]) {
        await db.query(`INSERT INTO message_thread_participants (organization_id, message_thread_id, user_id, can_write) VALUES ($1,$2,$3,true)`, [org, thread, p]);
      }
      await db.query(
        `INSERT INTO messages (organization_id, message_thread_id, sender_user_id, body, created_at)
         SELECT $1,$2, CASE WHEN g % 2 = 0 THEN $3::uuid ELSE $4::uuid END, 'Mensaje de laboratorio ' || g, now() - make_interval(hours => g * 6)
         FROM generate_series(1, 20) g`, [org, thread, u.id, admins[0].id]);
      families.push({ ...u, recipientId: recipient, threadId: thread });
    }
    out.agencies.push({ organizationId: org, admins, caregivers, families, residentIds: residents });
  }
  await db.query("COMMIT");
  await db.query("ANALYZE");
  await db.end();
  process.stdout.write(JSON.stringify(out));
  process.stderr.write(`seeded ${AGENCIES} agencies · ${AGENCIES * (ADMINS + CAREGIVERS + FAMILY)} users\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
