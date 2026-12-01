-- Migration 018: Separation-of-Duties Hardening for Documentary Evidence Verification
-- Enforces at the PostgreSQL constraint layer that verified_by_operator
-- must differ from registered_by_operator (after case and whitespace normalization)
-- whenever documentary_evidence transitions to VERIFIED.
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

ALTER TABLE public.documentary_evidence
    DROP CONSTRAINT IF EXISTS chk_doc_evidence_verified_operator_sod;

ALTER TABLE public.documentary_evidence
    ADD CONSTRAINT chk_doc_evidence_verified_operator_sod CHECK (
        evidence_status <> 'VERIFIED' OR (
            verified_by_operator IS NOT NULL
            AND char_length(trim(verified_by_operator)) > 0
            AND LOWER(TRIM(verified_by_operator)) <> LOWER(TRIM(registered_by_operator))
        )
    );
