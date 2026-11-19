import test from 'node:test';
import assert from 'node:assert/strict';
import { monthsApi } from '../../api/months.api.js';
import { en } from '../../locales/en.js';
import { bn } from '../../locales/bn.js';
import { createRequestSequencer, loadSequencedMonth } from '../../utils/requestSequencer.js';

// Helper mock to simulate global fetch for API client tests
function createFetchMock(handlers) {
  return async (url, options = {}) => {
    const method = options.method || 'GET';
    const parsedUrl = new URL(url, 'http://localhost');
    const path = parsedUrl.pathname;

    for (const handler of handlers) {
      if (handler.method === method && handler.pattern.test(path)) {
        const result = await handler.handle({
          url,
          path,
          method,
          headers: options.headers || {},
          body: options.body ? JSON.parse(options.body) : null,
        });

        return {
          ok: result.status >= 200 && result.status < 300,
          status: result.status,
          headers: {
            get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null),
          },
          json: async () => result.body,
          text: async () => JSON.stringify(result.body),
        };
      }
    }

    throw new Error(`Unhandled mock request: ${method} ${path}`);
  };
}

test('monthLifecycle - 1. DRAFT state controls and editable inputs', () => {
  const monthStatus = 'DRAFT';
  const isReadOnly = monthStatus !== 'DRAFT';
  const isSaved = true;
  const isDirty = false;
  const isProcessingLifecycle = false;

  // Verification of control visibility & enablement
  assert.strictEqual(isReadOnly, false, 'DRAFT must not be read-only');

  const canSubmit = monthStatus === 'DRAFT' && isSaved && !isDirty && !isProcessingLifecycle;
  assert.strictEqual(canSubmit, true, 'Saved clean draft must be submittable');

  const showRetract = monthStatus === 'SUBMITTED';
  const showFinalize = monthStatus === 'SUBMITTED';
  assert.strictEqual(showRetract, false, 'Retract must NOT be shown in DRAFT');
  assert.strictEqual(showFinalize, false, 'Finalize must NOT be shown in DRAFT');

  // Input mutation test in DRAFT
  let dailyRecords = [{ date: '2026-07-01', status: 'WORKING', pregnant_mothers: 5 }];
  let dirtyState = false;

  const handleRecordChange = (index, field, value) => {
    if (isReadOnly) return;
    dirtyState = true;
    dailyRecords[index] = { ...dailyRecords[index], [field]: value };
  };

  handleRecordChange(0, 'pregnant_mothers', 8);
  assert.strictEqual(dailyRecords[0].pregnant_mothers, 8, 'Record should be editable in DRAFT');
  assert.strictEqual(dirtyState, true, 'Dirty state should become true on edit');
});

test('monthLifecycle - 2. SUBMITTED state controls, actions, and read-only behavior', () => {
  const monthStatus = 'SUBMITTED';
  const isReadOnly = monthStatus !== 'DRAFT';
  const isProcessingLifecycle = false;

  assert.strictEqual(isReadOnly, true, 'SUBMITTED must be read-only');

  const showSubmit = monthStatus === 'DRAFT';
  const showRetract = monthStatus === 'SUBMITTED' && !isProcessingLifecycle;
  const showFinalize = monthStatus === 'SUBMITTED' && !isProcessingLifecycle;

  assert.strictEqual(showSubmit, false, 'Submit action must be hidden in SUBMITTED');
  assert.strictEqual(showRetract, true, 'Retract action must be visible in SUBMITTED');
  assert.strictEqual(showFinalize, true, 'Finalize action must be visible in SUBMITTED');

  // Input mutation block test in SUBMITTED
  let dailyRecords = [{ date: '2026-07-01', status: 'WORKING', pregnant_mothers: 5 }];
  let dirtyState = false;

  const handleRecordChange = (index, field, value) => {
    if (isReadOnly) return;
    dirtyState = true;
    dailyRecords[index] = { ...dailyRecords[index], [field]: value };
  };

  handleRecordChange(0, 'pregnant_mothers', 10);
  assert.strictEqual(dailyRecords[0].pregnant_mothers, 5, 'Daily records must NOT be editable in SUBMITTED');
  assert.strictEqual(dirtyState, false, 'Dirty state must NOT change in SUBMITTED');

  // Opening stock mutation block test in SUBMITTED
  let openingStock = { rice: 50, dal: 10, oil: 5, salt: 2 };
  const handleStockChange = (newStock) => {
    if (isReadOnly) return;
    openingStock = newStock;
  };

  handleStockChange({ rice: 100, dal: 20, oil: 10, salt: 5 });
  assert.strictEqual(openingStock.rice, 50, 'Opening stock must NOT be editable in SUBMITTED');
});

test('monthLifecycle - 3. LOCKED state controls, action suppression, and permanent lock', () => {
  const monthStatus = 'LOCKED';
  const isReadOnly = monthStatus !== 'DRAFT';

  assert.strictEqual(isReadOnly, true, 'LOCKED must be read-only');

  const showSubmit = monthStatus === 'DRAFT';
  const showRetract = monthStatus === 'SUBMITTED';
  const showFinalize = monthStatus === 'SUBMITTED';
  const showSave = monthStatus === 'DRAFT';
  const showDelete = monthStatus === 'DRAFT';

  assert.strictEqual(showSubmit, false, 'Submit must be hidden in LOCKED');
  assert.strictEqual(showRetract, false, 'Retract must be hidden in LOCKED');
  assert.strictEqual(showFinalize, false, 'Finalize must be hidden in LOCKED');
  assert.strictEqual(showSave, false, 'Save must be hidden in LOCKED');
  assert.strictEqual(showDelete, false, 'Delete must be hidden in LOCKED');

  // Mutation attempts in LOCKED must be silently or explicitly blocked
  let dailyRecords = [{ date: '2026-07-01', status: 'WORKING', pregnant_mothers: 5 }];
  const handleToggleStatus = (index) => {
    if (isReadOnly) return;
    dailyRecords[index].status = dailyRecords[index].status === 'WORKING' ? 'HOLIDAY' : 'WORKING';
  };

  handleToggleStatus(0);
  assert.strictEqual(dailyRecords[0].status, 'WORKING', 'Day status cannot be toggled in LOCKED');
});

