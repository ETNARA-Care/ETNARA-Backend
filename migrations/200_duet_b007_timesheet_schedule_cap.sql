-- Migration 200 (auditoría integral Duet, 12-dic-2026): DUET-B-007, C9.05.
--
-- B-007: the hours of a timesheet were check-out minus check-in, whatever those times were.
-- A caregiver who started a shift early, or recorded a visit with a device time far before
-- the schedule, produced a timesheet of 1800-2400 minutes for a 4 h shift, and the agency's
-- approval with no figure took those minutes to payroll and billing.
--
-- Now the timesheet only counts the part of the real visit that falls inside the scheduled
-- shift, with a 15-minute tolerance on each side (the same 15 minutes billing already uses):
--   payable = [max(check-in, start - 15 min), min(check-out, end + 15 min)]
-- * timesheets.check_in_at / check_out_at / recorded_minutes hold that payable interval, so
--   payroll periods (by check_in_at) and billing segments (by the interval) never fall
--   outside the shift;
-- * the real times are kept in the new columns actual_check_in_at / actual_check_out_at
--   (and, as before, in verification_events, which is the record of the visit);
-- * when the real visit was longer than the payable interval the database audits it
--   (TIMESHEET_CLAMPED_TO_SCHEDULE, real and payable minutes) and, beyond 30 minutes of
--   difference, the managers are asked to review the hours (TIMESHEET_NEEDS_REVIEW);
-- * when nothing of the real visit falls inside the shift (e.g. started and finished before
--   it), no automatic timesheet is created: the managers are asked to review the hours
--   (TIMESHEET_NEEDS_REVIEW) and it is audited (TIMESHEET_SKIPPED_OUTSIDE_SCHEDULE), the same
--   way 114 handles visits longer than 48 h.
--
-- C9.05: approved minutes may not exceed the recorded (payable) minutes. The only exception
-- is the agency paying real time beyond the schedule, never more than the real visit; the
-- service requires a note and an approver other than the caregiver for it (audited by the
-- finance events). The constraint is NOT VALID: it applies to every new approval and leaves
-- existing rows untouched (no data is modified by this migration).
--
-- Every other rule of 058/114 is unchanged: caller context and authority checks, check-out
-- after check-in, accepted assignment, rate snapshot, idempotent per shift and membership,
-- grants for app_runtime only. Rollback: ops/200_duet_b007_timesheet_schedule_cap.rollback.sql.

ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS actual_check_in_at timestamptz NULL;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS actual_check_out_at timestamptz NULL;

ALTER TABLE timesheets DROP CONSTRAINT IF EXISTS timesheets_approved_within_recorded;
ALTER TABLE timesheets ADD CONSTRAINT timesheets_approved_within_recorded CHECK (
    approved_minutes IS NULL
    OR approved_minutes <= recorded_minutes
    -- Paying beyond the recorded minutes needs the real visit (actual_*), which only
    -- timesheets created from 200 on have. Pending timesheets created before 200, or by a
    -- correction, can be approved up to their recorded minutes and no more (VERIF-A O-1).
    -- Approved rows are immutable (118), so NOT VALID never blocks an existing approval.
    OR (actual_check_in_at IS NOT NULL
        AND actual_check_out_at IS NOT NULL
        AND approved_minutes <= ceil(extract(epoch FROM (actual_check_out_at - actual_check_in_at)) / 60))
) NOT VALID;

