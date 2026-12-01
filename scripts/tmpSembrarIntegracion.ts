/**
 * ENTORNO TEMPORAL DE INTEGRACIÓN Care↔Connect (1-dic-2026) · datos 100 % FICTICIOS.
 * Rama tmp-integracion-api: NO se fusiona ni se despliega en producción. Se borra al terminar las pruebas.
 *
 * Crea, de forma idempotente, cuatro organizaciones ficticias para probar la integración y el aislamiento:
 *   Agencia Ficticia Norte y Sur (agencias) · Prácticas Ficticias Ana y Luis (cuidadores independientes)
 * con una administradora por organización y una cuidadora en Norte. Todas con la contraseña TMP_CARE_CONTRASENA.
 *
 * Se NIEGA salvo que se cumplan TODAS:
 *   1. TMP_INTEGRACION=entorno-temporal-ficticio.
 *   2. Corre dentro del proyecto de Railway «etnara-tmp-integracion» (RAILWAY_PROJECT_NAME), nunca en otro.
 *   3. TMP_CARE_CONTRASENA tiene al menos 16 caracteres.
 *   4. Todos los correos son de dominio .test.
 */
import { Client } from "pg";
import { hashPassword } from "../src/security/password.js";

const PROYECTO = "etnara-tmp-integracion";
if (process.env.TMP_INTEGRACION !== "entorno-temporal-ficticio") throw new Error("TMP_INTEGRACION no es «entorno-temporal-ficticio»: no se siembra nada.");
if (process.env.RAILWAY_PROJECT_NAME !== PROYECTO) throw new Error(`Solo dentro del proyecto ${PROYECTO}: no se siembra nada.`);
const CONTRASENA = process.env.TMP_CARE_CONTRASENA ?? "";
if (CONTRASENA.length < 16) throw new Error("TMP_CARE_CONTRASENA debe tener al menos 16 caracteres.");
const URL_ADMIN = process.env.MIGRATIONS_DATABASE_URL;
if (!URL_ADMIN) throw new Error("Falta MIGRATIONS_DATABASE_URL.");

type Org = { nombre: string; tipo: "HOME_CARE_AGENCY" | "INDEPENDENT_PROVIDER"; personas: { correo: string; rol: string; trabajadora?: string }[] };
const ORGS: Org[] = [
  { nombre: "Agencia Ficticia Norte", tipo: "HOME_CARE_AGENCY", personas: [
    { correo: "admin.norte@prueba-care.test", rol: "ORGANIZATION_ADMIN" },
    { correo: "cuidadora.norte@prueba-care.test", rol: "WORKER", trabajadora: "Cuidadora Ficticia Norte" } ] },
  { nombre: "Agencia Ficticia Sur", tipo: "HOME_CARE_AGENCY", personas: [
    { correo: "admin.sur@prueba-care.test", rol: "ORGANIZATION_ADMIN" } ] },
  { nombre: "Práctica Ficticia Ana", tipo: "INDEPENDENT_PROVIDER", personas: [
    { correo: "ana.independiente@prueba-care.test", rol: "ORGANIZATION_ADMIN", trabajadora: "Ana Ficticia" } ] },
  { nombre: "Práctica Ficticia Luis", tipo: "INDEPENDENT_PROVIDER", personas: [
    { correo: "luis.independiente@prueba-care.test", rol: "ORGANIZATION_ADMIN", trabajadora: "Luis Ficticio" } ] },
];
for (const o of ORGS) for (const p of o.personas) if (!p.correo.endsWith(".test")) throw new Error("Solo correos .test.");

async function main() {
  const db = new Client({ connectionString: URL_ADMIN });
  await db.connect();
  const hash = await hashPassword(CONTRASENA);
  try {
    await db.query("BEGIN");
    // Segunda llave de la 163: autorización de un solo uso (la consume el encendido, en esta misma transacción).
    const ya = (await db.query(`SELECT enabled FROM platform_modalities WHERE code = 'INDEPENDENT_PROVIDER'`)).rows[0]?.enabled === true;
    if (!ya) await db.query(`SELECT * FROM app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER', 'Rafa (autorización del 1-dic-2026)', 'Entorno temporal de integración con datos ficticios', 30)`);
    if (!ya) await db.query(`UPDATE platform_modalities SET enabled = true, note = 'Entorno temporal de integración (ficticio)', updated_at = now() WHERE code = 'INDEPENDENT_PROVIDER'`);
    for (const o of ORGS) {
      let org = (await db.query(`SELECT id FROM organizations WHERE name = $1`, [o.nombre])).rows[0]?.id as string | undefined;
      if (!org) org = (await db.query(`INSERT INTO organizations (name, organization_type, status) VALUES ($1, $2, 'active') RETURNING id`, [o.nombre, o.tipo])).rows[0].id as string;
      for (const p of o.personas) {
        let u = (await db.query(`SELECT id FROM users WHERE lower(email) = lower($1)`, [p.correo])).rows[0]?.id as string | undefined;
        if (!u) u = (await db.query(`INSERT INTO users (email, password_hash, status) VALUES ($1, $2, 'active') RETURNING id`, [p.correo, hash])).rows[0].id as string;
        let m = (await db.query(`SELECT id FROM organization_memberships WHERE user_id = $1 AND organization_id = $2`, [u, org])).rows[0]?.id as string | undefined;
        if (!m) m = (await db.query(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1, $2, 'active') RETURNING id`, [u, org])).rows[0].id as string;
        const roles = p.trabajadora && o.tipo === "INDEPENDENT_PROVIDER" ? [p.rol, "WORKER"] : [p.rol];
        for (const rol of roles) {
          await db.query(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id)
                          SELECT $1, $2, r.id FROM roles r WHERE r.code = $3
                           AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.organization_membership_id = $1 AND ur.role_id = r.id)`, [m, org, rol]);
        }
        if (p.trabajadora) {
          let w = (await db.query(`SELECT id FROM workers WHERE user_id = $1`, [u])).rows[0]?.id as string | undefined;
          if (!w) w = (await db.query(`INSERT INTO workers (user_id, display_name) VALUES ($1, $2) RETURNING id`, [u, p.trabajadora])).rows[0].id as string;
          await db.query(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role)
                          SELECT $1, $2, 'active', 'HHA' WHERE NOT EXISTS (SELECT 1 FROM organization_worker_memberships WHERE worker_id = $1 AND organization_id = $2)`, [w, org]);
        }
      }
      console.log(`[tmp] organización ficticia lista: ${o.nombre} (${o.tipo}), ${o.personas.length} persona(s)`);
    }
    await db.query("COMMIT");
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    await db.end();
  }
  console.log("[tmp] siembra ficticia completa (sin contraseñas en el registro).");
}
main().catch((e) => { console.error("[tmp] la siembra ficticia falló:", (e as Error).message); process.exit(1); });
