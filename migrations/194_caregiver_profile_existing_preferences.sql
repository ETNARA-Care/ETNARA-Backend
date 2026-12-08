-- 194: ETNARA Perfil Profesional · PR 4 — perfil de cuidadores existentes, preferencias laborales, teléfono privado,
-- exportación de datos y purga de solicitudes de alta (7-dic-2026).
-- Plan aprobado por Rafa el 7-dic-2026 (decisiones P1–P6). Todo queda APAGADO.
--
-- Qué hace:
--   * P1: interruptor de plataforma CAREGIVER_PROFILE_EXISTING (apagado), independiente de CAREGIVER_PROFILE_SIGNUP.
--     Controla que una persona que YA es cuidadora (tiene su fila en workers) cree su perfil profesional desde su cuenta.
--   * worker_professional_profiles.origin admite EXISTING_ACCOUNT. app_caregiver_profile_create_existing crea el perfil
--     y sus preferencias del cuidador autenticado. Nunca crea usuarios, cuidadores, organizaciones, membresías ni roles,
--     ni toca turnos, credenciales de agencia o asignaciones.
--   * P4: teléfono de contacto opcional en el perfil (contact_phone): no único, no se usa para entrar y solo lo ve su dueña
--     (las políticas de la 190 ya limitan el perfil al dueño). users.phone NO se toca.
--   * P3: preferencias laborales en caregiver_preferences (entornos, tipo de empleo, disponibilidad, turnos de emergencia,
--     disponible para nuevas oportunidades). Privadas como el resto de la tabla. Ninguna función de elegibilidad,
--     SmartMatch, asignaciones ni Hogares las lee: no cambian la elegibilidad actual.
--   * P5: app_caregiver_export_my_data devuelve SOLO los datos de la persona autenticada. Excluye datos de terceros
--     (nombres o identificadores del personal de las organizaciones), notas internas de organizaciones, claves de
--     almacenamiento, hashes, tokens y contraseñas. Cada exportación queda en audit_log.
--   * Purga: app_caregiver_signup_purge borra solicitudes de alta vencidas, usadas o sustituidas hace más de 24 h (los
--     límites por hora de la 190 solo miran la última hora). La llama una tarea del backend apagada por defecto.
--
-- Qué NO hace:
--   * No redefine ninguna función de migraciones anteriores ni cambia políticas existentes.
--   * No cambia el autorregistro de la 190 (sigue detrás de CAREGIVER_PROFILE_SIGNUP).
--   * No toca SmartMatch, Hogares, Independientes, agencias, la cartera ni la autenticación.
-- Idempotente. Reversión: ops/194_caregiver_profile_existing_preferences.rollback.sql.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    RAISE EXCEPTION 'app_runtime role missing: refusing to apply 194 without the restricted runtime role';
  END IF;
  IF to_regclass('public.caregiver_wallet_org_verifications') IS NULL THEN
    RAISE EXCEPTION '194 requires 193';
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 1) Interruptor (P1)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.platform_feature_switches DROP CONSTRAINT IF EXISTS platform_feature_switches_code_check;
ALTER TABLE public.platform_feature_switches ADD CONSTRAINT platform_feature_switches_code_check
  CHECK (code IN ('CAREGIVER_PROFILE_SIGNUP', 'SHIFT_BOARD', 'CAREGIVER_WALLET', 'CAREGIVER_WALLET_VERIFICATION',
                  'CAREGIVER_PROFILE_EXISTING'));
INSERT INTO public.platform_feature_switches (code, enabled, note, updated_at)
VALUES ('CAREGIVER_PROFILE_EXISTING', false,
        '194: perfil profesional para cuidadores que ya tienen cuenta. Apagado hasta la aprobación legal y la autorización de Rafa.',
        '2026-12-07 00:00:00-04')
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- 2) Perfil: origen y teléfono privado (P4)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.worker_professional_profiles DROP CONSTRAINT IF EXISTS worker_professional_profiles_origin_check;
ALTER TABLE public.worker_professional_profiles ADD CONSTRAINT worker_professional_profiles_origin_check
  CHECK (origin IN ('SELF_SIGNUP', 'EXISTING_ACCOUNT'));
ALTER TABLE public.worker_professional_profiles ADD COLUMN IF NOT EXISTS contact_phone text NULL;
ALTER TABLE public.worker_professional_profiles DROP CONSTRAINT IF EXISTS worker_professional_profiles_contact_phone_check;
ALTER TABLE public.worker_professional_profiles ADD CONSTRAINT worker_professional_profiles_contact_phone_check
  CHECK (contact_phone IS NULL OR (contact_phone ~ '^\+?[0-9() .-]{7,24}$'
                                   AND char_length(regexp_replace(contact_phone, '[^0-9]', '', 'g')) BETWEEN 7 AND 15));
