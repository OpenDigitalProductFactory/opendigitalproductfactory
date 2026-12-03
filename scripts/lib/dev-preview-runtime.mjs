import { PREVIEW_DATABASE_IDENTITY_SQL, previewLogicalRuntimeId } from "../../packages/integration-shared/src/preview-db-identity.cjs";
import { DELIVERY_WORKFLOW_TOOLS, deliveryReadinessFromDiscovery } from '../../packages/integration-shared/src/delivery-readiness-contract.cjs';
import { previewMountMatches } from '../../packages/integration-shared/src/preview-mount-identity.cjs';
import { createPreviewDeclaration, assertPreviewDeclarationFile, previewDeclarationMount, assertPreviewDeclarationMount, reclaimPreviewDeclaration, stopDeclarationWriters } from './dev-preview-declaration.mjs';
export const REQUIRED_PREVIEW_DELIVERY_TOOLS = DELIVERY_WORKFLOW_TOOLS;
import { gitText } from './git.mjs';
import { spawn } from 'node:child_process';
import { readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve, isAbsolute } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolveDpfStatePath } from './resolve-compose-install-context.mjs';
import { validateComposeSafety } from './compose-safety.mjs';
import { resolveMcpCredential } from './mcp-credential.mjs';
import { mcpCall } from './mcp-client.mjs';
import { superviseLeaseRun, admittedLeaseTtlMs, createRetryableRelease } from './lease-supervisor.mjs';
import { observePreviewReservation } from './host-reservation-observation.mjs';
import { sampleLocalCiHostPressure } from './local-ci-host-pressure.mjs';
import { sanitizeForLog } from './safe-log.mjs';
import { createPreviewInitEventReader } from './dev-preview-init-diagnostics.mjs';

export function supervisePreviewRun({ binding, call, ...options }) {
  return superviseLeaseRun({ ...options, release: undefined,
    observeReservation: () => observePreviewReservation({ binding, call }) });
}

export function assertToolReadiness(response) {
  const report = deliveryReadinessFromDiscovery(response);
  const denied = [...new Set([...report.missingTokenTools, ...report.missingCoworkerTools, ...report.unavailableTools])];
  if (!report.ready) throw new Error(`preview_delivery_permissions_incomplete:${denied.join(',')}; platform administrator must reconcile approved permissions; client cannot self-grant`);
}

export async function assertAdmittedWorktreePath(admittedPath, worktree) {
  if (typeof admittedPath !== 'string' || !admittedPath.trim() || !isAbsolute(admittedPath)) {
    throw new Error('preview_admission_binding_mismatch');
  }
  let canonicalPath;
  try { canonicalPath = await realpath(admittedPath); }
  catch { throw new Error('preview_admission_binding_mismatch'); }
  if (canonicalPath !== worktree) throw new Error('preview_admission_binding_mismatch');
}

export function previewOverride({ worktree, sha, leaseId, cloneImage, declarationPath, fixturePreflight }) {
  const service = () => ({
    volumes: [{ type: 'bind', source: worktree, target: '/workspace' }],
    labels: { 'dpf.preview.lease': leaseId, 'dpf.preview.sha': sha },
    environment: { DPF_ENVIRONMENT: 'dev', DPF_ENVIRONMENT_CLASS: 'development', DPF_PREVIEW_SOURCE_SHA: sha, DPF_PREVIEW_LEASE_ID: leaseId, AUTH_SECRET: '${DPF_PREVIEW_AUTH_SECRET:?preview auth prerequisite}' },
  });
  const init = service();
  if (cloneImage) {
    init.image = cloneImage;
    init.entrypoint = ['/bin/sh', '-c'];
    init.command = ['node /app/scripts/lib/dev-preview-init-runner.mjs'];
    init.labels['dpf.preview.clone-image'] = cloneImage;
  }
  const portal = service();
  if (fixturePreflight) {
    Object.assign(init.environment, {
      DPF_PREVIEW_ISOLATED_FIXTURE: '1',
      DPF_PREVIEW_FIXTURE_ASSISTANT: fixturePreflight.assistantId,
      DPF_PREVIEW_FIXTURE_CLIENT: fixturePreflight.clientId,
      DPF_PREVIEW_FIXTURE_REDIRECT: fixturePreflight.redirect,
      DPF_PREVIEW_FIXTURE_EXPIRES: fixturePreflight.expiresAt,
    });
    portal.environment.DPF_PREVIEW_ISOLATED_FIXTURE = '1';
    portal.environment.DPF_PREVIEW_FIXTURE_ASSISTANT = fixturePreflight.assistantId;
    portal.environment.DPF_PREVIEW_FIXTURE_CLIENT = fixturePreflight.clientId;
  }
  portal.ports = [{ host_ip: '127.0.0.1', published: '3001', target: 3000, protocol: 'tcp' }];
  if (declarationPath) portal.volumes.push(previewDeclarationMount(declarationPath));
  return { services: { 'dev-init': init, 'dev-portal': portal } };
}

// JSON values remain valid YAML and quote all dynamic content. Only this fixed
// Compose tag is YAML-specific: plain arrays merge by host IP and retain broad
// inherited bindings. Compose >=2.24.4 replaces the complete port attribute.
export function serializePreviewOverride(identity) {
  const { services } = previewOverride(identity);
  return 'services:\n' + Object.entries(services).map(([name, service]) =>
    '  ' + JSON.stringify(name) + ':\n' + Object.entries(service).map(([key, value]) =>
      '    ' + JSON.stringify(key) + ': ' + (key === 'ports' ? '!override ' : '') + JSON.stringify(value) + '\n'
    ).join('')
  ).join('');
}

function assertPreviewPorts(ports, actual = false) {
  const valid = Array.isArray(ports) && ports.length > 0 && ports.every(port => port && (actual
    ? ['127.0.0.1', '::1'].includes(port.HostIp) && port.HostPort === '3001'
    : ['127.0.0.1', '::1'].includes(port.host_ip) && String(port.published) === '3001'
      && port.target === 3000 && port.protocol === 'tcp'));
  if (!valid) throw new Error(actual ? 'preview_actual_port_binding_mismatch' : 'preview_port_binding_mismatch');
}

