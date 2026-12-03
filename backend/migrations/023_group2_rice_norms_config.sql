-- ============================================================================
-- Migration: 023_group2_rice_norms_config.sql
-- Description: Add persistent, editable Group 2 rice norms (rice_g2_mother,
--              rice_g2_child) to public.app_rate_configurations and update
--              fn_save_app_rate_config without leaving obsolete overloads.
-- ============================================================================

ALTER TABLE public.app_rate_configurations
    ADD COLUMN IF NOT EXISTS rice_g2_mother NUMERIC(10,3) NOT NULL DEFAULT 0.750 CHECK (rice_g2_mother >= 0),
    ADD COLUMN IF NOT EXISTS rice_g2_child NUMERIC(10,3) NOT NULL DEFAULT 0.750 CHECK (rice_g2_child >= 0);

-- Drop old 9-argument overload so callers cannot bypass Group 2 validation/persistence
DROP FUNCTION IF EXISTS public.fn_save_app_rate_config(
    INTEGER, INTEGER, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB
);

CREATE OR REPLACE FUNCTION public.fn_save_app_rate_config(
    p_schedule_id INTEGER,
    p_expected_version INTEGER,
    p_actor_user_id INTEGER,
    p_rice_mother NUMERIC(10,3),
    p_rice_child NUMERIC(10,3),
    p_rice_g2_mother NUMERIC(10,3),
    p_rice_g2_child NUMERIC(10,3),
    p_dal_group2_person NUMERIC(10,3),
    p_oil_person_ml NUMERIC(10,2),
    p_salt_person NUMERIC(10,3),
    p_form2_rates JSONB
) RETURNS TABLE(new_version INTEGER, updated_at TIMESTAMPTZ) AS $$
DECLARE
    v_existing RECORD;
    v_actor_active BOOLEAN := FALSE;
    v_prev_config JSONB;
    v_new_config JSONB;
    v_next_version INTEGER;
    v_updated_at TIMESTAMPTZ;
BEGIN
    SELECT EXISTS (
        SELECT 1
        FROM public.users
        WHERE id = p_actor_user_id
          AND is_active = TRUE
    ) INTO v_actor_active;

    IF NOT v_actor_active THEN
        RAISE EXCEPTION 'INACTIVE_OR_MISSING_ACTOR: Actor user % is missing or inactive', p_actor_user_id;
    END IF;

    IF p_rice_mother IS NULL OR p_rice_mother < 0
       OR p_rice_child IS NULL OR p_rice_child < 0
       OR p_rice_g2_mother IS NULL OR p_rice_g2_mother < 0
       OR p_rice_g2_child IS NULL OR p_rice_g2_child < 0
       OR p_dal_group2_person IS NULL OR p_dal_group2_person < 0
       OR p_oil_person_ml IS NULL OR p_oil_person_ml < 0
       OR p_salt_person IS NULL OR p_salt_person < 0 THEN
        RAISE EXCEPTION 'INVALID_RATE_CONFIG: Form 1 weights must be non-null non-negative numbers';
    END IF;

    IF p_form2_rates IS NULL
       OR jsonb_typeof(p_form2_rates) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_form2_rates) <> 6 THEN
        RAISE EXCEPTION 'INVALID_RATE_CONFIG: p_form2_rates must be a JSON array of exactly 6 slots';
    END IF;

    SELECT *
    INTO v_existing
    FROM public.app_rate_configurations
    WHERE schedule_id = p_schedule_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'MISSING_RATE_CONFIG: No active rate configuration for schedule %', p_schedule_id;
    END IF;

    IF v_existing.version <> p_expected_version THEN
        RAISE EXCEPTION 'STALE_RATE_CONFIG_VERSION: Expected version %, found %', p_expected_version, v_existing.version;
    END IF;

    v_prev_config := jsonb_build_object(
        'form1', jsonb_build_object(
            'rice_mother', v_existing.rice_mother,
            'rice_child', v_existing.rice_child,
            'rice_g2_mother', v_existing.rice_g2_mother,
            'rice_g2_child', v_existing.rice_g2_child,
            'dal_group2_person', v_existing.dal_group2_person,
            'oil_person_ml', v_existing.oil_person_ml,
            'salt_person', v_existing.salt_person
        ),
        'form2', v_existing.form2_rates
    );

    v_new_config := jsonb_build_object(
        'form1', jsonb_build_object(
            'rice_mother', p_rice_mother,
            'rice_child', p_rice_child,
            'rice_g2_mother', p_rice_g2_mother,
            'rice_g2_child', p_rice_g2_child,
            'dal_group2_person', p_dal_group2_person,
            'oil_person_ml', p_oil_person_ml,
            'salt_person', p_salt_person
        ),
        'form2', p_form2_rates
    );

    v_next_version := v_existing.version + 1;
    v_updated_at := NOW();

    UPDATE public.app_rate_configurations
    SET version = v_next_version,
        rice_mother = p_rice_mother,
        rice_child = p_rice_child,
        rice_g2_mother = p_rice_g2_mother,
        rice_g2_child = p_rice_g2_child,
        dal_group2_person = p_dal_group2_person,
        oil_person_ml = p_oil_person_ml,
        salt_person = p_salt_person,
        form2_rates = p_form2_rates,
        updated_by_user_id = p_actor_user_id,
        updated_at = v_updated_at
    WHERE schedule_id = p_schedule_id;

    INSERT INTO public.app_rate_config_history (
        schedule_id, version, actor_user_id, previous_config, new_config, changed_at
    ) VALUES (
        p_schedule_id, v_next_version, p_actor_user_id, v_prev_config, v_new_config, v_updated_at
    );

    RETURN QUERY SELECT v_next_version, v_updated_at;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

ALTER FUNCTION public.fn_save_app_rate_config(
    INTEGER, INTEGER, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB
) OWNER TO billing_func_owner;

REVOKE ALL ON FUNCTION public.fn_save_app_rate_config(
    INTEGER, INTEGER, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB
) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT EXECUTE ON FUNCTION public.fn_save_app_rate_config(
            INTEGER, INTEGER, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB
        ) TO app_user;
    END IF;
END $$;
