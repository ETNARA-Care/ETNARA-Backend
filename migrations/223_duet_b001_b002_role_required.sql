-- 223 · DUET-B-001 y DUET-B-002: en la base de datos, ser miembro de la agencia ya no basta; hace falta el rol.
--
-- DUET-B-001 (Media): las políticas de credentials, documents, document_versions y stored_files (archivos
-- profesionales) solo exigían que la persona del archivo estuviera activa en la agencia. Por eso cualquier cuidador
-- de esa agencia leía las credenciales, documentos y archivos (con storage_key) de sus compañeros, y podía marcar un
-- documento como verificado.
-- DUET-B-002 (Media): organizations y organization_settings tenían una política FOR ALL sin rol. Cualquier miembro,
-- también un cuidador o un familiar, podía renombrar, suspender o archivar su agencia.
--
-- Cambio: solo se AÑADEN políticas RESTRICTIVE (TO app_runtime) y una guarda. No se modifica ni se borra ninguna
-- política existente, así que nada de lo que hoy se deniega pasa a permitirse. El acceso final es el que ya había,
-- cortado por la nueva condición:
--   · credentials (lectura): la persona titular, la gestión de la agencia (ORGANIZATION_ADMIN o SUPERVISOR,
--     app_is_org_manager), una administración de establecimiento (ficha del personal, workforce.getWorkerProfile)
--     o la familia, solo para las credenciales que ya podía ver (app_family_visible_credential).
--   · credentials (escritura), documents, document_versions y stored_files de alcance PLATFORM_PROFESSIONAL
--     (todas las órdenes): la persona titular o la gestión de la agencia. Es el mismo criterio que la aplicación
--     (credentialing.service assertWorkerLinkedToOrg / assertCredentialUploadActor).
--   · documents.status: desde la aplicación (app_runtime), solo la gestión puede dejar un documento en un estado
--     distinto de 'presented' (verificado o rechazado). La aplicación solo escribe 'presented'.
--   · organizations (INSERT, UPDATE, DELETE): solo la plataforma (app_is_superadmin). La única escritura de la
--     aplicación es platformOrganizations.service, con contexto de plataforma. La lectura no cambia.
--   · organization_settings (INSERT, UPDATE, DELETE): la plataforma o la administración de esa agencia
--     (app_is_org_admin). La lectura no cambia.
--
-- Funciones sin argumentos entre paréntesis `(SELECT fn())`: se evalúan una vez por consulta. Son STABLE, devuelven
-- un solo valor y no lanzan errores.
--
-- Compatibilidad con 220 (#369): no toca shifts ni assignments; el orden entre 220 y 223 es indiferente.
-- Seguridad del cambio: cada política solo se crea si no existe. Si existe con el texto esperado, no se hace nada
-- (idempotente). Si existe con otro texto, la migración se detiene. Después de crearla se comprueba su texto (md5).
-- Además se comprueba que las políticas permisivas en las que se apoya siguen exactamente como se auditaron.
-- Pruebas: scripts/verifyDuetB001B002.ts. Reversión: ops/223_duet_b001_b002_role_required.rollback.sql.

CREATE OR REPLACE FUNCTION pg_temp.rls223_expect(t regclass, p name, q_md5 text, c_md5 text)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE q text; c text;
BEGIN
  SELECT md5(coalesce(pg_get_expr(polqual, polrelid), '')), md5(coalesce(pg_get_expr(polwithcheck, polrelid), ''))
    INTO q, c FROM pg_policy WHERE polrelid = t AND polname = p;
  IF NOT FOUND THEN RAISE EXCEPTION '223: falta la política % en %', p, t; END IF;
  IF q <> q_md5 OR c <> c_md5 THEN
    RAISE EXCEPTION '223: la política % en % no es la auditada (USING %, CHECK %): no se aplica', p, t, q, c;
  END IF;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.rls223_add(t regclass, p name, cmd text, using_expr text, check_expr text, q_md5 text, c_md5 text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE q text; c text; perm boolean; rcmd "char"; rroles name[];
  want "char" := CASE cmd WHEN 'SELECT' THEN 'r' WHEN 'INSERT' THEN 'a' WHEN 'UPDATE' THEN 'w' WHEN 'DELETE' THEN 'd' ELSE '*' END;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = t AND polname = p) THEN
    EXECUTE format('CREATE POLICY %I ON %s AS RESTRICTIVE FOR %s TO app_runtime%s%s', p, t, cmd,
      CASE WHEN using_expr IS NULL THEN '' ELSE format(' USING (%s)', using_expr) END,
      CASE WHEN check_expr IS NULL THEN '' ELSE format(' WITH CHECK (%s)', check_expr) END);
  END IF;
  SELECT md5(coalesce(pg_get_expr(polqual, polrelid), '')), md5(coalesce(pg_get_expr(polwithcheck, polrelid), '')),
         polpermissive, polcmd, ARRAY(SELECT rolname FROM pg_roles WHERE oid = ANY (polroles))
    INTO q, c, perm, rcmd, rroles FROM pg_policy WHERE polrelid = t AND polname = p;
  IF perm OR rroles <> ARRAY['app_runtime']::name[]
     OR rcmd <> want
     OR (q_md5 IS NOT NULL AND (q <> q_md5 OR c <> c_md5)) THEN
    RAISE EXCEPTION '223: la política % en % no es la esperada (USING %, CHECK %)', p, t, q, c;
  END IF;
  RETURN q || ' ' || c;
END $f$;

-- Políticas permisivas en las que se apoya 223 (tal como las auditó DUET; md5 del texto de Postgres).
SELECT pg_temp.rls223_expect('public.credentials', 'credentials_worker_scope', 'ffa15daf90796da15ad8000b09b8b0b2', 'd41d8cd98f00b204e9800998ecf8427e');
SELECT pg_temp.rls223_expect('public.documents', 'documents_worker_scope', 'e55a9abce22d295cd2220f549bccce52', 'd41d8cd98f00b204e9800998ecf8427e');
SELECT pg_temp.rls223_expect('public.document_versions', 'document_versions_explicit_access', '8a863ffd3632eb51830f7170c81bddea', 'd41d8cd98f00b204e9800998ecf8427e');
SELECT pg_temp.rls223_expect('public.stored_files', 'stored_files_professional_read', '5d531d5b69165de15114a3f9bc6c19e1', 'd41d8cd98f00b204e9800998ecf8427e');
SELECT pg_temp.rls223_expect('public.organizations', 'organizations_membership_required', '485e00576ac43383b5c46a80df56ff11', 'd41d8cd98f00b204e9800998ecf8427e');
SELECT pg_temp.rls223_expect('public.organization_settings', 'organization_settings_membership_required', 'faf03080d01bd97e2f1cd032aae568f6', 'd41d8cd98f00b204e9800998ecf8427e');

-- ------------------------------------------------------------------------------------------------ DUET-B-001
-- credentials: lectura (titular, gestión, administración de establecimiento, familia en lo que ya veía)
SELECT pg_temp.rls223_add('public.credentials', 'credentials_b001_read_role', 'SELECT',
  $e$(worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid))
     OR (SELECT app_is_org_manager()) OR (SELECT app_is_any_establishment_admin()) OR app_family_visible_credential(id)$e$,
  NULL, '39b2927bed425f1b0a83502b11e3f8b9', 'd41d8cd98f00b204e9800998ecf8427e');