export function assertPreviewConfig(config, { worktree, sha, leaseId, declarationPath, fixturePreflight }) {
  for (const name of ['dev-init', 'dev-portal']) {
    const service = config.services?.[name];
    const mount = service?.volumes?.find(volume => volume.target === '/workspace');
    if (mount?.type !== 'bind' || resolve(mount.source) !== worktree) throw new Error(`preview_mount_mismatch:${name}`);
    if (service.environment?.DPF_ENVIRONMENT_CLASS !== 'development'
        || service.labels?.['dpf.preview.sha'] !== sha
        || service.labels?.['dpf.preview.lease'] !== leaseId) throw new Error(`preview_identity_mismatch:${name}`);
  }
  assertPreviewPorts(config.services['dev-portal'].ports);
  assertPreviewDeclarationMount(config.services['dev-portal'].volumes, { declarationPath });
  const init = config.services['dev-init'].environment;
  const portalEnv = config.services['dev-portal'].environment;
  if (fixturePreflight) {
    for (const env of [init, portalEnv]) {
      if (env.DPF_PREVIEW_ISOLATED_FIXTURE !== '1'
          || env.DPF_PREVIEW_FIXTURE_ASSISTANT !== fixturePreflight.assistantId
          || env.DPF_PREVIEW_FIXTURE_CLIENT !== fixturePreflight.clientId) {
        throw new Error('preview_fixture_configuration_mismatch');
      }
    }
    if (init.DPF_PREVIEW_FIXTURE_REDIRECT !== fixturePreflight.redirect
        || init.DPF_PREVIEW_FIXTURE_EXPIRES !== fixturePreflight.expiresAt) throw new Error('preview_fixture_configuration_mismatch');
  } else if ([init, portalEnv].some(env => env.DPF_PREVIEW_ISOLATED_FIXTURE === '1')) {
    throw new Error('preview_fixture_configuration_unadmitted');
  }
  if (!init.CONTRIBUTOR_PREVIEW_PASSWORD || !init.PRODUCTION_DATABASE_URL || !init.DATABASE_URL
      || init.PRODUCTION_DATABASE_URL === init.DATABASE_URL) throw new Error('preview_prerequisites_incomplete');
  if (config.services['dev-portal'].environment.DATABASE_URL !== init.DATABASE_URL) throw new Error('preview_portal_database_mismatch');
  const destination = new URL(init.DATABASE_URL);
  if (destination.hostname !== 'dev-postgres' || destination.pathname !== '/dpf') throw new Error('preview_destination_not_disposable');
}

export function assertPreviewContainer(container, { worktree, sha, leaseId, dockerOperatingSystem, declarationPath }) {
  const mount = container.Mounts?.find(volume => volume.Destination === '/workspace');
  if (mount?.Type !== 'bind' || !previewMountMatches(mount.Source, worktree, dockerOperatingSystem)) throw new Error('preview_actual_mount_mismatch');
  if (!container.Config?.Env?.includes('DPF_ENVIRONMENT_CLASS=development')
      || !container.Config?.Env?.includes(`DPF_PREVIEW_SOURCE_SHA=${sha}`)
      || !container.Config?.Env?.includes(`DPF_PREVIEW_LEASE_ID=${leaseId}`)) throw new Error('preview_actual_environment_mismatch');
  if (container.Config?.Labels?.['dpf.preview.sha'] !== sha
      || container.Config?.Labels?.['dpf.preview.lease'] !== leaseId) throw new Error('preview_actual_identity_mismatch');
  const ports = container.NetworkSettings?.Ports;
  // Exposed but unpublished ports are null. No other published target may
  // evade the preview-only loopback mapping verified by the rendered config.
  if (Object.entries(ports ?? {}).some(([key, bindings]) => key !== '3000/tcp'
      && bindings !== null && !(Array.isArray(bindings) && bindings.length === 0))) {
    throw new Error('preview_actual_port_binding_mismatch');
  }
  assertPreviewPorts(ports?.['3000/tcp'], true);
  assertPreviewDeclarationMount(container.Mounts, { declarationPath, dockerOperatingSystem }, true);
}

export async function inspectPreviewBinding({ runner, id, identity }) {
  const [container] = JSON.parse(await runner.run(['inspect', id]));
  // Read on every inspection, including renewals. Failed metadata supplies no
  // alias authority; direct POSIX and existing Windows bindings still compare.
  const dockerOperatingSystem = await runner.run(['info', '--format', '{{.OperatingSystem}}'], { timeoutMs: 10000 })
    .catch(error => { if (isPreviewHostResourceError(error)) throw error; return undefined; });
  assertPreviewContainer(container, { ...identity, dockerOperatingSystem });
}

// Output from config/inspect may contain secrets. Capture it privately and report
// only the exit code on failure; never echo command arguments or child output.
const HOST_RESOURCE_SPAWN_CODES = new Set(['ENFILE', 'EMFILE', 'EAGAIN', 'ENOMEM']);
const SAFE_SPAWN_CODES = new Set([...HOST_RESOURCE_SPAWN_CODES, 'ENOENT', 'EACCES']);

function previewProcessUnavailable(error) {
  return Object.assign(new Error('preview_process_unavailable'), {
    code: SAFE_SPAWN_CODES.has(error?.code) ? error.code : 'UNKNOWN',
  });
}

export function isPreviewHostResourceError(error) {
  return HOST_RESOURCE_SPAWN_CODES.has(error?.code);
}

/** Attempt both owned cleanup layers even if one fails; never claim success. */
export async function terminateOwnedPreview({ runner, stopOwned, finish }) {
  let failed = false;
  try { if (await runner.terminate() === false) failed = true; } catch { failed = true; }
  try { await stopOwned(); } catch { failed = true; } finally { finish(); }
  if (failed) throw new Error('preview_owned_fence_unverified');
}

