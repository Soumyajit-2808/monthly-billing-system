-- Migration 017: Documentary Evidence Governance Foundation (Form 1 & Form 2)
-- Adds global documentary_evidence, append-only documentary_evidence_events,
-- schedule-specific form_1_norm_sets, schedule_evidence_bindings, and
-- schedule_active_governance; extends form_2_rate_batches with explicit
-- provenance_classification and evidence_id linkage.
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

-- 1. Global Documentary Evidence Registry
CREATE TABLE IF NOT EXISTS public.documentary_evidence (
    id BIGSERIAL PRIMARY KEY,
    scope VARCHAR(20) NOT NULL,
    evidence_status VARCHAR(20) NOT NULL DEFAULT 'UNVERIFIED',
    issuing_authority VARCHAR(255) NOT NULL,
    document_ref VARCHAR(255) NOT NULL,
    issue_date DATE NOT NULL,
    effective_date DATE NOT NULL,
    document_sha256 CHAR(64) NOT NULL,
    registered_by_operator VARCHAR(255) NOT NULL,
    registration_reason TEXT NOT NULL,
    approver_name VARCHAR(255),
    approver_designation VARCHAR(255),
    approval_ref VARCHAR(255),
    approved_at TIMESTAMPTZ,
    verified_by_operator VARCHAR(255),
    rejection_reason TEXT,
    rejected_by_operator VARCHAR(255),
    rejected_at TIMESTAMPTZ,
    db_session_user VARCHAR(63) NOT NULL DEFAULT SESSION_USER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status_updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_doc_evidence_scope CHECK (
        scope IN ('FORM_1_NORMS', 'FORM_2_RATES', 'COMBINED')
    ),
    CONSTRAINT chk_doc_evidence_status CHECK (
        evidence_status IN ('UNVERIFIED', 'VERIFIED', 'REJECTED')
    ),
    CONSTRAINT chk_doc_evidence_authority_not_empty CHECK (
        char_length(trim(issuing_authority)) > 0
    ),
    CONSTRAINT chk_doc_evidence_ref_not_empty CHECK (
        char_length(trim(document_ref)) > 0
    ),
    CONSTRAINT chk_doc_evidence_effective_after_issue CHECK (
        effective_date >= issue_date
    ),
    CONSTRAINT chk_doc_evidence_sha256 CHECK (
        document_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT chk_doc_evidence_operator_not_empty CHECK (
        char_length(trim(registered_by_operator)) > 0
        AND char_length(trim(registration_reason)) > 0
    ),
    CONSTRAINT chk_doc_evidence_verified_fields CHECK (
        evidence_status <> 'VERIFIED' OR (
            approver_name IS NOT NULL AND char_length(trim(approver_name)) > 0
            AND approver_designation IS NOT NULL AND char_length(trim(approver_designation)) > 0
            AND approval_ref IS NOT NULL AND char_length(trim(approval_ref)) > 0
            AND approved_at IS NOT NULL
            AND verified_by_operator IS NOT NULL AND char_length(trim(verified_by_operator)) > 0
            AND LOWER(TRIM(approver_name)) <> LOWER(TRIM(registered_by_operator))
        )
    ),
    CONSTRAINT chk_doc_evidence_rejected_fields CHECK (
        evidence_status <> 'REJECTED' OR (
            rejection_reason IS NOT NULL AND char_length(trim(rejection_reason)) > 0
            AND rejected_by_operator IS NOT NULL AND char_length(trim(rejected_by_operator)) > 0
            AND rejected_at IS NOT NULL
        )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_doc_evidence_identity
    ON public.documentary_evidence (
        scope,
        LOWER(TRIM(issuing_authority)),
        LOWER(TRIM(document_ref)),
        document_sha256
    );

-- Enforce immutable header metadata and valid UNVERIFIED -> VERIFIED | REJECTED transitions
CREATE OR REPLACE FUNCTION public.fn_enforce_doc_evidence_immutability()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'DOC_EVIDENCE_IMMUTABLE: Deletion of documentary_evidence records is prohibited.';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.scope IS DISTINCT FROM OLD.scope
       OR NEW.issuing_authority IS DISTINCT FROM OLD.issuing_authority
       OR NEW.document_ref IS DISTINCT FROM OLD.document_ref
       OR NEW.issue_date IS DISTINCT FROM OLD.issue_date
       OR NEW.effective_date IS DISTINCT FROM OLD.effective_date
       OR NEW.document_sha256 IS DISTINCT FROM OLD.document_sha256
       OR NEW.registered_by_operator IS DISTINCT FROM OLD.registered_by_operator
       OR NEW.registration_reason IS DISTINCT FROM OLD.registration_reason
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'DOC_EVIDENCE_HEADER_IMMUTABLE: Header metadata on documentary_evidence cannot be modified.';
    END IF;

    IF OLD.evidence_status <> 'UNVERIFIED' THEN
        RAISE EXCEPTION 'INVALID_EVIDENCE_TRANSITION: Cannot transition documentary_evidence from % to %.',
            OLD.evidence_status, NEW.evidence_status;
    END IF;

    IF NEW.evidence_status NOT IN ('VERIFIED', 'REJECTED') THEN
        RAISE EXCEPTION 'INVALID_EVIDENCE_TRANSITION: Invalid target status % from UNVERIFIED.',
            NEW.evidence_status;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_doc_evidence_immutability ON public.documentary_evidence;
CREATE TRIGGER trg_doc_evidence_immutability
    BEFORE UPDATE OR DELETE ON public.documentary_evidence
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_enforce_doc_evidence_immutability();

-- 2. Append-Only Documentary Evidence Lifecycle Events
CREATE TABLE IF NOT EXISTS public.documentary_evidence_events (
    id BIGSERIAL PRIMARY KEY,
    evidence_id BIGINT NOT NULL REFERENCES public.documentary_evidence(id),
    from_status VARCHAR(20),
    to_status VARCHAR(20) NOT NULL,
    actor_identity VARCHAR(255) NOT NULL,
    reason TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    db_session_user VARCHAR(63) NOT NULL DEFAULT SESSION_USER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_doc_evidence_events_from_status CHECK (
        from_status IS NULL OR from_status IN ('UNVERIFIED', 'VERIFIED', 'REJECTED')
    ),
    CONSTRAINT chk_doc_evidence_events_to_status CHECK (
        to_status IN ('UNVERIFIED', 'VERIFIED', 'REJECTED')
    ),
    CONSTRAINT chk_doc_evidence_events_actor_not_empty CHECK (
        char_length(trim(actor_identity)) > 0
        AND char_length(trim(reason)) > 0
    )
);

CREATE INDEX IF NOT EXISTS idx_doc_evidence_events_evidence_created
    ON public.documentary_evidence_events (evidence_id, created_at ASC, id ASC);

CREATE OR REPLACE FUNCTION public.fn_enforce_doc_evidence_events_append_only()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'DOC_EVIDENCE_EVENTS_APPEND_ONLY: % on documentary_evidence_events is prohibited.', TG_OP;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_doc_evidence_events_no_update_delete ON public.documentary_evidence_events;
CREATE TRIGGER trg_doc_evidence_events_no_update_delete
    BEFORE UPDATE OR DELETE ON public.documentary_evidence_events
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_enforce_doc_evidence_events_append_only();

DROP TRIGGER IF EXISTS trg_doc_evidence_events_no_truncate ON public.documentary_evidence_events;
CREATE TRIGGER trg_doc_evidence_events_no_truncate
    BEFORE TRUNCATE ON public.documentary_evidence_events
    FOR EACH STATEMENT
    EXECUTE FUNCTION public.fn_enforce_doc_evidence_events_append_only();

-- 3. Schedule-Specific Form 1 Norm Sets (Evidence-Linked)
CREATE TABLE IF NOT EXISTS public.form_1_norm_sets (
    id BIGSERIAL PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES public.schedules(id),
    evidence_id BIGINT NOT NULL REFERENCES public.documentary_evidence(id),
    rice_mother NUMERIC(10,3) NOT NULL CHECK (rice_mother >= 0),
    rice_child NUMERIC(10,3) NOT NULL CHECK (rice_child >= 0),
    dal_group2_person NUMERIC(10,3) NOT NULL CHECK (dal_group2_person >= 0),
    oil_person_ml NUMERIC(10,2) NOT NULL CHECK (oil_person_ml >= 0),
    salt_person NUMERIC(10,3) NOT NULL CHECK (salt_person >= 0),
    dal_applicable_groups JSONB NOT NULL DEFAULT '["GROUP_2"]'::jsonb,
    norms_sha256 CHAR(64) NOT NULL CHECK (norms_sha256 ~ '^[0-9a-f]{64}$'),
    created_by_operator VARCHAR(255) NOT NULL CHECK (char_length(trim(created_by_operator)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT uq_form_1_norm_sets_id_schedule UNIQUE (id, schedule_id)
);

CREATE INDEX IF NOT EXISTS idx_form_1_norm_sets_schedule_created
    ON public.form_1_norm_sets (schedule_id, created_at DESC, id DESC);

-- 4. Extend form_2_rate_batches with explicit legacy classification & evidence linkage
ALTER TABLE public.form_2_rate_batches
    ADD COLUMN IF NOT EXISTS evidence_id BIGINT REFERENCES public.documentary_evidence(id);

ALTER TABLE public.form_2_rate_batches
    ADD COLUMN IF NOT EXISTS provenance_classification VARCHAR(30);

-- Classify pre-existing batches explicitly without relying on created_at timestamps
UPDATE public.form_2_rate_batches
SET provenance_classification = 'LEGACY_UNVERIFIED'
WHERE provenance_classification IS NULL
  AND evidence_id IS NULL;

UPDATE public.form_2_rate_batches
SET provenance_classification = 'VERIFIED_EVIDENCE'
WHERE provenance_classification IS NULL
  AND evidence_id IS NOT NULL;

ALTER TABLE public.form_2_rate_batches
    ALTER COLUMN provenance_classification SET DEFAULT 'UNLINKED_PROVISIONING';

ALTER TABLE public.form_2_rate_batches
    ALTER COLUMN provenance_classification SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.form_2_rate_batches'::regclass
          AND conname = 'chk_form2_rate_batches_prov_classification'
    ) THEN
        ALTER TABLE public.form_2_rate_batches
            ADD CONSTRAINT chk_form2_rate_batches_prov_classification CHECK (
                provenance_classification IN ('LEGACY_UNVERIFIED', 'UNLINKED_PROVISIONING', 'VERIFIED_EVIDENCE')
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.form_2_rate_batches'::regclass
          AND conname = 'chk_form2_rate_batches_evidence_consistency'
    ) THEN
        ALTER TABLE public.form_2_rate_batches
            ADD CONSTRAINT chk_form2_rate_batches_evidence_consistency CHECK (
                (provenance_classification = 'VERIFIED_EVIDENCE' AND evidence_id IS NOT NULL) OR
                (provenance_classification IN ('LEGACY_UNVERIFIED', 'UNLINKED_PROVISIONING') AND evidence_id IS NULL)
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.form_2_rate_batches'::regclass
          AND conname = 'uq_form_2_rate_batches_id_schedule'
    ) THEN
        ALTER TABLE public.form_2_rate_batches
            ADD CONSTRAINT uq_form_2_rate_batches_id_schedule UNIQUE (id, schedule_id);
    END IF;
END $$;

-- 5. Schedule-Specific Evidence Binding History
CREATE TABLE IF NOT EXISTS public.schedule_evidence_bindings (
    id BIGSERIAL PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES public.schedules(id),
    scope_type VARCHAR(20) NOT NULL CHECK (scope_type IN ('FORM_1_NORMS', 'FORM_2_RATES')),
    evidence_id BIGINT NOT NULL REFERENCES public.documentary_evidence(id),
    binding_status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (binding_status IN ('ACTIVE', 'SUPERSEDED')),
    superseded_by_binding_id BIGINT REFERENCES public.schedule_evidence_bindings(id),
    activated_by_operator VARCHAR(255) NOT NULL CHECK (char_length(trim(activated_by_operator)) > 0),
    activation_reason TEXT NOT NULL CHECK (char_length(trim(activation_reason)) > 0),
    activated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    superseded_at TIMESTAMPTZ,

    CONSTRAINT chk_schedule_bindings_supersession CHECK (
        (binding_status = 'ACTIVE' AND superseded_by_binding_id IS NULL AND superseded_at IS NULL) OR
        (binding_status = 'SUPERSEDED' AND superseded_by_binding_id IS NOT NULL AND superseded_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_schedule_evidence_active_binding
    ON public.schedule_evidence_bindings (schedule_id, scope_type)
    WHERE binding_status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_schedule_evidence_bindings_lookup
    ON public.schedule_evidence_bindings (schedule_id, scope_type, activated_at DESC, id DESC);

-- 6. Explicit Single Active Governance Pointer per Schedule
CREATE TABLE IF NOT EXISTS public.schedule_active_governance (
    schedule_id INTEGER PRIMARY KEY REFERENCES public.schedules(id),
    active_form1_norm_set_id BIGINT,
    active_form2_batch_id BIGINT,
    updated_by_operator VARCHAR(255) NOT NULL CHECK (char_length(trim(updated_by_operator)) > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_active_gov_form1_norm_set
        FOREIGN KEY (active_form1_norm_set_id, schedule_id)
        REFERENCES public.form_1_norm_sets(id, schedule_id),
    CONSTRAINT fk_active_gov_form2_batch
        FOREIGN KEY (active_form2_batch_id, schedule_id)
        REFERENCES public.form_2_rate_batches(id, schedule_id)
);

-- 7. Option A Least-Privilege Grants (SELECT-only for app_user)
REVOKE ALL ON public.documentary_evidence FROM PUBLIC;
REVOKE ALL ON public.documentary_evidence_events FROM PUBLIC;
REVOKE ALL ON public.form_1_norm_sets FROM PUBLIC;
REVOKE ALL ON public.schedule_evidence_bindings FROM PUBLIC;
REVOKE ALL ON public.schedule_active_governance FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT ON public.documentary_evidence TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.documentary_evidence FROM app_user;
        REVOKE ALL ON SEQUENCE public.documentary_evidence_id_seq FROM app_user;

        GRANT SELECT ON public.documentary_evidence_events TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.documentary_evidence_events FROM app_user;
        REVOKE ALL ON SEQUENCE public.documentary_evidence_events_id_seq FROM app_user;

        GRANT SELECT ON public.form_1_norm_sets TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.form_1_norm_sets FROM app_user;
        REVOKE ALL ON SEQUENCE public.form_1_norm_sets_id_seq FROM app_user;

        GRANT SELECT ON public.schedule_evidence_bindings TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.schedule_evidence_bindings FROM app_user;
        REVOKE ALL ON SEQUENCE public.schedule_evidence_bindings_id_seq FROM app_user;

        GRANT SELECT ON public.schedule_active_governance TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.schedule_active_governance FROM app_user;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        GRANT SELECT ON public.documentary_evidence TO billing_func_owner;
        GRANT SELECT ON public.documentary_evidence_events TO billing_func_owner;
        GRANT SELECT ON public.form_1_norm_sets TO billing_func_owner;
        GRANT SELECT ON public.schedule_evidence_bindings TO billing_func_owner;
        GRANT SELECT ON public.schedule_active_governance TO billing_func_owner;
    END IF;
END $$;