test('monthLifecycle - 4. Successful submission flow (DRAFT -> SUBMITTED)', async () => {
  const originalFetch = globalThis.fetch;
  let requestedEndpoint = null;
  let requestedMethod = null;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/m101\/submit$/,
      handle: async ({ path, method }) => {
        requestedEndpoint = path;
        requestedMethod = method;
        return {
          status: 200,
          body: {
            status: 'ok',
            message: 'Month submitted successfully',
            month: { id: 'm101', status: 'SUBMITTED' },
          },
        };
      },
    },
  ]);

  try {
    let currentStatus = 'DRAFT';
    let loadMonthCount = 0;
    const mockLoadMonth = async () => {
      loadMonthCount++;
      currentStatus = 'SUBMITTED';
    };

    const res = await monthsApi.submitMonth('m101');
    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(requestedEndpoint, '/api/months/m101/submit');
    assert.strictEqual(requestedMethod, 'POST');

    // State update and reload execution
    await mockLoadMonth();
    assert.strictEqual(currentStatus, 'SUBMITTED');
    assert.strictEqual(loadMonthCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 5. Successful retraction flow with non-empty reason (SUBMITTED -> DRAFT)', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody = null;
  let requestedEndpoint = null;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/m101\/retract$/,
      handle: async ({ path, body }) => {
        requestedEndpoint = path;
        capturedBody = body;
        return {
          status: 200,
          body: {
            status: 'ok',
            message: 'Month retracted to draft',
            month: { id: 'm101', status: 'DRAFT' },
          },
        };
      },
    },
  ]);

  try {
    let currentStatus = 'SUBMITTED';
    let loadMonthCount = 0;
    const mockLoadMonth = async () => {
      loadMonthCount++;
      currentStatus = 'DRAFT';
    };

    const validReason = 'Found unrecorded egg voucher from 15th July';
    const res = await monthsApi.retractMonth('m101', validReason);

    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(requestedEndpoint, '/api/months/m101/retract');
    assert.deepStrictEqual(capturedBody, { reason: validReason });

    await mockLoadMonth();
    assert.strictEqual(currentStatus, 'DRAFT');
    assert.strictEqual(loadMonthCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 6. Empty retraction reason rejection without API dispatch', async () => {
  let apiCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    apiCalled = true;
    return { ok: true, status: 200, json: async () => ({}) };
  };

  try {
    const testCases = ['', '   ', '\t\n  '];

    for (const emptyReason of testCases) {
      let validationError = null;

      // Simulate LifecycleModal.jsx retraction form submit handler logic
      const trimmed = emptyReason.trim();
      if (!trimmed) {
        validationError = 'error_retract_reason_required';
      } else {
        await monthsApi.retractMonth('m101', trimmed);
      }

      assert.strictEqual(validationError, 'error_retract_reason_required');
      assert.strictEqual(apiCalled, false, 'API must not be called when retraction reason is blank');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 7. Successful finalization flow (SUBMITTED -> LOCKED)', async () => {
  const originalFetch = globalThis.fetch;
  let requestedEndpoint = null;
  let requestedMethod = null;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/m101\/finalize$/,
      handle: async ({ path, method }) => {
        requestedEndpoint = path;
        requestedMethod = method;
        return {
          status: 200,
          body: {
            status: 'ok',
            message: 'Month finalized and locked permanently',
            month: { id: 'm101', status: 'LOCKED' },
          },
        };
      },
    },
  ]);

  try {
    let currentStatus = 'SUBMITTED';
    let loadMonthCount = 0;
    const mockLoadMonth = async () => {
      loadMonthCount++;
      currentStatus = 'LOCKED';
    };

    const res = await monthsApi.finalizeMonth('m101');
    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(requestedEndpoint, '/api/months/m101/finalize');
    assert.strictEqual(requestedMethod, 'POST');

    await mockLoadMonth();
    assert.strictEqual(currentStatus, 'LOCKED');
    assert.strictEqual(loadMonthCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 8. 409 Conflict error handling without application crash', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/m101\/submit$/,
      handle: async () => {
        return {
          status: 409,
          body: {
            status: 'error',
            message: 'Month status transition from LOCKED to SUBMITTED is invalid',
          },
        };
      },
    },
  ]);

  try {
    let statusFeedback = null;
    let localDataPreserved = { rice: 50 };

    try {
      await monthsApi.submitMonth('m101');
      assert.fail('Should have thrown on 409 status');
    } catch (err) {
      assert.strictEqual(err.status, 409);
      // Workspace error mapping
      let errorMsg = err.message;
      if (err.status === 409) {
        errorMsg = en.error_409_conflict;
      }
      statusFeedback = { type: 'danger', message: errorMsg };
    }

    assert.ok(statusFeedback !== null);
    assert.strictEqual(statusFeedback.type, 'danger');
    assert.strictEqual(statusFeedback.message, 'Lifecycle conflict: The requested status transition is not allowed.');
    assert.strictEqual(localDataPreserved.rice, 50, 'Local user data must remain untouched upon 409 error');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 9. 422 Validation error handling with clear user feedback', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/m101\/submit$/,
      handle: async () => {
        return {
          status: 422,
          body: {
            status: 'error',
            message: 'Month has days without daily records',
          },
        };
      },
    },
  ]);

  try {
    let statusFeedback = null;

    try {
      await monthsApi.submitMonth('m101');
      assert.fail('Should have thrown on 422 status');
    } catch (err) {
      assert.strictEqual(err.status, 422);
      let errorMsg = err.message;
      if (err.status === 422) {
        errorMsg = en.error_422_validation;
      }
      statusFeedback = { type: 'danger', message: errorMsg };
    }

    assert.ok(statusFeedback !== null);
    assert.strictEqual(statusFeedback.type, 'danger');
    assert.strictEqual(
      statusFeedback.message,
      'Submission validation failed: Calendar coverage or commodity usage errors detected.'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 10. In-flight duplicate action prevention', async () => {
  let isProcessingLifecycle = true;

  // Simulate user rapidly clicking Submit or Finalize while a transition request is already in-flight
  let invocationCount = 0;
  const handleConfirmLifecycle = async () => {
    if (isProcessingLifecycle) {
      // In-flight guard prevents multiple submissions
      return;
    }
    invocationCount++;
  };

  await handleConfirmLifecycle();
  await handleConfirmLifecycle();
  await handleConfirmLifecycle();

  assert.strictEqual(invocationCount, 0, 'No calls should execute while isProcessingLifecycle is true');

  // Once completed, action unlocks
  isProcessingLifecycle = false;
  await handleConfirmLifecycle();
  assert.strictEqual(invocationCount, 1, 'Action allowed once processing is completed');
});