export function commandRunner({ docker = 'docker', env = process.env } = {}) {
  const children = new Set();
  return {
    async run(args, { capture = true, bin = docker, timeoutMs, onInitEvent } = {}) {
      return new Promise((done, fail) => {
        let child, timer, settled = false;
        let output = '';
        let lastInitEvent, observerFailed = false;
        const diagnostics = typeof onInitEvent === 'function' ? createPreviewInitEventReader(event => {
          lastInitEvent = event;
          try { onInitEvent(event); } catch { observerFailed = true; }
        }) : null;
        let timedOut = false;
        const finished = (error, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // An error does not prove that a successfully spawned process exited.
          // Keep that handle supervised until close/confirmed termination.
          if (!child?.pid || child.exitCode != null || child.signalCode != null) children.delete(child);
          if (error) fail(error); else done(value);
        };
        try { child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); }
        catch (error) { finished(previewProcessUnavailable(error)); return; }
        children.add(child);
        // Failed spawn may leave both streams absent. Subscribe before touching
        // stdio, and consume late errors even after the promise has settled.
        child.on('error', error => finished(previewProcessUnavailable(error)));
        const hasStdio = Boolean(child.stdout && child.stderr);
        child.once('close', code => {
          children.delete(child);
          if (settled) return;
          diagnostics?.finish();
          if (!hasStdio) { finished(previewProcessUnavailable()); return; }
          if (observerFailed) { finished(new Error('preview_init_diagnostics_unavailable')); return; }
          if (timedOut) { finished(new Error('preview_operation_timeout')); return; }
          if (code === 0) {
            if (diagnostics && !diagnostics.completed) { finished(new Error('preview_init_completion_unverified')); return; }
            finished(null, output.trim()); return;
          }
          const failure = lastInitEvent?.state === 'failed' ? lastInitEvent : null;
          finished(new Error(failure ? `preview_initialization_failed:${failure.step}:${failure.category}${failure.exitCode === null ? '' : `-${failure.exitCode}`}`
            : `preview_operation_failed:${Number.isInteger(code) ? `exit-${code}` : 'terminated'}`));
        });
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) timer = setTimeout(() => {
          if (settled) return;
          timedOut = true;
          try { child.kill('SIGKILL'); } catch (error) { finished(previewProcessUnavailable(error)); }
        }, timeoutMs);
        try {
          child.stdout?.on('data', chunk => {
            if (diagnostics) diagnostics.write(chunk);
            else if (capture) output += chunk;
          });
          child.stderr?.resume();
        } catch (error) { finished(previewProcessUnavailable(error)); }
      });
    },
    async terminate() {
      const results = await Promise.all([...children].map(child => {
        if (!child.pid || child.exitCode != null || child.signalCode != null) return true;
        return new Promise(resolve => {
          let settled = false;
          const finish = value => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            child.off('close', closed); child.off('error', failed);
            resolve(value);
          };
          const closed = () => finish(true), failed = () => finish(false);
          const timer = setTimeout(() => finish(false), 5_000);
          child.once('close', closed); child.once('error', failed);
          try { child.kill('SIGKILL'); } catch { finish(false); }
        });
      }));
      return results.every(Boolean);
    },
  };
}

/** Low-cardinality diagnostics: transport messages may contain secrets. */
export function previewLeaseEventSummary(event, startupTiming) {
  if (event.type === 'reservation-observed' || event.type === 'reservation-observation-unavailable') {
    const observation = event.observation;
    const reservationState = ['pending', 'settled', 'unknown'].includes(observation?.reservationState)
      ? observation.reservationState : 'unknown';
    const leaseStatus = ['active', 'queued', 'released', 'cancelled', 'expired'].includes(observation?.leaseStatus)
      ? observation.leaseStatus : undefined;
    return { type: event.type, reservationState, ...(leaseStatus ? { leaseStatus } : {}), processCleanupVerified: false };
  }
  if (!['authority-deadline', 'heartbeat-lost', 'heartbeat-uncertain', 'fence-termination-failed', 'release-failed'].includes(event.type)) return null;
  const reason = typeof event.reason === 'string' ? event.reason : '';
  let category = 'unclassified';
  if (reason === 'lease-authority-deadline') category = 'authority-deadline';
  else if (reason === 'preview_binding_changed') category = 'source-binding';
  else if (reason === 'preview_host_resource_unavailable') category = 'host-resource';
  else if (reason === 'preview_process_unavailable') category = 'process-unavailable';
  else if (reason === 'preview_owned_fence_unverified') category = 'owned-cleanup';
  else if (['preview_startup_exceeded_budget', 'preview_init_not_running',
    'preview_init_status_unverified', 'preview_init_exceeded_ceiling',
    'preview_init_progress_stalled', 'preview_serve_startup_exceeded_budget'].includes(reason)) category = 'startup-liveness';
  else if (/timed out|ETIMEDOUT/i.test(reason)) category = 'transport-timeout';
  else if (/ECONNRESET|ECONNREFUSED/i.test(reason)) category = 'transport-connection';
  else if (/invalid JSON/i.test(reason)) category = 'transport-response';
  return { type: event.type, category, ...(category === 'startup-liveness' && startupTiming ? { reason, ...startupTiming } : {}) };
}

export function protectedServiceIdentity(containers) {
  // Compose stamps project/service labels onto the images it builds, so a bare `docker run`
  // of a built image or a `compose run` one-off carries them too. Only a real service
  // container has oneoff=False; anything else is transient and must not trip the fence.
  return containers.filter(container => container.Config?.Labels?.['com.docker.compose.oneoff'] === 'False'
    && !container.Config?.Labels?.['com.docker.compose.service']?.startsWith('dev-'))
    .map(container => ({ id: container.Id, service: container.Config?.Labels?.['com.docker.compose.service'],
      startedAt: container.State?.StartedAt, running: container.State?.Running,
      volumes: (container.Mounts || []).filter(mount => mount.Type === 'volume').map(mount => [mount.Destination, mount.Name]) }))
    .sort((left, right) => String(left.service).localeCompare(String(right.service)));
}

