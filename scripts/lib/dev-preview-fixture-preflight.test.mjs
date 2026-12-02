import assert from 'node:assert/strict';
import test from 'node:test';
import { runPreviewInitialization } from './dev-preview-init-runner.mjs';

test('fixture preflight rejects successful sanitize without an exact binding attestation', async () => {
  const events = [];
  const ran = [];
  const result = await runPreviewInitialization({
    fixturePreflight: {
      leaseId: 'NPEL-test-fixture',
      assistantId: 'approved-assistant',
    },
    emit: line => events.push(line),
    run: async ({ step }) => {
      ran.push(step);
      return { category: 'success', exitCode: 0 };
    },
  });

  assert.ok(ran.includes('sanitize'), 'exercise the actual initialization path');
  assert.notEqual(result, 0, 'successful sanitize alone must not authorize preview startup');
});

const fixturePreflight = {
  leaseId: 'NPEL-test-fixture',
  assistantId: 'approved-assistant',
  sourceSha: 'a'.repeat(40),
};

for (const [name, overrides, expected] of [
  ['exact disposable binding', {}, 0],
  ['unattested class', { environmentClass: undefined }, 1],
  ['production class', { environmentClass: 'production' }, 1],
  ['no eligible assistant', { eligibleCount: 0 }, 1],
  ['ambiguous eligible assistants', { eligibleCount: 2 }, 1],
  ['wrong lease', { leaseId: 'another-lease' }, 1],
  ['wrong assistant', { assistantId: 'another-assistant' }, 1],
  ['wrong source', { sourceSha: 'b'.repeat(40) }, 1],
]) {
  test('fixture preflight: ' + name, async () => {
    const events = [];
    const fixtureAttestation = { ...fixturePreflight, environmentClass: 'development', eligibleCount: 1, ...overrides };
    const result = await runPreviewInitialization({
      fixturePreflight,
      emit: line => events.push(line),
      run: async ({ step }) => ({
        category: 'success', exitCode: 0,
        ...(step === 'sanitize' ? { fixtureAttestation } : {}),
      }),
    });
    assert.equal(result, expected);
    assert.ok(events.every(line => !line.includes(fixturePreflight.assistantId)), 'do not log fixture identity');
  });
}
