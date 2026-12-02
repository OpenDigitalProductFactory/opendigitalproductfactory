import { spawn } from 'node:child_process';
import { isEntryModule } from './entry-module.mjs';
import { formatPreviewInitEvent } from './dev-preview-init-diagnostics.mjs';

export const PREVIEW_INIT_STEPS = Object.freeze([
  { step: 'install', cwd: '/workspace', command: 'pnpm', args: ['install', '--frozen-lockfile'] },
  { step: 'generate', cwd: '/workspace', command: 'pnpm', args: ['--filter', '@dpf/db', 'exec', 'prisma', 'generate'] },
  { step: 'migrate', cwd: '/workspace', command: 'pnpm', args: ['--filter', '@dpf/db', 'exec', 'node', './scripts/dev-preview-migrate-deploy.mjs'] },
  { step: 'sanitize', cwd: '/app', command: 'pnpm', args: ['--filter', '@dpf/db', 'exec', 'tsx', 'src/sanitized-clone.ts'] },
].map(spec => Object.freeze({ ...spec, args: Object.freeze(spec.args) })));

const FIXTURE_ATTESTATION_PREFIX = 'DPF_PREVIEW_FIXTURE_ATTESTATION ';

function runStep(spec, fixturePreflight) {
  return new Promise(resolve => {
    let child;
    const capture = Boolean(fixturePreflight && spec.step === 'sanitize');
    let pending = '', attestation, count = 0;
    try {
      child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: process.env,
        stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'] });
    } catch { resolve({ category: 'unavailable', exitCode: null }); return; }
    if (capture) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        pending += chunk;
        let end;
        while ((end = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (!line.startsWith(FIXTURE_ATTESTATION_PREFIX)) continue;
          count++;
          try { attestation = JSON.parse(line.slice(FIXTURE_ATTESTATION_PREFIX.length)); }
          catch { attestation = undefined; }
        }
        if (pending.length > 4096) pending = '';
      });
    }
    child.once('error', () => resolve({ category: 'unavailable', exitCode: null }));
    child.once('close', code => resolve(code === 0 ? { category: 'success', exitCode: 0, fixtureAttestation: count === 1 ? attestation : undefined }
      : Number.isInteger(code) && code > 0 && code <= 255 ? { category: 'exit', exitCode: code }
        : { category: 'signal', exitCode: null }));
  });
}

/** The CLI always runs the fixed commands; injected steps are for source-local tests. */
export async function runPreviewInitialization({ steps = PREVIEW_INIT_STEPS,
  emit = line => process.stdout.write(line + '\n'), run = runStep, fixturePreflight } = {}) {
  if (steps.length !== PREVIEW_INIT_STEPS.length
      || steps.some((spec, index) => spec.step !== PREVIEW_INIT_STEPS[index].step)) {
    throw new Error('preview_init_steps_invalid');
  }
  for (const spec of steps) {
    emit(formatPreviewInitEvent({ version: 1, step: spec.step, state: 'started', category: 'running', exitCode: null }));
    const result = await run(spec, fixturePreflight);
    if (spec.step === 'sanitize' && fixturePreflight && result.category === 'success') {
      const proof = result.fixtureAttestation;
      if (proof?.environmentClass !== 'development' || proof.eligibleCount !== 1
          || !fixturePreflight.leaseId || proof.leaseId !== fixturePreflight.leaseId
          || !fixturePreflight.assistantId || proof.assistantId !== fixturePreflight.assistantId
          || !fixturePreflight.sourceSha || proof.sourceSha !== fixturePreflight.sourceSha) {
        emit(formatPreviewInitEvent({ version: 1, step: spec.step, state: 'failed', category: 'exit', exitCode: 1 }));
        return 1;
      }
    }
    emit(formatPreviewInitEvent({ version: 1, step: spec.step,
      state: result.category === 'success' ? 'passed' : 'failed',
      category: result.category, exitCode: result.exitCode }));
    if (result.category !== 'success') return result.exitCode ?? 1;
  }
  return 0;
}

if (isEntryModule(import.meta.url)) {
  try {
    const fixturePreflight = process.env.DPF_PREVIEW_ISOLATED_FIXTURE === '1' ? {
      leaseId: process.env.DPF_PREVIEW_LEASE_ID,
      sourceSha: process.env.DPF_PREVIEW_SOURCE_SHA,
      assistantId: process.env.DPF_PREVIEW_FIXTURE_ASSISTANT,
    } : undefined;
    process.exitCode = await runPreviewInitialization({ fixturePreflight });
  }
  catch { console.error('preview_initialization_unavailable'); process.exitCode = 1; }
}