export async function stopOwnedPreviewContainers({ runner, leaseId, projectName, initName, ownedIds = new Set() }) {
  const failures = [];
  const candidates = new Set();
  // Compose can create a portal before returning an error or being fenced.
  // Discover it independently of the post-start inspection's recorded IDs.
  const queries = [
    ['ps', '-aq', '--no-trunc', '--filter', `label=dpf.preview.lease=${leaseId}`,
      '--filter', `label=com.docker.compose.project=${projectName}`,
      '--filter', 'label=com.docker.compose.service=dev-portal'],
    ['ps', '-aq', '--no-trunc', '--filter', `name=^/${initName}$`],
    ...[...ownedIds].map(id => ['ps', '-aq', '--no-trunc', '--filter', `id=${id}`]),
  ];
  for (const query of queries) {
    try { for (const id of (await runner.run(query)).split(/\s+/).filter(Boolean)) candidates.add(id); }
    catch (error) { failures.push(error); }
  }
  for (const id of candidates) {
    try {
      const [container] = JSON.parse(await runner.run(['inspect', id]));
      if (!container || container.Id !== id) throw new Error('preview_cleanup_identity_unverified');
      const labels = container.Config?.Labels || {};
      const service = labels['com.docker.compose.service'];
      if (labels['dpf.preview.lease'] !== leaseId || labels['com.docker.compose.project'] !== projectName) continue;
      if (service === 'dev-portal' || (service === 'dev-init' && container.Name === `/${initName}`)) {
        await runner.run(['stop', container.Id]);
      }
    } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'preview_owned_cleanup_failed');
}

// BI-E95458DE: an unchecked initializer renewed for ~86 minutes before a
// portal existed. Keep both a local inactivity budget and an absolute init
// ceiling (two default idle windows). Write activity is not proof of committed
// clone progress. Neither budget changes the server's contended hold or TTL,
// and initialization must not consume readiness time.
export const PREVIEW_STARTUP_BUDGET_MS = 20 * 60_000;
export const PREVIEW_INIT_CEILING_MS = 2 * PREVIEW_STARTUP_BUDGET_MS;
export const PREVIEW_READY_BUDGET_MS = 120_000;
// `compose run` may not have created the init container by the first renewal.
export const PREVIEW_INIT_GRACE_MS = 30_000;

export function previewStartupBudgetMs(env = process.env) {
  return configuredBudgetMs(env.DPF_DEV_PORTAL_STARTUP_BUDGET_MINUTES, PREVIEW_STARTUP_BUDGET_MS);
}

export function previewInitCeilingMs(env = process.env) {
  return configuredBudgetMs(env.DPF_DEV_PORTAL_INIT_MAX_MINUTES, PREVIEW_INIT_CEILING_MS);
}

function configuredBudgetMs(value, fallback) {
  const ms = Number(value) * 60_000;
  return Number.isFinite(ms) && ms > 0 ? ms : fallback;
}

/** Why renewal must stop during startup, or null while startup is still live. */
export function previewStartupLiveness({ phase, phaseStartedAtMs, lastInitProgressAtMs = phaseStartedAtMs, initCompletedAtMs, nowMs, initRunning,
  budgetMs = PREVIEW_STARTUP_BUDGET_MS, graceMs = PREVIEW_INIT_GRACE_MS }) {
  // A serving preview is checked against its owned container instead.
  if (phase === 'serving') return null;
  if (phase === 'start') {
    return nowMs - phaseStartedAtMs >= PREVIEW_READY_BUDGET_MS ? 'preview_serve_startup_exceeded_budget' : null;
  }
  if (phase === 'init') {
    if (!initRunning && nowMs - (initCompletedAtMs ?? phaseStartedAtMs) > graceMs) return 'preview_init_not_running';
    return nowMs - lastInitProgressAtMs > budgetMs ? 'preview_init_progress_stalled' : null;
  }
  if (nowMs - phaseStartedAtMs > (phase === 'launch' ? PREVIEW_READY_BUDGET_MS : budgetMs)) return 'preview_startup_exceeded_budget';
  return null;
}

export function previewStartupTiming(startup, nowMs) {
  const elapsed = (from, to = nowMs) => from == null ? null : Math.max(0, Math.round(to - from));
  return { phase: startup.phase, phaseElapsedMs: elapsed(startup.phaseStartedAtMs),
    initElapsedMs: elapsed(startup.initAt, startup.launchAt),
    sanitizeElapsedMs: elapsed(startup.sanitizeAt, startup.sanitizeFinishedAt),
    serveStartupElapsedMs: elapsed(startup.startAt) };
}

// Compare the same disposable DB statistics epoch. First observations,
// replacement/reset counters and failed reads are not proof of progress.
export function createPreviewCloneProgress(read) {
  let previous;
  return async () => {
    let sample;
    try { sample = await read(); } catch { return false; }
    if (typeof sample?.epoch !== 'string' || typeof sample.inserted !== 'bigint') return false;
    if (previous?.epoch === sample.epoch && sample.inserted <= previous.inserted) return false;
    const progressed = previous?.epoch === sample.epoch;
    previous = sample;
    return progressed;
  };
}

function previewInitCeilingHold(startup, nowMs, initCeilingMs) {
  return startup.phase === 'init' && nowMs - startup.phaseStartedAtMs >= initCeilingMs
    ? { success: false, error: 'preview_init_exceeded_ceiling' } : null;
}