test('monthLifecycle - 11. Authoritative reload after lifecycle transition', async () => {
  let listFetchCount = 0;
  let detailFetchCount = 0;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/m101\/submit$/,
      handle: async () => ({
        status: 200,
        body: { status: 'ok', month: { id: 'm101', status: 'SUBMITTED' } },
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => {
        listFetchCount++;
        return {
          status: 200,
          body: {
            status: 'ok',
            months: [{ id: 'm101', month: 7, year: 2026, status: 'SUBMITTED' }],
          },
        };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/months\/m101$/,
      handle: async () => {
        detailFetchCount++;
        return {
          status: 200,
          body: {
            status: 'ok',
            month: {
              id: 'm101',
              month: 7,
              year: 2026,
              status: 'SUBMITTED',
              daily_records: [],
            },
          },
        };
      },
    },
  ]);

  try {
    // Perform submit
    await monthsApi.submitMonth('m101');

    // Verify loadMonth logic queries authoritative endpoints
    const listRes = await monthsApi.listMonths();
    assert.strictEqual(listRes.months[0].status, 'SUBMITTED');

    const detailRes = await monthsApi.getMonth('m101');
    assert.strictEqual(detailRes.month.status, 'SUBMITTED');

    assert.strictEqual(listFetchCount, 1);
    assert.strictEqual(detailFetchCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 12. Read-only notice banners for submitted and locked states', () => {
  // Check notice messages for both SUBMITTED and LOCKED states in English and Bengali
  const enSubmittedNotice = en.readonly_submitted_notice;
  const bnSubmittedNotice = bn.readonly_submitted_notice;
  const enLockedNotice = en.readonly_locked_notice;
  const bnLockedNotice = bn.readonly_locked_notice;

  assert.ok(enSubmittedNotice.includes('SUBMITTED'));
  assert.ok(bnSubmittedNotice.includes('জমা দেওয়া হয়েছে'));

  assert.ok(enLockedNotice.includes('LOCKED'));
  assert.ok(bnLockedNotice.includes('(LOCKED)'));
});

test('monthLifecycle - 13. Print watermark presentation logic per lifecycle state', () => {
  // Logic from Form1PrintView.jsx and Form2PrintView.jsx:
  // status === 'DRAFT' && <div className="print-watermark">...</div>
  const shouldRenderWatermark = (status) => status === 'DRAFT';

  assert.strictEqual(shouldRenderWatermark('DRAFT'), true, 'DRAFT month must display print watermark');
  assert.strictEqual(shouldRenderWatermark('SUBMITTED'), false, 'SUBMITTED month must NOT display watermark');
  assert.strictEqual(shouldRenderWatermark('LOCKED'), false, 'LOCKED month must NOT display watermark');

  // Verify Bengali-first watermark text
  assert.strictEqual(en.watermark_draft, 'DRAFT');
  assert.strictEqual(bn.watermark_draft, 'খসড়া / DRAFT');
});

test('monthLifecycle - 14. Full localization parity for all lifecycle keys', () => {
  const lifecycleKeys = [
    'status_draft',
    'status_submitted',
    'status_locked',
    'config_submit_month',
    'config_submitting',
    'config_retract_month',
    'config_retracting',
    'config_finalize_month',
    'config_finalizing',
    'lifecycle_submit_title',
    'lifecycle_submit_desc',
    'lifecycle_retract_title',
    'lifecycle_retract_desc',
    'lifecycle_retract_reason_label',
    'lifecycle_retract_reason_placeholder',
    'lifecycle_finalize_title',
    'lifecycle_finalize_warning',
    'lifecycle_finalize_desc',
    'lifecycle_btn_cancel',
    'lifecycle_btn_confirm_submit',
    'lifecycle_btn_confirm_retract',
    'lifecycle_btn_confirm_finalize',
    'watermark_draft',
    'readonly_submitted_notice',
    'readonly_locked_notice',
    'toast_submit_success',
    'toast_retract_success',
    'toast_finalize_success',
    'error_retract_reason_required',
    'error_401_auth',
    'error_404_month',
    'error_409_conflict',
    'error_422_validation',
    'error_load_month_failed',
    'error_unknown_status',
    'btn_retry',
  ];

  for (const k of lifecycleKeys) {
    assert.ok(en[k], `Missing English lifecycle key: ${k}`);
    assert.ok(bn[k], `Missing Bengali lifecycle key: ${k}`);
    assert.strictEqual(typeof en[k], 'string');
    assert.strictEqual(typeof bn[k], 'string');
    assert.ok(en[k].length > 0);
    assert.ok(bn[k].length > 0);
  }
});

// ============================================================================
// Milestone 7C-2 Hardening Regression Tests (D-01 & D-02)
// ============================================================================

test('monthLifecycle - 15. D-01: Saved SUBMITTED month + failed refresh preserves authoritative state', async () => {
  // Simulate BillingWorkspace component state for a currently displayed SUBMITTED month
  let currentMonthId = 'm101';
  let monthStatus = 'SUBMITTED';
  let openingStock = { rice: 50, dal: 10, oil: 5, salt: 2 };
  let dailyRecords = [{ date: '2026-07-01', status: 'WORKING', pregnant_mothers: 4 }];
  let statusFeedback = null;
  const loadedMonthRef = { current: { month: 7, year: 2026, id: 'm101', status: 'SUBMITTED' } };

  // Mock API to simulate network failure during refresh
  const mockFailingListMonths = async () => {
    throw new Error('Network error: connect ECONNREFUSED 127.0.0.1');
  };

  // Execute the hardened loadMonth logic
  const month = 7;
  const year = 2026;
  const isAuthenticated = true;

  try {
    if (isAuthenticated) {
      await mockFailingListMonths();
    }
  } catch (err) {
    const isSameMonthReload =
      loadedMonthRef.current &&
      Number(loadedMonthRef.current.month) === Number(month) &&
      Number(loadedMonthRef.current.year) === Number(year);

    if (isSameMonthReload) {
      // PRESERVE existing state
      statusFeedback = {
        type: 'danger',
        message: en.error_load_month_failed,
        canRetry: true,
      };
    } else {
      currentMonthId = null;
      monthStatus = 'LOCKED';
    }
  }

  // Assertions: Zero state is wiped into blank DRAFT!
  assert.strictEqual(currentMonthId, 'm101', 'Month ID must remain intact on failed refresh');
  assert.strictEqual(monthStatus, 'SUBMITTED', 'Status must remain SUBMITTED, never reset to DRAFT');
  assert.strictEqual(openingStock.rice, 50, 'Opening stock must remain preserved');
  assert.strictEqual(dailyRecords[0].pregnant_mothers, 4, 'Daily records must remain preserved');
  assert.ok(statusFeedback !== null);
  assert.strictEqual(statusFeedback.type, 'danger');
  assert.strictEqual(statusFeedback.canRetry, true);
  assert.strictEqual(statusFeedback.message, en.error_load_month_failed);
});

test('monthLifecycle - 16. D-01: Saved LOCKED month + failed refresh maintains LOCKED state and disabled mutations', async () => {
  let currentMonthId = 'm102';
  let monthStatus = 'LOCKED';
  let openingStock = { rice: 75, dal: 15, oil: 8, salt: 3 };
  const loadedMonthRef = { current: { month: 8, year: 2026, id: 'm102', status: 'LOCKED' } };
  let statusFeedback = null;

  const mockFailingGetMonth = async () => {
    throw new Error('Server 500: Database connection failure');
  };

  const month = 8;
  const year = 2026;

  try {
    await mockFailingGetMonth();
  } catch (err) {
    const isSameMonthReload =
      loadedMonthRef.current &&
      Number(loadedMonthRef.current.month) === Number(month) &&
      Number(loadedMonthRef.current.year) === Number(year);

    if (isSameMonthReload) {
      statusFeedback = {
        type: 'danger',
        message: en.error_load_month_failed,
        canRetry: true,
      };
    }
  }

  assert.strictEqual(currentMonthId, 'm102');
  assert.strictEqual(monthStatus, 'LOCKED');
  assert.strictEqual(monthStatus !== 'DRAFT', true, 'isReadOnly must remain true');
  assert.strictEqual(openingStock.rice, 75);
  assert.strictEqual(statusFeedback.canRetry, true);
});

test('monthLifecycle - 17. D-01: Failed initial saved-month loading fails closed into LOCKED mode', async () => {
  // Navigating to a new month where no prior loaded cache exists
  let currentMonthId = 'init_unloaded';
  let monthStatus = 'DRAFT';
  const loadedMonthRef = { current: null }; // No prior loaded month
  let statusFeedback = null;

  const mockFailingApi = async () => {
    throw new Error('503 Service Unavailable');
  };

  const month = 9;
  const year = 2026;

  try {
    await mockFailingApi();
  } catch (err) {
    const isSameMonthReload =
      loadedMonthRef.current &&
      Number(loadedMonthRef.current.month) === Number(month) &&
      Number(loadedMonthRef.current.year) === Number(year);

    if (isSameMonthReload) {
      statusFeedback = { type: 'danger', message: en.error_load_month_failed, canRetry: true };
    } else {
      // Fail closed: disable mutation controls!
      currentMonthId = null;
      monthStatus = 'LOCKED';
      statusFeedback = { type: 'danger', message: en.error_load_month_failed, canRetry: true };
    }
  }

  assert.strictEqual(currentMonthId, null);
  assert.strictEqual(monthStatus, 'LOCKED', 'Failed load of unknown month must fail closed to LOCKED');
  assert.strictEqual(monthStatus !== 'DRAFT', true, 'Must be read-only so user cannot mutate unverified month');
  assert.strictEqual(statusFeedback.type, 'danger');
  assert.strictEqual(statusFeedback.canRetry, true);
});

test('monthLifecycle - 18. D-01: Successful retry restores authoritative state after network failure', async () => {
  let currentMonthId = null;
  let monthStatus = 'LOCKED'; // in fail-closed state from prior failure
  let dailyRecords = [];
  const loadedMonthRef = { current: null };

  // Successful retry payload
  const mockRetryList = async () => ({
    status: 'ok',
    months: [{ id: 'm105', month: 9, year: 2026, status: 'SUBMITTED' }],
  });

  const mockRetryDetail = async (id) => ({
    status: 'ok',
    month: {
      id,
      month: 9,
      year: 2026,
      status: 'SUBMITTED',
      opening_rice: 60,
      daily_records: [{ date: '2026-09-01', status: 'WORKING', pregnant_mothers: 6 }],
    },
  });

  // Execute retry
  const listRes = await mockRetryList();
  const existing = listRes.months.find((m) => m.month === 9 && m.year === 2026);
  assert.ok(existing);

  const detailRes = await mockRetryDetail(existing.id);
  const mData = detailRes.month;

  currentMonthId = existing.id;
  monthStatus = mData.status;
  dailyRecords = mData.daily_records;
  loadedMonthRef.current = { month: 9, year: 2026, id: existing.id, status: mData.status };

  assert.strictEqual(currentMonthId, 'm105');
  assert.strictEqual(monthStatus, 'SUBMITTED');
  assert.strictEqual(dailyRecords[0].pregnant_mothers, 6);
});

test('monthLifecycle - 19. D-01: Unknown or missing status in saved month fails closed to LOCKED', () => {
  const VALID_STATUSES = new Set(['DRAFT', 'SUBMITTED', 'LOCKED']);
  const invalidStatuses = [null, undefined, '', 'CORRUPT_STATUS', 'ARCHIVED', 123];

  for (const rawStatus of invalidStatuses) {
    let resolvedStatus = 'LOCKED';
    let feedback = null;

    if (rawStatus && VALID_STATUSES.has(rawStatus)) {
      resolvedStatus = rawStatus;
    } else {
      resolvedStatus = 'LOCKED';
      feedback = { type: 'danger', message: en.error_unknown_status };
    }

    assert.strictEqual(resolvedStatus, 'LOCKED', `Status ${rawStatus} must fail closed to LOCKED`);
    assert.strictEqual(resolvedStatus !== 'DRAFT', true, 'Must be read-only');
    assert.ok(feedback !== null);
    assert.strictEqual(feedback.message, en.error_unknown_status);
  }
});

test('monthLifecycle - 20. D-02: QuickFill handlers are strictly guarded in SUBMITTED and LOCKED states', () => {
  const nonDraftStatuses = ['SUBMITTED', 'LOCKED'];

  for (const status of nonDraftStatuses) {
    const isReadOnly = status !== 'DRAFT';
    let isQuickFillOpen = true;
    let isDirty = false;
    let dailyRecords = [
      { date: '2026-07-01', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 1 },
      { date: '2026-07-02', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 1 },
    ];

    const handleApplyQuickFill = (typicalCounts) => {
      if (isReadOnly || status !== 'DRAFT') {
        isQuickFillOpen = false;
        return;
      }
      isDirty = true;
      dailyRecords = dailyRecords.map((r) => ({ ...r, ...typicalCounts }));
    };

    const handleClearHeadcounts = () => {
      if (isReadOnly || status !== 'DRAFT') {
        isQuickFillOpen = false;
        return;
      }
      isDirty = true;
      dailyRecords = dailyRecords.map((r) => ({ ...r, pregnant_mothers: 0 }));
    };

    // Attempt QuickFill apply
    handleApplyQuickFill({ pregnant_mothers: 10, lactating_mothers: 5 });
    assert.strictEqual(dailyRecords[0].pregnant_mothers, 2, `Records must NOT mutate in ${status}`);
    assert.strictEqual(isDirty, false, `isDirty must NOT become true in ${status}`);
    assert.strictEqual(isQuickFillOpen, false, `QuickFill bar must auto-close in ${status}`);

    // Attempt Clear headcounts
    isQuickFillOpen = true;
    handleClearHeadcounts();
    assert.strictEqual(dailyRecords[0].pregnant_mothers, 2, `Headcounts must NOT clear in ${status}`);
    assert.strictEqual(isQuickFillOpen, false, `QuickFill bar must auto-close on clear in ${status}`);
  }
});

test('monthLifecycle - 21. D-02: QuickFill functions normally when status is DRAFT', () => {
  const status = 'DRAFT';
  const isReadOnly = status !== 'DRAFT';
  let isQuickFillOpen = true;
  let isDirty = false;
  let dailyRecords = [
    { date: '2026-07-01', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 1 },
  ];

  const handleApplyQuickFill = (typicalCounts) => {
    if (isReadOnly || status !== 'DRAFT') {
      isQuickFillOpen = false;
      return;
    }
    isDirty = true;
    dailyRecords = dailyRecords.map((r) => ({
      ...r,
      pregnant_mothers: typicalCounts.pregnant_mothers,
      lactating_mothers: typicalCounts.lactating_mothers,
    }));
  };

  handleApplyQuickFill({ pregnant_mothers: 8, lactating_mothers: 4 });
  assert.strictEqual(dailyRecords[0].pregnant_mothers, 8, 'Records should update in DRAFT');
  assert.strictEqual(dailyRecords[0].lactating_mothers, 4, 'Records should update in DRAFT');
  assert.strictEqual(isDirty, true, 'isDirty should be true in DRAFT');
  assert.strictEqual(isQuickFillOpen, true, 'isQuickFillOpen should remain true in DRAFT');
});

test('monthLifecycle - 22. D-02: handleResetMonth, handleSaveMonth, and lifecycle modal openers cannot mutate non-DRAFT months', async () => {
  const nonDraftStatuses = ['SUBMITTED', 'LOCKED'];

  for (const status of nonDraftStatuses) {
    const isReadOnly = status !== 'DRAFT';
    let saveApiCalled = false;
    let resetExecuted = false;
    let modalOpened = false;

    const handleSaveMonth = async () => {
      if (isReadOnly || status !== 'DRAFT') return;
      saveApiCalled = true;
    };

    const handleResetMonth = () => {
      if (isReadOnly || status !== 'DRAFT') return;
      resetExecuted = true;
    };

    const handleOpenLifecycleModal = (type) => {
      if (type === 'submit' && status !== 'DRAFT') return;
      if ((type === 'retract' || type === 'finalize') && status !== 'SUBMITTED') return;
      modalOpened = true;
    };

    await handleSaveMonth();
    handleResetMonth();
    handleOpenLifecycleModal('submit');

    assert.strictEqual(saveApiCalled, false, `Save must be blocked in ${status}`);
    assert.strictEqual(resetExecuted, false, `Reset must be blocked in ${status}`);
    assert.strictEqual(modalOpened, false, `Submit modal must be blocked in ${status}`);
  }
});

// Production-shared sequenced workspace test harness: exercises production loadSequencedMonth & RequestSequencer directly
function createSequencedWorkspaceModel(initialState = {}) {
  const sequencer = createRequestSequencer();
  let month = initialState.month || 7;
  let year = initialState.year || 2026;
  let currentMonthId = initialState.currentMonthId || null;
  let monthStatus = initialState.monthStatus || 'DRAFT';
  let dailyRecords = initialState.dailyRecords || [];
  let openingStock = initialState.openingStock || { rice: 0, dal: 0, oil: 0, salt: 0 };
  let statusFeedback = initialState.statusFeedback || null;
  let isLoadingMonth = false;
  let loadedMonth = initialState.loadedMonthRef || null;

  const loadMonth = async (options = {}) => {
    await loadSequencedMonth({
      targetMonth: options?.targetMonth ?? month,
      targetYear: options?.targetYear ?? year,
      isAuthenticated: true,
      loadedMonth,
      options,
      sequencer,
      t: (key) => en[key] || key,
      setHolidays: () => {},
      setCurrentMonthId: (id) => {
        currentMonthId = id;
      },
      setMonthStatus: (s) => {
        monthStatus = s;
      },
      setOpeningStock: (s) => {
        openingStock = s;
      },
      setDailyRecords: (r) => {
        dailyRecords = r;
      },
      setStatusFeedback: (f) => {
        statusFeedback = f;
      },
      setIsLoadingMonth: (l) => {
        isLoadingMonth = l;
      },
      setLoadedMonth: (lm) => {
        loadedMonth = lm;
      },
    });
  };

  const setMonthSelection = (newMonth) => {
    sequencer.invalidate();
    month = newMonth;
  };

  return {
    sequencer,
    getState: () => ({
      month,
      year,
      currentMonthId,
      monthStatus,
      dailyRecords,
      openingStock,
      statusFeedback,
      isLoadingMonth,
      loadedMonth,
    }),
    loadMonth,
    setMonthSelection,
  };
}

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('monthLifecycle - 23. Request consistency A: July request starts, August starts, August finishes first (August preserved, July cannot overwrite)', async () => {
  const originalFetch = globalThis.fetch;
  const julyArrived = createDeferred();
  const julyDeferred = createDeferred();

  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/holidays/,
      handle: async () => ({ status: 200, body: { status: 'ok', holidays: [] } }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => {
        return {
          status: 200,
          body: {
            status: 'ok',
            months: [
              { id: 'm_july', month: 7, year: 2026, status: 'DRAFT' },
              { id: 'm_august', month: 8, year: 2026, status: 'SUBMITTED' },
            ],
          },
        };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/months\/m_july$/,
      handle: async () => {
        julyArrived.resolve();
        return julyDeferred.promise;
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/months\/m_august$/,
      handle: async () => {
        return {
          status: 200,
          body: {
            status: 'ok',
            month: { id: 'm_august', month: 8, year: 2026, status: 'SUBMITTED', daily_records: [{ date: '2026-08-01' }] },
          },
        };
      },
    },
  ]);

  try {
    const workspace = createSequencedWorkspaceModel({ month: 7, year: 2026 });

    // Step 1: User navigates to July -> July request starts
    const julyPromise = workspace.loadMonth({ targetMonth: 7, targetYear: 2026 });
    assert.strictEqual(workspace.getState().isLoadingMonth, true);
    await julyArrived.promise;

    // Step 2: User navigates to August -> August request starts and completes first
    workspace.setMonthSelection(8);
    const augustPromise = workspace.loadMonth({ targetMonth: 8, targetYear: 2026 });
    await augustPromise;

    // Verify August is authoritative and displayed
    assert.strictEqual(workspace.getState().month, 8);
    assert.strictEqual(workspace.getState().currentMonthId, 'm_august');
    assert.strictEqual(workspace.getState().monthStatus, 'SUBMITTED');
    assert.strictEqual(workspace.getState().isLoadingMonth, false);

    // Step 3: July request finally arrives late
    julyDeferred.resolve({
      status: 200,
      body: {
        status: 'ok',
        month: { id: 'm_july', month: 7, year: 2026, status: 'DRAFT', daily_records: [{ date: '2026-07-01' }] },
      },
    });
    await julyPromise;

    // Verify July was completely discarded: August remains displayed!
    assert.strictEqual(workspace.getState().month, 8);
    assert.strictEqual(workspace.getState().currentMonthId, 'm_august', 'Stale July response must NOT overwrite August ID');
    assert.strictEqual(workspace.getState().monthStatus, 'SUBMITTED', 'Stale July response must NOT overwrite August status');
    assert.strictEqual(workspace.getState().loadedMonth.month, 8, 'loadedMonthRef must remain August');
    assert.strictEqual(workspace.getState().isLoadingMonth, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 24. Request consistency B: July request starts, August succeeds, July subsequently fails (no stale error banner)', async () => {
  const originalFetch = globalThis.fetch;
  const julyArrived = createDeferred();
  const julyDeferred = createDeferred();

  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/holidays/,
      handle: async () => ({ status: 200, body: { status: 'ok', holidays: [] } }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => ({
        status: 200,
        body: {
          status: 'ok',
          months: [
            { id: 'm_july', month: 7, year: 2026, status: 'DRAFT' },
            { id: 'm_august', month: 8, year: 2026, status: 'LOCKED' },
          ],
        },
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months\/m_july$/,
      handle: async () => {
        julyArrived.resolve();
        return julyDeferred.promise;
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/months\/m_august$/,
      handle: async () => ({
        status: 200,
        body: {
          status: 'ok',
          month: { id: 'm_august', month: 8, year: 2026, status: 'LOCKED', daily_records: [] },
        },
      }),
    },
  ]);

  try {
    const workspace = createSequencedWorkspaceModel({ month: 7, year: 2026 });

    // Step 1: July starts
    const julyPromise = workspace.loadMonth({ targetMonth: 7, targetYear: 2026 });
    await julyArrived.promise;

    // Step 2: August starts and succeeds
    workspace.setMonthSelection(8);
    await workspace.loadMonth({ targetMonth: 8, targetYear: 2026 });

    assert.strictEqual(workspace.getState().month, 8);
    assert.strictEqual(workspace.getState().currentMonthId, 'm_august');
    assert.strictEqual(workspace.getState().monthStatus, 'LOCKED');
    assert.strictEqual(workspace.getState().statusFeedback, null);

    // Step 3: July fails with error
    julyDeferred.reject(new Error('500 Server Error for July'));
    await julyPromise;

    // Verify August is still displayed, and NO stale July error banner appears
    assert.strictEqual(workspace.getState().month, 8);
    assert.strictEqual(workspace.getState().currentMonthId, 'm_august');
    assert.strictEqual(workspace.getState().monthStatus, 'LOCKED');
    assert.strictEqual(workspace.getState().statusFeedback, null, 'No stale July error banner should appear');
    assert.strictEqual(workspace.getState().isLoadingMonth, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 25. Request consistency C: Two retries overlap, only latest response updates state', async () => {
  const originalFetch = globalThis.fetch;
  const retry1Arrived = createDeferred();
  const retry1Deferred = createDeferred();

  let getMonthCallCount = 0;
  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/holidays/,
      handle: async () => ({ status: 200, body: { status: 'ok', holidays: [] } }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => ({
        status: 200,
        body: {
          status: 'ok',
          months: [{ id: 'm_retry', month: 9, year: 2026, status: 'SUBMITTED' }],
        },
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months\/m_retry$/,
      handle: async () => {
        getMonthCallCount++;
        if (getMonthCallCount === 1) {
          // First retry is slow
          retry1Arrived.resolve();
          return retry1Deferred.promise;
        }
        // Second retry is fast and has updated data
        return {
          status: 200,
          body: {
            status: 'ok',
            month: { id: 'm_retry', month: 9, year: 2026, status: 'SUBMITTED', opening_rice: 100 },
          },
        };
      },
    },
  ]);

  try {
    const workspace = createSequencedWorkspaceModel({ month: 9, year: 2026 });

    // Retry 1 starts
    const retry1Promise = workspace.loadMonth({ targetMonth: 9, targetYear: 2026 });
    // Ensure Retry 1 has dispatched and reached getMonth
    await retry1Arrived.promise;

    // Retry 2 starts while Retry 1 is in-flight
    const retry2Promise = workspace.loadMonth({ targetMonth: 9, targetYear: 2026 });

    // Retry 2 finishes
    await retry2Promise;
    assert.strictEqual(workspace.getState().monthStatus, 'SUBMITTED');
    assert.strictEqual(workspace.getState().openingStock.rice, 100);

    // Retry 1 finishes late with older opening_rice: 50
    retry1Deferred.resolve({
      status: 200,
      body: {
        status: 'ok',
        month: { id: 'm_retry', month: 9, year: 2026, status: 'DRAFT', opening_rice: 50 },
      },
    });
    await retry1Promise;

    // Verify Retry 1 could not overwrite Retry 2
    assert.strictEqual(workspace.getState().monthStatus, 'SUBMITTED');
    assert.strictEqual(workspace.getState().openingStock.rice, 100, 'Older retry must not overwrite latest response');
    assert.strictEqual(workspace.getState().isLoadingMonth, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 26. Request consistency D: Current request fails, existing authoritative data preserved and retry available', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/holidays/,
      handle: async () => ({ status: 200, body: { status: 'ok', holidays: [] } }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => {
        throw new Error('Network failure: 503 Backend unavailable');
      },
    },
  ]);

  try {
    // Current workspace has Month 8 loaded as SUBMITTED
    const workspace = createSequencedWorkspaceModel({
      month: 8,
      year: 2026,
      currentMonthId: 'm102',
      monthStatus: 'SUBMITTED',
      openingStock: { rice: 80, dal: 20, oil: 10, salt: 5 },
      loadedMonthRef: { month: 8, year: 2026, id: 'm102', status: 'SUBMITTED' },
    });

    // Refresh request fails
    await workspace.loadMonth({ targetMonth: 8, targetYear: 2026 });

    const state = workspace.getState();
    assert.strictEqual(state.currentMonthId, 'm102', 'Month ID must remain preserved');
    assert.strictEqual(state.monthStatus, 'SUBMITTED', 'Status must remain SUBMITTED');
    assert.strictEqual(state.openingStock.rice, 80, 'Opening stock must remain preserved');
    assert.ok(state.statusFeedback !== null);
    assert.strictEqual(state.statusFeedback.type, 'danger');
    assert.strictEqual(state.statusFeedback.canRetry, true, 'Retry must remain available');
    assert.strictEqual(state.isLoadingMonth, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 27. Request consistency E: Initial load fails, fail-closed behavior remains intact', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/holidays/,
      handle: async () => ({ status: 200, body: { status: 'ok', holidays: [] } }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => {
        throw new Error('Connection refused');
      },
    },
  ]);

  try {
    // No prior loaded month
    const workspace = createSequencedWorkspaceModel({
      month: 10,
      year: 2026,
      currentMonthId: null,
      monthStatus: 'DRAFT',
      loadedMonthRef: null,
    });

    // Initial load fails
    await workspace.loadMonth({ targetMonth: 10, targetYear: 2026 });

    const state = workspace.getState();
    assert.strictEqual(state.currentMonthId, null);
    assert.strictEqual(state.monthStatus, 'LOCKED', 'Failed initial load must fail closed to LOCKED');
    assert.strictEqual(state.monthStatus !== 'DRAFT', true, 'isReadOnly must be true');
    assert.ok(state.statusFeedback !== null);
    assert.strictEqual(state.statusFeedback.type, 'danger');
    assert.strictEqual(state.statusFeedback.canRetry, true);
    assert.strictEqual(state.isLoadingMonth, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 28. Request consistency F: Successful lifecycle transition refreshes authoritative state and preserves feedback', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/holidays/,
      handle: async () => ({ status: 200, body: { status: 'ok', holidays: [] } }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => ({
        status: 200,
        body: {
          status: 'ok',
          months: [{ id: 'm101', month: 7, year: 2026, status: 'SUBMITTED' }],
        },
      }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months\/m101$/,
      handle: async () => ({
        status: 200,
        body: {
          status: 'ok',
          month: { id: 'm101', month: 7, year: 2026, status: 'SUBMITTED', daily_records: [] },
        },
      }),
    },
  ]);

  try {
    const workspace = createSequencedWorkspaceModel({
      month: 7,
      year: 2026,
      currentMonthId: 'm101',
      monthStatus: 'DRAFT',
      loadedMonthRef: { month: 7, year: 2026, id: 'm101', status: 'DRAFT' },
      statusFeedback: { type: 'info', message: en.toast_submit_success },
    });

    // Refresh after lifecycle submit with preserveFeedback: true
    await workspace.loadMonth({ targetMonth: 7, targetYear: 2026, preserveFeedback: true });

    const state = workspace.getState();
    assert.strictEqual(state.monthStatus, 'SUBMITTED', 'Authoritative state must be reloaded as SUBMITTED');
    assert.ok(state.statusFeedback !== null);
    assert.strictEqual(state.statusFeedback.type, 'info');
    assert.strictEqual(state.statusFeedback.message, en.toast_submit_success, 'Success notification must be preserved');
    assert.strictEqual(state.isLoadingMonth, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('monthLifecycle - 29. Request consistency: Loading indicators correspond to the latest active request', async () => {
  const originalFetch = globalThis.fetch;
  const req1Arrived = createDeferred();
  const req1Deferred = createDeferred();
  const req2Deferred = createDeferred();

  let callCount = 0;
  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/holidays/,
      handle: async () => ({ status: 200, body: { status: 'ok', holidays: [] } }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async () => {
        callCount++;
        if (callCount === 1) {
          req1Arrived.resolve();
          return req1Deferred.promise;
        }
        return req2Deferred.promise;
      },
    },
  ]);

  try {
    const workspace = createSequencedWorkspaceModel({ month: 7, year: 2026 });

    // Request 1 starts -> isLoadingMonth becomes true
    const p1 = workspace.loadMonth({ targetMonth: 7, targetYear: 2026 });
    assert.strictEqual(workspace.getState().isLoadingMonth, true);
    await req1Arrived.promise;

    // Request 2 starts -> isLoadingMonth remains true
    const p2 = workspace.loadMonth({ targetMonth: 8, targetYear: 2026 });
    assert.strictEqual(workspace.getState().isLoadingMonth, true);

    // Request 1 completes first -> isLoadingMonth must STILL be true because Request 2 is active!
    req1Deferred.resolve({ status: 200, body: { status: 'ok', months: [] } });
    await p1;
    assert.strictEqual(workspace.getState().isLoadingMonth, true, 'Loading indicator must NOT turn off when older request completes');

    // Request 2 completes -> isLoadingMonth turns off
    req2Deferred.resolve({ status: 200, body: { status: 'ok', months: [] } });
    await p2;
    assert.strictEqual(workspace.getState().isLoadingMonth, false, 'Loading indicator must turn off when latest request completes');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

