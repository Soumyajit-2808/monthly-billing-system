import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiUrl } from './client.js';

test('resolveApiUrl - 1. Defaults to relative path when base URL is empty or undefined', () => {
  assert.strictEqual(resolveApiUrl('/api/users/login', ''), '/api/users/login');
  assert.strictEqual(resolveApiUrl('/api/billing/guest-summary', ''), '/api/billing/guest-summary');
  assert.strictEqual(resolveApiUrl('api/users/register', ''), '/api/users/register');
});

test('resolveApiUrl - 2. Prepends absolute production base URL cleanly', () => {
  const base = 'https://api.awcbilling.org';
  assert.strictEqual(
    resolveApiUrl('/api/users/login', base),
    'https://api.awcbilling.org/api/users/login'
  );
  assert.strictEqual(
    resolveApiUrl('/api/months/12/summary', base),
    'https://api.awcbilling.org/api/months/12/summary'
  );
});

test('resolveApiUrl - 3. Trims trailing slashes from base URL', () => {
  const baseWithSlash = 'https://api.awcbilling.org/';
  assert.strictEqual(
    resolveApiUrl('/api/users/login', baseWithSlash),
    'https://api.awcbilling.org/api/users/login'
  );

  const baseWithMultipleSlashes = 'https://api.awcbilling.org///';
  assert.strictEqual(
    resolveApiUrl('/api/users/login', baseWithMultipleSlashes),
    'https://api.awcbilling.org/api/users/login'
  );
});

test('resolveApiUrl - 4. Prevents duplicate /api when base URL ends with /api', () => {
  const baseEndingInApi = 'https://api.awcbilling.org/api';
  assert.strictEqual(
    resolveApiUrl('/api/users/login', baseEndingInApi),
    'https://api.awcbilling.org/api/users/login'
  );

  const baseEndingInApiSlash = 'https://api.awcbilling.org/api/';
  assert.strictEqual(
    resolveApiUrl('/api/users/login', baseEndingInApiSlash),
    'https://api.awcbilling.org/api/users/login'
  );

  assert.strictEqual(
    resolveApiUrl('/api', baseEndingInApi),
    'https://api.awcbilling.org/api'
  );
});

test('resolveApiUrl - 5. Preserves fully-qualified external URLs without alteration', () => {
  assert.strictEqual(
    resolveApiUrl('https://s3.amazonaws.com/uploads/receipt.pdf', 'https://api.awcbilling.org'),
    'https://s3.amazonaws.com/uploads/receipt.pdf'
  );
  assert.strictEqual(
    resolveApiUrl('http://localhost:8080/metrics', ''),
    'http://localhost:8080/metrics'
  );
});
