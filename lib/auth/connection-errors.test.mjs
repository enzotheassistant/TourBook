import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthConnectionProblem, isAuthConnectionError } from './connection-errors.ts';

function named(name, extra = {}) {
  return Object.assign(new Error('x'), { name }, extra);
}

test('a request that never got through counts as a connection problem', () => {
  assert.equal(isAuthConnectionError(named('AuthRetryableFetchError', { status: 0 })), true);
  assert.equal(isAuthConnectionError(new TypeError('Failed to fetch')), true);
});

test('an error page from the service (not a real reply) counts as a connection problem', () => {
  assert.equal(isAuthConnectionError(named('AuthUnknownError')), true);
  assert.equal(isAuthConnectionError(named('AuthApiError', { status: 526 })), true);
  assert.equal(isAuthConnectionError(named('AuthApiError', { status: 503 })), true);
});

test('being genuinely signed out is NOT a connection problem', () => {
  assert.equal(isAuthConnectionError(named('AuthSessionMissingError', { status: 400 })), false);
  assert.equal(isAuthConnectionError(named('AuthApiError', { status: 401 })), false);
  assert.equal(isAuthConnectionError(named('AuthApiError', { status: 400, code: 'refresh_token_not_found' })), false);
});

test('nothing to look at is not a connection problem', () => {
  assert.equal(isAuthConnectionError(null), false);
  assert.equal(isAuthConnectionError(undefined), false);
  assert.equal(isAuthConnectionError('oops'), false);
});

test('the browser-side signal is itself recognisable', () => {
  const problem = new AuthConnectionProblem();
  assert.equal(problem.name, 'AuthConnectionProblem');
  assert.ok(problem instanceof Error);
});
