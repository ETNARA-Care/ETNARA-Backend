import { sql, type Transaction } from "kysely";
import type { Database } from "../../config/db.js";

/**
 * DUET-B-012: reads of clinical information leave a row in audit_log, written in the same transaction as the read
 * (if the row cannot be written, the read fails: a clinical read is never served without its trace).
 * Only identifiers and counts: never names, allergies, document titles or notes. Writes are audited by database
 * triggers (migration 224). These rows are readable only by an agency administrator (restrictive policy, 224).
 */
export type ClinicalReadAction =
  | "CARE_RECIPIENT_RECORD_VIEWED"
  | "CARE_RECIPIENT_LIST_VIEWED"
  | "RESIDENT_DOCUMENTS_LISTED"
  | "RESIDENT_DOCUMENT_DOWNLOADED";

export async function auditClinicalRead(
  trx: Transaction<Database>,
  entry: {
    actorUserId: string;
    organizationId: string;
    action: ClinicalReadAction;
    entityType: "care_recipient" | "resident_document";
    entityId: string | null;
    detail?: Record<string, string | number | null>;
  }
): Promise<void> {
  await sql`
    INSERT INTO audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, new_value)
    VALUES (${entry.actorUserId}, ${entry.organizationId}, ${entry.organizationId}, ${entry.action}, ${entry.entityType},
            ${entry.entityId}, ${entry.detail ? JSON.stringify(entry.detail) : null}::jsonb)
  `.execute(trx);
}