CREATE OR REPLACE FUNCTION app_record_timesheet_from_checkout(
    p_actor_user_id uuid,
    p_organization_id uuid,
    p_shift_id uuid,
    p_membership_id uuid,
    p_check_in_at timestamptz,
    p_check_out_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_timesheet_id uuid;
    v_inserted_id uuid;
    v_scheduled_start timestamptz;
    v_scheduled_end timestamptz;
    v_pay_in timestamptz;
    v_pay_out timestamptz;
    v_real_minutes integer;
    v_pay_minutes integer;
BEGIN
    IF p_organization_id IS DISTINCT FROM NULLIF(current_setting('app.current_org_id', true), '')::uuid
       OR p_actor_user_id IS DISTINCT FROM NULLIF(current_setting('app.current_user_id', true), '')::uuid THEN
        RAISE EXCEPTION 'invalid timesheet context';
    END IF;

    IF NOT app_is_org_manager() AND NOT EXISTS (
        SELECT 1
        FROM organization_worker_memberships membership
        JOIN workers worker ON worker.id = membership.worker_id
        WHERE membership.id = p_membership_id
          AND membership.organization_id = p_organization_id
          AND membership.status = 'active'
          AND worker.user_id = p_actor_user_id
    ) THEN
        RAISE EXCEPTION 'timesheet checkout forbidden';
    END IF;

    IF p_check_out_at <= p_check_in_at THEN
        RAISE EXCEPTION 'invalid timesheet window';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM assignments assignment
        WHERE assignment.organization_id = p_organization_id
          AND assignment.shift_id = p_shift_id
          AND assignment.organization_worker_membership_id = p_membership_id
          AND assignment.response_status = 'accepted'
    ) THEN
        RAISE EXCEPTION 'accepted assignment required for timesheet';
    END IF;

    SELECT shift.scheduled_start, shift.scheduled_end INTO v_scheduled_start, v_scheduled_end
    FROM shifts shift
    WHERE shift.id = p_shift_id AND shift.organization_id = p_organization_id;

    -- 200 (B-007): only the part of the real visit inside the shift (± 15 min) counts.
    v_pay_in := GREATEST(p_check_in_at, v_scheduled_start - interval '15 minutes');
    v_pay_out := LEAST(p_check_out_at, v_scheduled_end + interval '15 minutes');
    v_real_minutes := round(extract(epoch FROM (p_check_out_at - p_check_in_at)) / 60)::integer;

    IF v_pay_out <= v_pay_in THEN
        PERFORM app_notify_shift_managers(p_organization_id, p_shift_id, 'TIMESHEET_NEEDS_REVIEW');
        INSERT INTO audit_log (
            actor_user_id, organization_id, target_organization_id,
            action, entity_type, entity_id, new_value
        ) VALUES (
            p_actor_user_id, p_organization_id, p_organization_id,
            'TIMESHEET_SKIPPED_OUTSIDE_SCHEDULE', 'shift', p_shift_id,
            jsonb_build_object('membershipId', p_membership_id, 'realMinutes', v_real_minutes,
                               'checkInAt', p_check_in_at, 'checkOutAt', p_check_out_at)
        );
        RETURN NULL;
    END IF;

    v_pay_minutes := GREATEST(1, round(extract(epoch FROM (v_pay_out - v_pay_in)) / 60)::integer);

    -- 114: longer than 48 h -> no automatic timesheet; the agency reviews it.
    IF extract(epoch FROM (v_pay_out - v_pay_in)) > 172800 THEN
        PERFORM app_notify_shift_managers(p_organization_id, p_shift_id, 'TIMESHEET_NEEDS_REVIEW');
        INSERT INTO audit_log (
            actor_user_id, organization_id, target_organization_id,
            action, entity_type, entity_id, new_value
        ) VALUES (
            p_actor_user_id, p_organization_id, p_organization_id,
            'TIMESHEET_SKIPPED_LONG_VISIT', 'shift', p_shift_id,
            jsonb_build_object('membershipId', p_membership_id, 'minutes', v_pay_minutes)
        );
        RETURN NULL;
    END IF;

    v_timesheet_id := gen_random_uuid();
    INSERT INTO timesheets (
        id, organization_id, shift_id, assignment_id,
        organization_worker_membership_id, care_recipient_id,
        check_in_at, check_out_at, recorded_minutes,
        actual_check_in_at, actual_check_out_at,
        pay_rate_cents_snapshot, bill_rate_cents_snapshot, currency
    )
    SELECT
        v_timesheet_id,
        assignment.organization_id,
        assignment.shift_id,
        assignment.id,
        assignment.organization_worker_membership_id,
        shift.care_recipient_id,
        v_pay_in,
        v_pay_out,
        v_pay_minutes,
        p_check_in_at,
        p_check_out_at,
        rate.pay_rate_cents,
        rate.bill_rate_cents,
        COALESCE(rate.currency, 'USD')
    FROM assignments assignment
    JOIN shifts shift
      ON shift.id = assignment.shift_id AND shift.organization_id = assignment.organization_id
    LEFT JOIN worker_financial_rates rate
      ON rate.organization_worker_membership_id = assignment.organization_worker_membership_id
    WHERE assignment.organization_id = p_organization_id
      AND assignment.shift_id = p_shift_id
      AND assignment.organization_worker_membership_id = p_membership_id
      AND assignment.response_status = 'accepted'
    ORDER BY assignment.responded_at DESC NULLS LAST, assignment.created_at DESC
    LIMIT 1
    ON CONFLICT (organization_id, shift_id, organization_worker_membership_id) DO NOTHING
    RETURNING id INTO v_inserted_id;

    IF v_inserted_id IS NOT NULL THEN
        INSERT INTO audit_log (
            actor_user_id, organization_id, target_organization_id,
            action, entity_type, entity_id, new_value
        ) VALUES (
            p_actor_user_id, p_organization_id, p_organization_id,
            'TIMESHEET_CREATED', 'timesheet', v_inserted_id,
            jsonb_build_object('shiftId', p_shift_id, 'membershipId', p_membership_id)
        );
        IF v_pay_in <> p_check_in_at OR v_pay_out <> p_check_out_at THEN
            -- R-B007-3: more than 30 min outside the shift (e.g. a visit left open, or started
            -- well before the schedule) is flagged to the managers for review.
            IF v_real_minutes - v_pay_minutes > 30 THEN
                PERFORM app_notify_shift_managers(p_organization_id, p_shift_id, 'TIMESHEET_NEEDS_REVIEW');
            END IF;
            INSERT INTO audit_log (
                actor_user_id, organization_id, target_organization_id,
                action, entity_type, entity_id, new_value
            ) VALUES (
                p_actor_user_id, p_organization_id, p_organization_id,
                'TIMESHEET_CLAMPED_TO_SCHEDULE', 'timesheet', v_inserted_id,
                jsonb_build_object('shiftId', p_shift_id, 'membershipId', p_membership_id,
                                   'realMinutes', v_real_minutes, 'recordedMinutes', v_pay_minutes)
            );
        END IF;
        RETURN v_inserted_id;
    END IF;

    SELECT id INTO v_timesheet_id
    FROM timesheets
    WHERE organization_id = p_organization_id
      AND shift_id = p_shift_id
      AND organization_worker_membership_id = p_membership_id;

    IF v_timesheet_id IS NULL THEN
        RAISE EXCEPTION 'accepted assignment required for timesheet';
    END IF;
    RETURN v_timesheet_id;
