-- Migration 016: Form 2 Rate Provisioning Provenance & Batch Audit
-- Adds append-only public.form_2_rate_batches for documentary rate provenance,
-- extends public.admin_audit_log attribution to support 'CLI_RATE_PROVISION'
-- (with actor_user_id IS NULL), and enforces SELECT-only privileges for app_user
-- on form_2_rate_batches and form_2_rates under Option A / Architecture C.
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

CREATE TABLE IF NOT EXISTS public.form_2_rate_batches (
    id BIGSERIAL PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES public.schedules(id),
    batch_type VARCHAR(20) NOT NULL,
    circular_ref VARCHAR(255) NOT NULL,
    issued_by VARCHAR(255) NOT NULL,
    issued_date DATE NOT NULL,
    effective_date DATE NOT NULL,
    document_sha256 CHAR(64) NOT NULL,
    payload_sha256 CHAR(64) NOT NULL,
    rates_payload JSONB NOT NULL,
    approver_name VARCHAR(255) NOT NULL,
    approver_designation VARCHAR(255) NOT NULL,
    approval_ref VARCHAR(255) NOT NULL,
    approved_at TIMESTAMPTZ NOT NULL,
    operator_identity VARCHAR(255) NOT NULL,
    reason TEXT NOT NULL,
    db_session_user VARCHAR(63) NOT NULL DEFAULT SESSION_USER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_form2_rate_batches_type CHECK (
        batch_type IN ('INITIAL', 'REVISION', 'REMEDIATION')
    ),
    CONSTRAINT chk_form2_rate_batches_circular_not_empty CHECK (
        char_length(trim(circular_ref)) > 0
    ),
    CONSTRAINT chk_form2_rate_batches_issued_by_not_empty CHECK (
        char_length(trim(issued_by)) > 0
    ),
    CONSTRAINT chk_form2_rate_batches_doc_sha256 CHECK (
        document_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT chk_form2_rate_batches_payload_sha256 CHECK (
        payload_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT chk_form2_rate_batches_approver_not_empty CHECK (
        char_length(trim(approver_name)) > 0
        AND char_length(trim(approver_designation)) > 0
        AND char_length(trim(approval_ref)) > 0
    ),
    CONSTRAINT chk_form2_rate_batches_operator_not_empty CHECK (
        char_length(trim(operator_identity)) > 0
    ),
    CONSTRAINT chk_form2_rate_batches_reason_not_empty CHECK (
        char_length(trim(reason)) > 0
    )
);

CREATE INDEX IF NOT EXISTS idx_form_2_rate_batches_schedule_created
    ON public.form_2_rate_batches (schedule_id, created_at DESC, id DESC);

-- Extend admin_audit_log constraints to permit CLI_RATE_PROVISION (actor_user_id IS NULL)
-- without weakening APPLICATION attribution (actor_user_id IS NOT NULL).
ALTER TABLE public.admin_audit_log
    DROP CONSTRAINT IF EXISTS chk_admin_audit_attribution_type;

ALTER TABLE public.admin_audit_log
    ADD CONSTRAINT chk_admin_audit_attribution_type CHECK (
        actor_attribution_type IN ('APPLICATION', 'CLI_BOOTSTRAP', 'CLI_RECOVERY', 'CLI_RATE_PROVISION')
    );

ALTER TABLE public.admin_audit_log
    DROP CONSTRAINT IF EXISTS chk_admin_audit_actor_attribution;

ALTER TABLE public.admin_audit_log
    ADD CONSTRAINT chk_admin_audit_actor_attribution CHECK (
        (actor_attribution_type = 'APPLICATION' AND actor_user_id IS NOT NULL) OR
        (actor_attribution_type IN ('CLI_BOOTSTRAP', 'CLI_RECOVERY', 'CLI_RATE_PROVISION') AND actor_user_id IS NULL)
    );

-- Option A least-privilege grants:
-- app_user receives SELECT-only on form_2_rate_batches and form_2_rates.
-- Note: Under Architecture C, DB-owner runtime connections bypass DAC revocations.
REVOKE ALL ON public.form_2_rate_batches FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT ON public.form_2_rate_batches TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.form_2_rate_batches FROM app_user;
        REVOKE ALL ON SEQUENCE public.form_2_rate_batches_id_seq FROM app_user;

        GRANT SELECT ON public.form_2_rates TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.form_2_rates FROM app_user;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        GRANT SELECT ON public.form_2_rate_batches TO billing_func_owner;
    END IF;
END $$;