export async function checkPreviewStartupRenewal({ startup, observeInit, observeCloneProgress, budgetMs,
  initCeilingMs = PREVIEW_INIT_CEILING_MS, now = () => performance.now() }) {
  const ceilingHold = () => previewInitCeilingHold(startup, now(), initCeilingMs);
  let hold = ceilingHold();
  if (hold) return hold;
  let running;
  if (startup.phase === 'init') {
    try { running = await observeInit(); } catch {}
    hold = ceilingHold();
    if (hold) return hold;
    if (startup.phase === 'init' && typeof running !== 'boolean') {
      // Unreachable Docker is not a stopped container. Retry only within the
      // last native authority interval, with no authority renewal on this read.
      return { success: false, error: 'preview_init_status_unverified', data: { retryable: true } };
    }
  }
  if (running && startup.phase === 'init' && startup.sanitizeAt != null && startup.sanitizeFinishedAt == null
      && await observeCloneProgress() && startup.phase === 'init' && startup.sanitizeFinishedAt == null) {
    startup.lastInitProgressAtMs = now();
  }
  hold = ceilingHold();
  if (hold) return hold;
  const stalled = previewStartupLiveness({ ...startup, nowMs: now(), budgetMs, initRunning: running });
  return stalled ? { success: false, error: stalled } : null;
}

export async function verifyPreviewHealth({ body, sha, leaseId, inspect, deadline, signal, now = () => performance.now() }) {
  if (body?.status !== 'ok' || signal?.aborted) return false;
  // Preserved feature commits may predate the optional identity response.
  // The owned container and source are always verified independently.
  if (body.preview && (body.preview.sourceSha !== sha || body.preview.leaseId !== leaseId)) throw new Error('preview_served_identity_mismatch');
  await inspect();
  return !signal?.aborted && now() < deadline;
}

export async function runPreviewLifecycle({ compose, inspect, verifySource, stopOwned, ready, wait, active, signal, onPhase = () => {}, onInitEvent = () => {} }) {
  // Preparation/configuration/image admission is completed by the caller first.
  // A failed initialization can never reach the start operation.
  await verifySource();
  if (signal?.aborted) return;
  await compose(['stop', 'dev-portal']);
  if (signal?.aborted) return;
  await compose(['up', '-d', '--no-deps', '--no-recreate', '--no-build', '--wait', 'dev-postgres']);
  try {
    if (signal?.aborted) return;
    onPhase('init');
    await compose(['run', '--rm', '--no-deps', '--name', active.initName, 'dev-init'], { onInitEvent });
    if (signal?.aborted) return;
    onPhase('launch');
    await verifySource();
    if (signal?.aborted) return;
    await compose(['up', '-d', '--no-deps', '--no-build', 'dev-portal']);
    if (signal?.aborted) return;
    onPhase('start');
    await inspect();
    if (signal?.aborted || await ready() === false || signal?.aborted) return;
    onPhase('serving');
    await wait();
  } finally { await stopOwned(); }
}

export async function assertPreviewInitializerImage(runner, containerId, expectedCloneDigest) {
  await runner.run(['exec', containerId, 'test', '-f', '/app/packages/db/src/sanitized-clone-batches.ts']);
  for (const file of ['dev-preview-init-runner.mjs', 'dev-preview-init-diagnostics.mjs']) {
    await runner.run(['exec', containerId, 'test', '-f', `/app/scripts/lib/${file}`])
      .catch(() => { throw new Error('preview_initializer_diagnostics_unavailable'); });
  }
  if (typeof expectedCloneDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedCloneDigest)) {
    throw new Error('preview_initializer_clone_source_unverified');
  }
  const actual = await runner.run(['exec', containerId, 'node', '-e',
    'const fs=require("fs"),c=require("crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync("/app/packages/db/src/sanitized-clone.ts")).digest("hex"));'])
    .catch(() => { throw new Error('preview_initializer_clone_source_unavailable'); });
  if (actual !== expectedCloneDigest) throw new Error('preview_initializer_clone_source_mismatch');
}