END;
$$;

REVOKE ALL ON FUNCTION app_record_timesheet_from_checkout(uuid, uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_record_timesheet_from_checkout(uuid, uuid, uuid, uuid, timestamptz, timestamptz) TO app_runtime;

-- R-B007-4: a check-out on a shift whose scheduled end has passed left the shift
-- «in_progress» while the agency and the family had already been told it was completed.
-- Once the visit is closed the caregiver no longer matches shifts_worker_assigned_status
-- (081: access ends with the schedule) nor shifts_worker_open_visit_status (131: needs an
-- open visit), so the code's UPDATE silently touched no row. This helper completes the shift
-- only for the caregiver who just closed their own visit on it, when nobody is still on it.
CREATE OR REPLACE FUNCTION public.app_complete_shift_after_own_checkout(p_shift_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_org uuid := NULLIF(current_setting('app.current_org_id', true), '')::uuid;
    v_updated integer;
BEGIN
    IF v_org IS NULL OR NOT public.app_has_active_membership() THEN
        RETURN false;
    END IF;
    -- The caller closed their own visit on this shift (their latest event is a check-out).
    IF NOT EXISTS (
        SELECT 1
        FROM public.verification_events co
        WHERE co.shift_id = p_shift_id
          AND co.organization_id = v_org
          AND co.event_type = 'check_out'
          AND public.app_is_own_worker_membership(co.organization_worker_membership_id)
          AND NOT EXISTS (
              SELECT 1 FROM public.verification_events ci
              WHERE ci.shift_id = co.shift_id AND ci.organization_id = co.organization_id
                AND ci.organization_worker_membership_id = co.organization_worker_membership_id
                AND ci.event_type = 'check_in' AND ci.occurred_at > co.occurred_at)
    ) THEN
        RETURN false;
    END IF;
    -- Nobody else is still on the shift.
    IF EXISTS (
        SELECT 1 FROM public.verification_events ve1
        WHERE ve1.shift_id = p_shift_id AND ve1.organization_id = v_org AND ve1.event_type = 'check_in'
          AND NOT EXISTS (
              SELECT 1 FROM public.verification_events ve2
              WHERE ve2.shift_id = ve1.shift_id
                AND ve2.organization_worker_membership_id = ve1.organization_worker_membership_id
                AND ve2.event_type = 'check_out' AND ve2.occurred_at > ve1.occurred_at)
    ) THEN
        RETURN false;
    END IF;
    UPDATE public.shifts SET status = 'completed', updated_at = now()
    WHERE id = p_shift_id AND organization_id = v_org AND status = 'in_progress';
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.app_complete_shift_after_own_checkout(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_complete_shift_after_own_checkout(uuid) TO app_runtime;