GRANT UPDATE (contact_phone) ON public.worker_professional_profiles TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 3) Preferencias laborales (P3): listas cerradas, sin repetidos, privadas
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_text_set_valid(p_values text[], p_allowed text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT p_values IS NOT NULL
     AND p_values <@ p_allowed
     AND cardinality(p_values) = (SELECT count(DISTINCT v) FROM unnest(p_values) AS v)
$$;
REVOKE ALL ON FUNCTION public.app_text_set_valid(text[], text[]) FROM PUBLIC;
-- Los CHECK se evalúan con los permisos de quien escribe (como los validadores de municipios de la 190).
GRANT EXECUTE ON FUNCTION public.app_text_set_valid(text[], text[]) TO app_runtime;

ALTER TABLE public.caregiver_preferences
  ADD COLUMN IF NOT EXISTS care_settings text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS employment_types text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS availability_periods text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS emergency_shifts boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS open_to_opportunities boolean NOT NULL DEFAULT false;
ALTER TABLE public.caregiver_preferences DROP CONSTRAINT IF EXISTS caregiver_preferences_care_settings_check;
ALTER TABLE public.caregiver_preferences ADD CONSTRAINT caregiver_preferences_care_settings_check
  CHECK (public.app_text_set_valid(care_settings, ARRAY['DOMICILIO', 'HOGAR_ENVEJECIENTES', 'CENTRO_DIURNO']::text[]));
ALTER TABLE public.caregiver_preferences DROP CONSTRAINT IF EXISTS caregiver_preferences_employment_types_check;
ALTER TABLE public.caregiver_preferences ADD CONSTRAINT caregiver_preferences_employment_types_check
  CHECK (public.app_text_set_valid(employment_types, ARRAY['TIEMPO_COMPLETO', 'TIEMPO_PARCIAL', 'POR_TURNOS']::text[]));
ALTER TABLE public.caregiver_preferences DROP CONSTRAINT IF EXISTS caregiver_preferences_availability_periods_check;
ALTER TABLE public.caregiver_preferences ADD CONSTRAINT caregiver_preferences_availability_periods_check
  CHECK (public.app_text_set_valid(availability_periods, ARRAY['DIURNA', 'NOCTURNA', 'FINES_DE_SEMANA']::text[]));
GRANT UPDATE (care_settings, employment_types, availability_periods, emergency_shifts, open_to_opportunities)
  ON public.caregiver_preferences TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 4) Alta del perfil desde una cuenta existente (P1)