async function runAdmittedPreview(env, cleanupState) {
  const worktree = await realpath(env.DPF_DEV_WORKTREE || '');
  const leaseId = env.DPF_DEV_PORTAL_LEASE_ID;
  const ownerSessionId = env.DPF_DEV_PORTAL_OWNER_SESSION_ID;
  if (!leaseId || !ownerSessionId) throw new Error('preview_admission_missing');
  const statePath = resolveDpfStatePath({ env, home: homedir() });
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  const root = await realpath(state.installPath);
  const files = state.composeFiles?.map(file => resolve(root, file));
  if (!files?.length) throw new Error('preview_install_compose_missing');
  // Canonical settings stay at the install. The override contains no secrets.
  const envFile = resolve(root, '.env');
  await readFile(envFile); // Mandatory install prerequisites, before runtime mutation.
  const runtimeEnv = { ...env, CONTRIBUTOR_PREVIEW_PASSWORD: randomBytes(32).toString('base64url'), DPF_PREVIEW_AUTH_SECRET: randomBytes(48).toString('base64url'), DPF_DEV_WORKTREE: worktree };
  const runner = commandRunner({ docker: env.DPF_DEV_PORTAL_DOCKER_BIN || 'docker', env: runtimeEnv });
  const git = async args => gitText(args, { cwd: worktree });
  const sha = await git(['rev-parse', 'HEAD']);
  const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (env.DPF_DEV_PORTAL_SOURCE_SHA !== sha) throw new Error('preview_claim_source_changed');
  if (branch === 'HEAD' || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('preview_source_not_topic_commit');
  const verifySource = async () => {
    if ((await git(['rev-parse', 'HEAD'])) !== sha || (await git(['rev-parse', '--abbrev-ref', 'HEAD'])) !== branch
        || await git(['status', '--porcelain'])) throw new Error('preview_source_changed');
  };
  await verifySource();
  // Use the running canonical image for clone implementation, independently
  // of preserved feature source. Never build a substitute image here.
  const portals = (await runner.run(['ps', '-q', '--filter', `label=com.docker.compose.project=${state.composeProjectName || 'dpf'}`, '--filter', 'label=com.docker.compose.service=portal'])).split(/\s+/).filter(Boolean);
  if (portals.length !== 1) throw new Error('preview_canonical_runtime_unavailable');
  const [canonical] = JSON.parse(await runner.run(['inspect', portals[0]]));
  if (!canonical.State?.Running || !/^sha256:[a-f0-9]{64}$/.test(canonical.Image)) throw new Error('preview_canonical_image_unverified');
  // An install predating this repair is not ready to initialize an old feature.
  const cloneDigest = createHash('sha256').update(await readFile(resolve(worktree, 'packages/db/src/sanitized-clone.ts'))).digest('hex');
  await assertPreviewInitializerImage(runner, portals[0], cloneDigest);
  const declaration = await createPreviewDeclaration({ worktree, stateDirectory: dirname(statePath) });
  const fixturePreflight = env.DPF_DEV_PORTAL_ISOLATED_FIXTURE === '1' ? {
    assistantId: env.DPF_DEV_PORTAL_FIXTURE_ASSISTANT,
    clientId: env.DPF_DEV_PORTAL_FIXTURE_CLIENT,
    redirect: env.DPF_DEV_PORTAL_FIXTURE_REDIRECT,
    expiresAt: env.DPF_DEV_PORTAL_LEASE_EXPIRES_AT,
  } : undefined;
  if (fixturePreflight && Object.values(fixturePreflight).some(value => typeof value !== 'string' || !value)) {
    throw new Error('preview_fixture_prerequisites_missing');
  }
  const identity = { worktree, sha, leaseId, cloneImage: canonical.Image, declarationPath: declaration.path, fixturePreflight };
  const overridePath = resolve(dirname(statePath), `preview-${randomBytes(12).toString('hex')}.yaml`);
  const base = ['compose', '-p', state.composeProjectName || 'dpf', '--project-directory', root, '--env-file', envFile,
    ...files.flatMap(file => ['-f', file]), '-f', overridePath, '--profile', 'dev'];
  let protectedBefore;
  const protectedSnapshot = async () => {
    const ids = (await runner.run(['ps', '-aq', '--filter', `label=com.docker.compose.project=${state.composeProjectName || 'dpf'}`])).split(/\s+/).filter(Boolean);
    return ids.length ? protectedServiceIdentity(JSON.parse(await runner.run(['inspect', ...ids]))) : [];
  };
  const compose = async (args, options) => {
    const safety = validateComposeSafety({ args: base.slice(1).concat(args), env: { ...runtimeEnv, DPF_ALLOW_ROOT_COMPOSE_UP: '0', DPF_ALLOW_DESTRUCTIVE_COMPOSE: '0' } });
    if (!safety.ok) throw new Error('preview_compose_intent_refused');
    const result = await runner.run([...base, ...args], options);
    if (protectedBefore && JSON.stringify(await protectedSnapshot()) !== JSON.stringify(protectedBefore)) throw new Error('preview_protected_service_changed');
    return result;
  };
  const ownedIds = new Set();
  let runtimeMayHaveWriters = false;
  const initName = `dpf-preview-init-${randomBytes(12).toString('hex')}`;
  let finish;
  const wait = new Promise(resolveWait => { finish = resolveWait; });
  const stopOwned = createRetryableRelease(async () => {
    await stopDeclarationWriters({ runner, declarationPath: declaration.path, leaseId, projectName: state.composeProjectName || 'dpf', initName });
  });
  const stopped = new AbortController();
  const terminate = () => { stopped.abort(); return terminateOwnedPreview({ runner, stopOwned, finish }); };
  const mcpUrl = env.DPF_MCP_URL || 'http://127.0.0.1:3000/api/mcp/v1';
  const call = (tool, args) => callPreviewMcp(tool, args, { mcpUrl, bearerToken: resolveMcpCredential({ mcpUrl, env }).bearer });

  try {
    await assertPreviewDeclarationFile(declaration);
    await writeFile(overridePath, serializePreviewOverride(identity), { mode: 0o600, flag: 'wx' });
    assertToolReadiness(await call('load_tools', { names: REQUIRED_PREVIEW_DELIVERY_TOOLS }));
    const leases = await call('list_nonprod_environment_leases', {});
    const admitted = leases.data?.leases?.find(lease => lease.leaseId === leaseId);
    if (!admitted || admitted.status !== 'active' || admitted.ownerSessionId !== ownerSessionId
        || admitted.branchName !== branch
        || !(Date.parse(admitted.expiresAt) > Date.now())
        || admitted.url !== 'http://localhost:3001' || !admitted.purpose?.includes(`(${sha})`)) throw new Error('preview_admission_binding_mismatch');
    if (env.DPF_DEV_PORTAL_S5_REHEARSAL === "1" && admitted.environmentKey !== "active-candidate") {
      throw new Error("preview_attestation_lease_lane_unverified");
    }
    if (fixturePreflight && (Date.parse(fixturePreflight.expiresAt) > Date.parse(admitted.expiresAt)
        || !(Date.parse(fixturePreflight.expiresAt) > Date.now()))) throw new Error('preview_fixture_lease_expiry_mismatch');
    await assertAdmittedWorktreePath(admitted.worktreePath, worktree);
    cleanupState.binding = admitted;
    const config = JSON.parse(await compose(['config', '--format', 'json']));
    assertPreviewConfig(config, identity);
    protectedBefore = await protectedSnapshot();
    if (!protectedBefore.some(service => service.service === 'postgres' && service.running)) throw new Error('preview_source_database_not_running');
    // Never build a hand-made runtime. Missing canonical dev images are a prerequisite failure.
    for (const service of ['dev-postgres', 'dev-init', 'dev-portal']) {
      const image = config.services[service].image || `${state.composeProjectName || 'dpf'}-${service}`;
      await runner.run(['image', 'inspect', image]);
    }
    const inspect = async () => {
      await assertPreviewDeclarationFile(declaration);
      const id = await compose(['ps', '-q', 'dev-portal']);
      if (!id || /\s/.test(id)) throw new Error('preview_container_missing');
      ownedIds.add(id);
      await inspectPreviewBinding({ runner, id, identity });
      await verifySource();
    };
    const signal = () => void terminate().catch(error => { console.error(error.message); process.exitCode = 1; });
    process.on('SIGINT', signal); process.on('SIGTERM', signal);
    try {
      const expiresAt = env.DPF_DEV_PORTAL_LEASE_EXPIRES_AT;
      if (!expiresAt || !(Date.parse(expiresAt) > Date.now())) throw new Error('preview_admission_expired');
      cleanupState.supervised = true;
      const startup = { phase: 'prepare', phaseStartedAtMs: performance.now() };
      const budgetMs = previewStartupBudgetMs(env);
      const initCeilingMs = previewInitCeilingMs(env);
      const observedCloneProgress = createPreviewCloneProgress(() => probePreviewCloneProgress({ compose, runner,
        projectName: state.composeProjectName || 'dpf' }));
      const observeInit = async () => {
        const running = await runner.run(['inspect', '--format', '{{.State.Running}}', initName], { timeoutMs: 5000 });
        return running === 'true' ? true : running === 'false' ? false : null;
      };
      let readyForAttestation = false;
      const attestAfterRenewal = createPreviewDatabaseAttestationTrigger({
        enabled: env.DPF_DEV_PORTAL_S5_REHEARSAL === "1",
        submit: () => submitPreviewDatabaseObservation({ enabled: true, call,
          probe: () => probePreviewDatabase({ compose, runner,
            projectName: state.composeProjectName || 'dpf', lease: admitted, sourceSha: sha }),
        }).then(result => {
          const type = result?.success ? 'preview-database-attested'
            : result?.error === 'approval_required' ? 'preview-database-approval-pending' : 'preview-database-attestation-held';
          console.error(JSON.stringify({ type }));
        }).catch(() => console.error(JSON.stringify({ type: 'preview-database-attestation-held' }))),
      });
      const outcome = await supervisePreviewRun({
        binding: admitted, call,
        ttlMs: admittedLeaseTtlMs(expiresAt, 120000), expiresAt,
        run: () => runPreviewLifecycle({ compose, inspect, verifySource, stopOwned, signal: stopped.signal,
          ready: async () => {
            const deadline = startup.startAt + PREVIEW_READY_BUDGET_MS;
            while (!stopped.signal.aborted) {
              const remaining = Math.ceil(deadline - performance.now());
              if (remaining <= 0) {
                console.error(JSON.stringify({ type: 'preview-startup-held', reason: 'preview_served_identity_unverified',
                  ...previewStartupTiming(startup, performance.now()) }));
                throw new Error('preview_served_identity_unverified');
              }
              let response;
              let body;
              try {
                response = await fetch('http://localhost:3001/api/health', { signal: AbortSignal.any([
                  stopped.signal, AbortSignal.timeout(Math.min(5000, remaining)),
                ]) });
                body = response.ok ? await response.json() : null;
              } catch {}
              if (stopped.signal.aborted) return false;
              if (await verifyPreviewHealth({ body, sha, leaseId, inspect, deadline, signal: stopped.signal }) && !stopped.signal.aborted) {
                readyForAttestation = true;
                console.log(`Contributor preview bound to ${branch} @ ${sha}; initialization complete.`);
                return true;
              }
              try { await pause(Math.min(1000, Math.max(0, deadline - performance.now())), undefined, { signal: stopped.signal }); }
              catch (error) { if (!stopped.signal.aborted) throw error; }
            }
            return false;
          },
          wait: () => wait, active: { initName },
          onInitEvent: event => {
            const now = performance.now();
            if (event.state === 'started' || event.state === 'passed') startup.lastInitProgressAtMs = now;
            if (event.step === 'sanitize' && event.state === 'started') startup.sanitizeAt = now;
            if (event.step === 'sanitize' && event.state !== 'started') startup.sanitizeFinishedAt = now;
            if (event.step === 'sanitize' && event.state === 'passed') startup.initCompletedAtMs = now;
            console.error(JSON.stringify({ type: 'preview-init-step', observedAt: new Date().toISOString(), ...event }));
          },
          onPhase: phase => {
            // Native admission, exact configuration and image checks precede
            // this point. A failed prerequisite grants no container authority.
            const now = performance.now();
            if (phase === 'init') { runtimeMayHaveWriters = true; startup.initAt = now; }
            if (phase === 'launch') startup.launchAt = now;
            if (phase === 'start') startup.startAt = now;
            Object.assign(startup, { phase, phaseStartedAtMs: now });
          } }),
        renew: async () => {
          try { await assertPreviewDeclarationFile(declaration); await verifySource(); if (ownedIds.size) await inspect(); }
          catch (error) {
            // Lack of inspection is not evidence of drift. Do not renew without
            // proof; bounded uncertain retries retain only the last native TTL.
            if (isPreviewHostResourceError(error)) throw new Error('preview_host_resource_unavailable');
            if (error?.message === 'preview_process_unavailable') throw error;
            return { success: false, error: 'preview_binding_changed' };
          }
          const startupHold = await checkPreviewStartupRenewal({ startup, observeInit, observeCloneProgress: observedCloneProgress,
            budgetMs, initCeilingMs });
          if (startupHold) return startupHold;
          const hostPressure = await sampleLocalCiHostPressure({ rootPath: worktree, evidenceIsolationHealthy: true });
          if (stopped.signal.aborted) return;
          const ceilingHold = previewInitCeilingHold(startup, performance.now(), initCeilingMs);
          if (ceilingHold) return ceilingHold;
          const renewed = await call('renew_nonprod_environment_lease', { leaseId, ownerSessionId, ttlMinutes: 2, hostPressure });
          void attestAfterRenewal(readyForAttestation, renewed);
          return renewed;
        }, terminate,
        onEvent: event => {
          const summary = previewLeaseEventSummary(event, previewStartupTiming(startup, performance.now()));
          if (summary) console.error(JSON.stringify(summary));
        },
      });
      if (outcome.status !== 'completed') throw new Error(`preview_fenced:${outcome.reason}`);
      if (startup.phase !== 'serving') throw new Error('preview_startup_interrupted');
    } finally { process.off('SIGINT', signal); process.off('SIGTERM', signal); }
  } finally {
    try {
      await reclaimPreviewDeclaration({ declaration, runtimeMayHaveWriters, stopOwned });
    } finally { await rm(overridePath, { force: true }); }
  }
}

export function createPreviewDatabaseAttestationTrigger({ enabled, submit }) {
  let submitted = false;
  return async (ready, renewed) => {
    if (!enabled || !ready || submitted || renewed?.success !== true) return;
    submitted = true;
    return submit();
  };
}

const PREVIEW_CLONE_PROGRESS_SQL = `SELECT json_build_object(
  'epoch', json_build_array(pg_postmaster_start_time(), stats_reset),
  'inserted', tup_inserted::text)
  FROM pg_catalog.pg_stat_database WHERE datname = current_database()`;

/** Read only destination write counters, not data or initializer output. */
export async function probePreviewCloneProgress({ compose, runner, projectName }) {
  const candidate = (await compose(['ps', '-q', 'dev-postgres'], { timeoutMs: 5000 })).trim();
  const id = await verifiedDisposablePreviewDatabase({ runner, candidate, projectName });
  const stats = JSON.parse(await runner.run(['exec', id, 'psql', '-X', '-h', '/var/run/postgresql',
    '-U', 'dpf', '-d', 'dpf', '-Atqc', PREVIEW_CLONE_PROGRESS_SQL], { timeoutMs: 5000 }));
  if (!Array.isArray(stats?.epoch) || stats.epoch.length !== 2 || typeof stats.epoch[0] !== 'string'
      || (stats.epoch[1] != null && typeof stats.epoch[1] !== 'string')
      || typeof stats.inserted !== 'string' || !/^\d{1,20}$/.test(stats.inserted)) return null;
  return { epoch: JSON.stringify([id, ...stats.epoch]), inserted: BigInt(stats.inserted) };
}

async function verifiedDisposablePreviewDatabase({ runner, candidate, projectName }) {
  if (!/^[a-f0-9]{12,64}$/.test(candidate)) throw new Error('preview_database_container_unverified');
  const [c] = JSON.parse(await runner.run(['inspect', candidate], { timeoutMs: 5000 }));
  const labels = c?.Config?.Labels;
  const mounts = c?.Mounts?.filter(m => m.Type === 'volume' && m.Destination === '/var/lib/postgresql/data');
  if (!/^[a-f0-9]{64}$/.test(c?.Id ?? '') || !c.Id.startsWith(candidate) || !c.State?.Running
      || labels?.['com.docker.compose.service'] !== 'dev-postgres'
      || labels?.['com.docker.compose.project'] !== projectName
      || mounts?.length !== 1 || mounts[0].Name !== `${projectName}_dev_pgdata`) {
    throw new Error('preview_database_binding_unverified');
  }
  return c.Id;
}

export async function probePreviewDatabase({ compose, runner, projectName, lease, sourceSha }) {
  const candidate = (await compose(["ps", "-q", "dev-postgres"])).trim();
  const before = await verifiedDisposablePreviewDatabase({ runner, candidate, projectName });
  const database = JSON.parse(await runner.run(["exec", before, "psql", "-X", "-h", "/var/run/postgresql",
    "-U", "dpf", "-d", "dpf", "-Atqc", `SELECT pg_catalog.row_to_json(identity) FROM (${PREVIEW_DATABASE_IDENTITY_SQL}) AS identity`],
  { timeoutMs: 5000 }));
  const after = await verifiedDisposablePreviewDatabase({ runner, candidate, projectName });
  if (before !== after) throw new Error("preview_database_binding_changed");
  return { schemaVersion: 1, leaseId: lease.leaseId, runtimeId: previewLogicalRuntimeId(lease),
    sourceSha, containerId: before, volumeName: `${projectName}_dev_pgdata`, database };
}

export async function submitPreviewDatabaseObservation({ enabled, call, probe }) {
  if (!enabled) return;
  const { schemaVersion, leaseId, runtimeId, sourceSha, containerId, volumeName, database } = await probe();
  const { systemIdentifier, databaseOid, databaseName, postmasterStartEpoch } = database;
  return call("attest_preview_database", {
    previewDatabaseObservation: { schemaVersion, leaseId, runtimeId, sourceSha, containerId, volumeName,
      database: { systemIdentifier, databaseOid, databaseName, postmasterStartEpoch } },
  });
}

export function callPreviewMcp(tool, args, options) {
  // Renewal can succeed before the governed transport finishes responding.
  // Keep this request bounded inside the unchanged two-minute authority window;
  // the supervisor still terminates at its last acknowledged expiry.
  return mcpCall(tool, args, {
    ...options,
    ...(['renew_nonprod_environment_lease', 'attest_preview_database'].includes(tool) ? { timeoutMs: 30_000 } : {}),
  });
}

export async function main(env = process.env) {
  const cleanupState = { supervised: false };
  try { return await runAdmittedPreview(env, cleanupState); }
  finally {
    // No generic release of a process-bearing reservation. Missing admission
    // remains unknown, and neither readback nor natural expiry proves writer exit.
    if (!cleanupState.supervised && env.DPF_DEV_PORTAL_LEASE_ID && env.DPF_DEV_PORTAL_OWNER_SESSION_ID) {
      const mcpUrl = env.DPF_MCP_URL || 'http://127.0.0.1:3000/api/mcp/v1';
      const observation = await observePreviewReservation({
        binding: cleanupState.binding ?? { leaseId: env.DPF_DEV_PORTAL_LEASE_ID },
        call: (tool, args) => mcpCall(tool, args, { mcpUrl,
          bearerToken: resolveMcpCredential({ mcpUrl, env }).bearer }),
      });
      console.error(JSON.stringify(previewLeaseEventSummary({ type: 'reservation-observed', observation })));
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(sanitizeForLog(error?.message ?? error)); process.exitCode = 1; });
}