-- credentials: escritura (titular o gestión)
SELECT pg_temp.rls223_add('public.credentials', 'credentials_b001_insert_role', 'INSERT', NULL,
  $e$(worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)) OR (SELECT app_is_org_manager())$e$,
  'd41d8cd98f00b204e9800998ecf8427e', 'c0804ec5f7fc88ebf86e09eddfd59dad');
SELECT pg_temp.rls223_add('public.credentials', 'credentials_b001_update_role', 'UPDATE',
  $e$(worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)) OR (SELECT app_is_org_manager())$e$,
  $e$(worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)) OR (SELECT app_is_org_manager())$e$,
  'c0804ec5f7fc88ebf86e09eddfd59dad', 'c0804ec5f7fc88ebf86e09eddfd59dad');
SELECT pg_temp.rls223_add('public.credentials', 'credentials_b001_delete_role', 'DELETE',
  $e$(worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)) OR (SELECT app_is_org_manager())$e$,
  NULL, 'c0804ec5f7fc88ebf86e09eddfd59dad', 'd41d8cd98f00b204e9800998ecf8427e');
-- documents: todas las órdenes (titular o gestión)
SELECT pg_temp.rls223_add('public.documents', 'documents_b001_holder_or_manager', 'ALL',
  $e$(worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)) OR (SELECT app_is_org_manager())$e$,
  NULL, 'c0804ec5f7fc88ebf86e09eddfd59dad', 'd41d8cd98f00b204e9800998ecf8427e');