-- ---------------------------------------------------------------------------------------------
-- Devuelve el worker_id. Errores: PROFILE_EXISTING_DISABLED, LEGAL_VERSION_MISMATCH, NOT_A_CAREGIVER,
-- ACCOUNT_CLOSURE_PENDING, PROFILE_EXISTS, INVALID_PROFILE_DATA.
CREATE OR REPLACE FUNCTION public.app_caregiver_profile_create_existing(
  p_municipality text, p_terms_version text, p_privacy_version text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_worker uuid;
BEGIN
  IF NOT public.app_platform_feature_enabled('CAREGIVER_PROFILE_EXISTING') THEN
    RAISE EXCEPTION 'PROFILE_EXISTING_DISABLED' USING ERRCODE = 'P0001';
  END IF;
  IF p_terms_version IS NULL OR p_terms_version IS DISTINCT FROM public.app_caregiver_approved_legal_version('TERMS')
     OR p_privacy_version IS NULL OR p_privacy_version IS DISTINCT FROM public.app_caregiver_approved_legal_version('PRIVACY') THEN
    RAISE EXCEPTION 'LEGAL_VERSION_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.app_pr_municipality_valid(p_municipality) THEN
    RAISE EXCEPTION 'INVALID_PROFILE_DATA' USING ERRCODE = '22023';
  END IF;
  -- Solo una persona que ya es cuidadora, con su cuenta activa (nunca se crea un registro de cuidador aquí).
  SELECT w.id INTO v_worker
    FROM public.workers AS w JOIN public.users AS u ON u.id = w.user_id
   WHERE w.user_id = v_user AND u.status = 'active';
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'NOT_A_CAREGIVER' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.caregiver_account_closures AS c WHERE c.worker_id = v_worker AND c.status = 'pending') THEN
    RAISE EXCEPTION 'ACCOUNT_CLOSURE_PENDING' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.worker_professional_profiles
    (worker_id, origin, residence_municipality, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at)
  VALUES (v_worker, 'EXISTING_ACCOUNT', p_municipality, p_terms_version, now(), p_privacy_version, now());
  INSERT INTO public.caregiver_preferences (worker_id) VALUES (v_worker) ON CONFLICT (worker_id) DO NOTHING;
  RETURN v_worker;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'PROFILE_EXISTS' USING ERRCODE = 'P0001';
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_profile_create_existing(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_caregiver_profile_create_existing(text, text, text) TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 5) Exportación de los datos propios (P5)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_caregiver_export_my_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
  v_worker uuid;
  v_result jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT w.id INTO v_worker FROM public.workers AS w WHERE w.user_id = v_user;
  IF v_worker IS NULL OR NOT EXISTS (SELECT 1 FROM public.worker_professional_profiles p WHERE p.worker_id = v_worker) THEN
    RAISE EXCEPTION 'PROFESSIONAL_PROFILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  SELECT jsonb_build_object(
    'format', 'etnara-caregiver-export/1',
    'generatedAt', now(),
    'notice', 'Datos personales de la persona titular de la cuenta. No incluye datos de terceros ni notas internas de organizaciones.',
    'account', (SELECT jsonb_build_object('email', u.email, 'createdAt', u.created_at) FROM public.users u WHERE u.id = v_user),
    'caregiver', (SELECT jsonb_build_object('displayName', w.display_name, 'createdAt', w.created_at) FROM public.workers w WHERE w.id = v_worker),
    'professionalProfile', (SELECT jsonb_build_object(
        'origin', p.origin, 'residenceMunicipality', p.residence_municipality, 'headlineRole', p.headline_role,
        'experienceBand', p.experience_band, 'languages', to_jsonb(p.languages), 'bio', p.bio, 'contactPhone', p.contact_phone,
        'termsVersion', p.terms_version, 'termsAcceptedAt', p.terms_accepted_at,
        'privacyVersion', p.privacy_version, 'privacyAcceptedAt', p.privacy_accepted_at,
        'createdAt', p.created_at, 'updatedAt', p.updated_at)
      FROM public.worker_professional_profiles p WHERE p.worker_id = v_worker),
    'experience', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'settingType', e.setting_type, 'roleLabel', e.role_label, 'placeName', e.place_name,
        'startYear', e.start_year, 'endYear', e.end_year, 'selfDeclared', e.self_declared) ORDER BY e.start_year, e.created_at)
      FROM public.worker_experience_entries e WHERE e.worker_id = v_worker), '[]'::jsonb),
    'preferences', (SELECT jsonb_build_object(
        'preferredMunicipalities', to_jsonb(c.preferred_municipalities), 'careSettings', to_jsonb(c.care_settings),
        'employmentTypes', to_jsonb(c.employment_types), 'availabilityPeriods', to_jsonb(c.availability_periods),
        'emergencyShifts', c.emergency_shifts, 'openToOpportunities', c.open_to_opportunities,
        'opportunityAlerts', c.opportunity_alerts, 'marketingOptIn', c.marketing_opt_in,
        'marketingConsentVersion', c.marketing_consent_version, 'marketingConsentAt', c.marketing_consent_at,
        'marketingWithdrawnAt', c.marketing_withdrawn_at)
      FROM public.caregiver_preferences c WHERE c.worker_id = v_worker),
    'availability', COALESCE((SELECT jsonb_agg(jsonb_build_object('weekday', s.weekday, 'start', s.start_time, 'end', s.end_time)
        ORDER BY s.weekday, s.start_time) FROM public.caregiver_availability_slots s WHERE s.worker_id = v_worker), '[]'::jsonb),
    'walletCredentials', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'credentialType', ct.code, 'issuingEntityName', cr.issuing_entity_name, 'issuedAt', cr.issued_at,
        'expiresAt', cr.expires_at, 'status', cr.status, 'createdAt', cr.created_at,
        'documents', COALESCE((SELECT jsonb_agg(jsonb_build_object('version', f.version, 'filename', f.original_filename,
              'contentType', f.content_type, 'sizeBytes', f.size_bytes, 'status', f.status, 'uploadedAt', f.created_at)
              ORDER BY f.version) FROM public.caregiver_wallet_files f WHERE f.credential_id = cr.id AND f.worker_id = v_worker), '[]'::jsonb))
        ORDER BY cr.created_at)
      FROM public.caregiver_wallet_credentials cr JOIN public.credential_types ct ON ct.id = cr.credential_type_id
      WHERE cr.worker_id = v_worker), '[]'::jsonb),
    'walletSharing', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'organization', o.name, 'credentialType', ct.code, 'scope', g.scope, 'consentVersion', g.consent_version,
        'grantedAt', g.granted_at, 'revokedAt', g.revoked_at, 'revokeReason', g.revoke_reason) ORDER BY g.granted_at)
      FROM public.caregiver_wallet_grants g
      JOIN public.organizations o ON o.id = g.organization_id
      JOIN public.caregiver_wallet_credentials cr ON cr.id = g.credential_id
      JOIN public.credential_types ct ON ct.id = cr.credential_type_id
      WHERE g.worker_id = v_worker), '[]'::jsonb),
    -- Historial de su cartera: qué pasó, cuándo y en qué organización; nunca quién del personal (dato de terceros).
    'walletActivity', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'event', ev.event, 'at', ev.created_at, 'organization', o.name,
        'byOrganization', ev.organization_id IS NOT NULL AND ev.actor_user_id IS DISTINCT FROM v_user) ORDER BY ev.created_at)
      FROM public.caregiver_wallet_events ev LEFT JOIN public.organizations o ON o.id = ev.organization_id
      WHERE ev.worker_id = v_worker), '[]'::jsonb),
    -- Verificaciones documentales: decisión, estado y organización; sin notas internas ni nombre del personal.
    'documentReviews', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'organization', o.name, 'kind', v.verification_kind, 'decision', v.decision, 'rejectionReason', v.rejection_reason,
        'verifiedAt', v.verified_at, 'invalidatedAt', v.invalidated_at, 'invalidationReason', v.invalidation_reason)
        ORDER BY v.verified_at)
      FROM public.caregiver_wallet_org_verifications v JOIN public.organizations o ON o.id = v.organization_id
      WHERE v.worker_id = v_worker), '[]'::jsonb),
    'accountClosure', (SELECT jsonb_build_object('status', c.status, 'requestedAt', c.requested_at, 'purgeAfter', c.purge_after,
        'cancelledAt', c.cancelled_at, 'completedAt', c.completed_at)
      FROM public.caregiver_account_closures c WHERE c.worker_id = v_worker)
  ) INTO v_result;

  INSERT INTO public.audit_log (actor_user_id, action, entity_type, entity_id, new_value)
  VALUES (v_user, 'CAREGIVER_DATA_EXPORTED', 'worker', v_worker, jsonb_build_object('format', 'etnara-caregiver-export/1'));
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_export_my_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_caregiver_export_my_data() TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 6) Purga de solicitudes de alta (pendiente de seguridad 1 de la 190)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_caregiver_signup_purge()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  WITH doomed AS (
    SELECT r.id FROM public.caregiver_signup_requests AS r
     WHERE r.created_at < now() - interval '24 hours'
       AND (r.kind = 'EXISTING_ACCOUNT'
            OR r.used_at IS NOT NULL OR r.superseded_at IS NOT NULL
            OR r.expires_at < now() - interval '24 hours')
     ORDER BY r.created_at
     LIMIT 5000
     FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.caregiver_signup_requests AS r USING doomed WHERE r.id = doomed.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION public.app_caregiver_signup_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_caregiver_signup_purge() TO app_runtime;

-- ---------------------------------------------------------------------------------------------
-- 7) Comprobación final (falla cerrada)
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.platform_feature_switches s WHERE s.enabled) THEN
    RAISE EXCEPTION '194: every platform switch must stay off';
  END IF;
  IF has_table_privilege('app_runtime', 'public.caregiver_signup_requests', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.platform_feature_switches', 'SELECT')
     OR has_table_privilege('app_runtime', 'public.worker_professional_profiles', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.worker_professional_profiles', 'DELETE')
     OR has_table_privilege('app_runtime', 'public.caregiver_preferences', 'INSERT')
     OR has_table_privilege('app_runtime', 'public.caregiver_preferences', 'DELETE')
     OR has_column_privilege('app_runtime', 'public.worker_professional_profiles', 'origin', 'UPDATE')
     OR has_column_privilege('app_runtime', 'public.worker_professional_profiles', 'worker_id', 'UPDATE')
     OR has_column_privilege('app_runtime', 'public.worker_professional_profiles', 'terms_version', 'UPDATE')
     OR has_column_privilege('app_runtime', 'public.caregiver_preferences', 'worker_id', 'UPDATE')
     OR has_function_privilege('public', 'public.app_caregiver_profile_create_existing(text, text, text)', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_caregiver_export_my_data()', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_caregiver_signup_purge()', 'EXECUTE')
     OR has_function_privilege('public', 'public.app_text_set_valid(text[], text[])', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_caregiver_profile_create_existing(text, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'public.app_caregiver_export_my_data()', 'EXECUTE') THEN
    RAISE EXCEPTION '194: unexpected runtime privilege';
  END IF;
  -- Las preferencias nuevas no las lee ninguna función de elegibilidad, SmartMatch, asignaciones ni Hogares.
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname NOT IN ('app_caregiver_export_my_data')
                AND (p.prosrc ~ '\mcare_settings\M' OR p.prosrc ~ '\memployment_types\M' OR p.prosrc ~ '\mavailability_periods\M'
                     OR p.prosrc ~ '\memergency_shifts\M' OR p.prosrc ~ '\mopen_to_opportunities\M')) THEN
    RAISE EXCEPTION '194: a database function reads the new caregiver preferences';
  END IF;
END $$;