-- document_versions: las del documento de la persona titular, o gestión
SELECT pg_temp.rls223_add('public.document_versions', 'document_versions_b001_holder_or_manager', 'ALL',
  $e$(SELECT app_is_org_manager()) OR EXISTS (SELECT 1 FROM documents d WHERE d.id = document_versions.document_id
     AND d.worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid))$e$,
  NULL, '456df9ce4b0c5172a1c0216102fb4e22', 'd41d8cd98f00b204e9800998ecf8427e');
-- stored_files: los archivos profesionales (PLATFORM_PROFESSIONAL), titular o gestión; los demás alcances no cambian
SELECT pg_temp.rls223_add('public.stored_files', 'stored_files_b001_professional_holder_or_manager', 'ALL',
  $e$(scope_type <> 'PLATFORM_PROFESSIONAL'::file_scope_enum)
     OR (owner_worker_id IN (SELECT w.id FROM workers w WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid))
     OR (SELECT app_is_org_manager())$e$,
  NULL, '724956d74bbd6f9395f654ac406e5ee4', 'd41d8cd98f00b204e9800998ecf8427e');

-- documents.status: desde la aplicación, solo la gestión verifica o rechaza (la aplicación solo escribe 'presented').
CREATE OR REPLACE FUNCTION public.app_document_status_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  -- Solo se restringe a la aplicación (también dentro de las funciones SECURITY DEFINER que llama), como
  -- app_credential_write_guard.
  IF current_user <> 'app_runtime' AND session_user <> 'app_runtime' THEN
    RETURN NEW;
  END IF;
  IF NEW.status <> 'presented'
     AND (TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status)
     AND NOT public.app_is_org_manager() THEN
    RAISE EXCEPTION 'DOCUMENT_REVIEW_MANAGER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.app_document_status_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS documents_b001_status_guard ON public.documents;
CREATE TRIGGER documents_b001_status_guard
  BEFORE INSERT OR UPDATE OF status ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.app_document_status_guard();

-- ------------------------------------------------------------------------------------------------ DUET-B-002
SELECT pg_temp.rls223_add('public.organizations', 'organizations_b002_insert_platform', 'INSERT', NULL,
  $e$(SELECT app_is_superadmin())$e$, 'd41d8cd98f00b204e9800998ecf8427e', '459cb0d66bcd14f53796f8bbca317d4f');
SELECT pg_temp.rls223_add('public.organizations', 'organizations_b002_update_platform', 'UPDATE',
  $e$(SELECT app_is_superadmin())$e$, $e$(SELECT app_is_superadmin())$e$,
  '459cb0d66bcd14f53796f8bbca317d4f', '459cb0d66bcd14f53796f8bbca317d4f');
SELECT pg_temp.rls223_add('public.organizations', 'organizations_b002_delete_platform', 'DELETE',
  $e$(SELECT app_is_superadmin())$e$, NULL, '459cb0d66bcd14f53796f8bbca317d4f', 'd41d8cd98f00b204e9800998ecf8427e');
SELECT pg_temp.rls223_add('public.organization_settings', 'organization_settings_b002_insert_admin', 'INSERT', NULL,
  $e$(SELECT app_is_superadmin()) OR (SELECT app_is_org_admin())$e$, 'd41d8cd98f00b204e9800998ecf8427e', '780849b2aef84cb7080e719dafceed90');
SELECT pg_temp.rls223_add('public.organization_settings', 'organization_settings_b002_update_admin', 'UPDATE',
  $e$(SELECT app_is_superadmin()) OR (SELECT app_is_org_admin())$e$, $e$(SELECT app_is_superadmin()) OR (SELECT app_is_org_admin())$e$,
  '780849b2aef84cb7080e719dafceed90', '780849b2aef84cb7080e719dafceed90');
SELECT pg_temp.rls223_add('public.organization_settings', 'organization_settings_b002_delete_admin', 'DELETE',
  $e$(SELECT app_is_superadmin()) OR (SELECT app_is_org_admin())$e$, NULL, '780849b2aef84cb7080e719dafceed90', 'd41d8cd98f00b204e9800998ecf8427e');
