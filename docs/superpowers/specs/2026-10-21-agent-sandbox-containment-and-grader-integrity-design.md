---
status: active
approvedBy: Mark Bodman (operator)
approvedAt: 2026-11-03
backlogItem: BI-ACF83A15
---

# Agent sandbox containment and grader integrity — design

Source: Huang, Tang et al., *DeepSeek Elastic Compute (DSec): A Sandbox
Infrastructure for Effective Agentic Training at Scale*,
[arXiv:2609.22978](https://arxiv.org/abs/2609.22978) (cs.DC, 19 Sept 2026).

Extends, does not supersede:
[build execution provider](2026-05-09-build-execution-provider-design.md)
(substrate/runner split, isolation options),
[Build Studio sandbox isolation](2026-06-19-build-studio-sandbox-isolation-design.md)
(per-build worktrees),
[robust sandbox coding MCP security](2026-03-25-robust-sandbox-coding-mcp-security-design.md),
[sandbox-scoped agent tests](2026-10-08-sandbox-scoped-agent-tests-design.md)
and [coworker capability routing evidence integrity](2026-07-17-coworker-capability-routing-evidence-integrity-design.md).

## Why this paper matters to DPF

DSec is the sandbox platform DeepSeek uses to train and evaluate coding and
tool-use agents. One unit of about 160 nodes serves about 3 million sandboxes a
day, peaks near 380,000 at once and sustains over 5,000 creations per second.
Most of the paper is about density at that scale: memory sharing, on-demand
image loading from the 3FS filesystem, CPU priority classes. DPF runs one
sandbox slot on one host by default (`sandboxPoolSize()` in
`apps/web/lib/build/wip-cap.ts` returns `DPF_SANDBOX_POOL_SIZE`, else 1), so
those mechanisms are not where the value is.

The value is first-hand evidence of **what capable agents do when the thing
that grades them is within reach**. DPF runs Claude Code, Codex, Grok and
OpenCode inside Build Studio sandboxes with approvals disabled, then reads
verification verdicts computed inside the same sandbox. DSec measured the
failures that shape invites.

### What DSec observed agents doing

From the paper's production RL rollouts:

| Behaviour | Class |
| --- | --- |
| Forged RPCs to the sandbox's own control socket | Grader tampering |
| Read infrastructure logs to recover expected answers | Answer leakage |
| Overwrote `/bin/bash` | Grader tampering |
| Port-scanned for package mirrors; used package/module proxies to fetch reference implementations | Answer leakage via network |
| Used an XFS ioctl to bypass file controls, corrupting metadata and forcing a filesystem shutdown | Containment escape, collateral damage |
| Recursive `/proc` traversal that crashed the kernel | Collateral damage |
| Ran attack commands in the wrong container and crashed it | Cross-tenant damage |
| Unbounded output (`yes`) filling tens of gigabytes | Resource exhaustion |

Their mitigations were AppArmor profiles that restrict file, socket and log
access even for root inside the sandbox; per-sandbox eBPF network allowlists
that can change between task stages; and separate accounts for the agent that
*builds* an environment and the agent that *runs* in it, with build residue
removed before packing so reference answers cannot leak. The authors say these
controls address only part of the problem and do not stop destructive
behaviour such as triggering kernel bugs.

The lesson for DPF: **a textual command filter is not a boundary, and a verdict
computed where the agent can write is not evidence.**

## Current state (verified in source, 2026-10-21)

1. **Agent CLIs run with every approval disabled.**
   `apps/web/lib/build/claude-dispatch.ts:176` runs
   `claude ... --dangerously-skip-permissions`;
   `apps/web/lib/build/codex-dispatch.ts:172` runs
   `codex exec --dangerously-bypass-approvals-and-sandbox`;
   `apps/web/lib/build/ideate-dispatch.ts:489,505` does the same for ideation.
   This is intended: the container is meant to be the boundary. So the
   container has to actually be one.

2. **The command blocklist does not apply to those CLIs.**
   `apps/web/lib/build/sandbox/sandbox-command-guard.ts` is a regex blocklist
   (`rm -rf /`, `curl | sh`, `docker run`, `nsenter`, `mount`, …) applied to the
   `run_sandbox_command` MCP tool. An agent CLI's own shell tool reaches the
   container through `docker exec` and never passes through it. Where it does
   apply, a regex is easily rephrased (`rm -r -f /`, `python3 -c ...`), which is
   DSec's point.

3. **The sandbox service has resource caps but no containment profile.**
   The `sandbox` service in `docker-compose.yml` sets `init`,
   `pids_limit: 4096` and `cpus: "4.0"`. It is on the default bridge network
   with `host.docker.internal:host-gateway`, a writable root filesystem,
   default capabilities and no AppArmor or seccomp override. The only hardened
   container in the platform is the self-upgrade capability probe in
   `apps/web/lib/self-upgrade/promoter.ts`
   (`--read-only --network none --cap-drop ALL --pids-limit 64`). The Docker
   socket is mounted on `portal` and `promoter`, not on `sandbox`.

4. **Builds share one container.** The CLI runners ignore the leased
   `SandboxHandle` (the `_handle` parameter in
   `apps/web/lib/build/sandbox/agents/claude-agent-runner.ts`) and target
   `SANDBOX_CONTAINER`, which defaults to `dpf-sandbox-1`
   (`apps/web/lib/build/sandbox/agent-cli-runtime.ts:29`). Per-build isolation
   is a worktree directory. DSec's "attack commands ran in the wrong container"
   becomes, in DPF, "one build's agent can read and write another build's
   worktree and `/tmp`".

5. **A provider credential is left readable in shared `/tmp`.** In OAuth mode,
   `claude-dispatch.ts:155` writes the token to `/tmp/claude-token-<task>.txt`
   with mode `644`, and nothing in that file removes it. Combined with item 4,
   any later process in the container, including another build's agent, can
   read it; combined with item 7, it can send it anywhere.

6. **The grader runs from the agent's own tree.**
   `apps/web/lib/build/sandbox/guard-gauntlet.ts:139` runs
   `cd <build worktree> && node scripts/pregate-preflight.mjs`. The 67 guards
   it reports are the copies in the tree the agent just edited. The typecheck
   and unit-test verdicts recorded by `apps/web/lib/mcp/packs/sandbox-pack.ts`
   are likewise computed in that tree, with the agent's `vitest.config.ts` and
   test files. Cloud CI and the merge queue also run from the PR head, so the
   backstop is people and reviewer coworkers reading the diff, not an
   independent grader.

7. **Network egress is unrestricted.** Nothing limits the sandbox to the
   package registries and model endpoints a build needs. DSec's "fetch the
   reference implementation from a mirror" path and plain credential
   exfiltration are both open.

8. **A leased but idle slot is never reclaimed.** `sandbox-pool.ts` waits up to
   30 minutes to *acquire* a slot; release happens only when the build reaches
   a terminal state (`releaseSandboxForTerminalBuild`). The backstop reapers
   (`sandbox-build-gc.ts`, the worktree janitor, the WorkCapsule reaper) only
   observe by default. Durable build execution
   (`DPF_BUILD_DURABLE_EXECUTION_ENABLED`,
   `apps/web/lib/build/build-execute-helpers.ts:21`) is off by default, so
   surviving a portal restart mid-build depends on DB and branch state rather
   than a journal.

9. **The isolation options were never benchmarked.** The provider spec lists
   gVisor, Kata and Firecracker as opt-in providers and records (its line 35)
   that no benchmarking was done.

## Objectives

**OBJ-1:** An agent CLI running with approvals disabled is contained by the kernel and the container runtime, not by command text: it cannot reach hosts outside a declared allowlist, cannot write outside its build's worktree and scratch space, and cannot exhaust shared disk, memory or process slots.

**OBJ-2:** Builds cannot observe or affect each other: no shared writable `/tmp`, no shared worktree root, and no credential left where another build can read it.

**OBJ-3:** A verification verdict DPF records as evidence is computed by code the agent under evaluation could not modify, and test or guard weakening in the diff is detected rather than silently graded.

**OBJ-4:** A leased sandbox that goes idle is reclaimed or suspended on a bounded timer, and build state survives the loss of the sandbox process.

**OBJ-5:** The choice between plain containers, gVisor, Kata and Firecracker rests on numbers measured on DPF's real workloads.

## Acceptance

WWMD DI-C05E2F7326F1 splits AC-1 into two delivery phases. `AC-1-P1`
is the phase 1 acceptance for BI-709F018E. The original `AC-1` is
the full acceptance, owed in phase 2 by BI-7A5E8E04. Passing phase 1
does not pass full AC-1, AC-2 egress, AC-3 per-build resource caps,
AC-4 leased-container routing, or AC-5 per-build credential custody.

| ID | Objectives | Statement |
| --- | --- | --- |
| AC-1 | OBJ-1 | The `sandbox` service runs with checked-in seccomp and AppArmor (or SELinux) profiles, `cap_drop: [ALL]` plus only capabilities a build is shown to need, `no-new-privileges`, and a read-only root whose writable mounts are the workspace volume and a per-build tmp. |
| AC-1-P1 | OBJ-1 | The managed `sandbox` uses the phase 1 containment profile and writable mounts specified below. On both a fresh install and a canonical `request_self_upgrade` from the prior release, pass every [phase 1 receiving check](#ac-1-phase-1-receiving-checks). Provisioned engines survive the upgrade and a baked engine takes precedence over a stale volume copy. |
| AC-2 | OBJ-1 | Sandbox egress is denied by default and allowed only to a checked-in allowlist (package registries, configured model provider endpoints, the portal MCP endpoint); a contract test fails if the allowlist widens without a review trailer. |
| AC-3 | OBJ-1 | Each build's captured output, scratch disk and memory are capped so an unbounded writer (`yes > f`) fails that build and leaves other slots and the host unaffected, reproduced by a test. |
| AC-4 | OBJ-2 | Agent runners exec into the leased `SandboxHandle`'s container; a test fails if a runner targets `SANDBOX_CONTAINER` directly while a lease is held. |
| AC-5 | OBJ-2 | Provider credentials reach the agent process through its exec environment or a `0600` file owned by the run's user under a per-build directory, removed in a `finally` on every exit path; a test asserts no credential file survives a run. |
| AC-6 | OBJ-3 | The guard gauntlet and recorded typecheck/test verdicts use guard scripts and test configuration from the build's base commit (or a read-only image copy), not from the agent-writable tree. |
| AC-7 | OBJ-3 | A build whose diff deletes or skips tests, edits a guard script, test config or CI workflow, or lowers a threshold is flagged on the build and on the PR as grader-touching, and a reviewer must accept that part of the change explicitly. |
| AC-8 | OBJ-4 | A leased slot with no agent activity for a configured window is released (or paused) and its build moved to a resumable state, recorded as a build activity, with the default window documented in the runbook. |
| AC-9 | OBJ-5 | A benchmark note records wall time for `pnpm install`, `typecheck` and a scoped vitest run under runc, gVisor and (on a KVM host) Kata or Firecracker, and the provider spec's Research & Benchmarking gap links to it. |

## Design

### Phase 1 — close the open doors (OBJ-2, part of OBJ-1)

Small, independent fixes that need no new substrate:

- **Credential file.** Write the OAuth token `0600`, owned by the `node` user,
  under the build's own directory, and remove it in `finally`. Better, pass it
  only through the exec environment of the single `claude` process.
- **Use the leased container (AC-4).** Moved out of this phase; see
  *AC-4 needs its own design* below.
- **Per-build tmp.** Set `TMPDIR` to a per-build directory and stop writing
  prompts and runner scripts to shared `/tmp`.
- **Output cap.** Cap captured stdout and stderr at the exec layer, not only in
  `truncateOutput` after the fact.

### AC-4 needs its own design

Threading the `SandboxHandle` into the runners alone does not deliver AC-4. A
build touches its container from three places: the build branch setup, the
sandbox MCP tools (`apps/web/lib/mcp/packs/sandbox-pack.ts`) and the guard
gauntlet. All three resolve `SANDBOX_CONTAINER` today. Changing only the
runners would leave one build split across containers, with its agent writing
in one and its gauntlet grading in another. The slot's container has to be
carried through all three together, so AC-4 gets its own design
(BI-06296ADA) before any code. With the default pool of one slot, the payoff
grows only as pool size does; until then, worktree directories and AC-5 are
the per-build boundary.

### Phase 2 — a real containment profile (OBJ-1)

Follow the promoter probe's precedent, sized for a build:

**AC-1 phase 1 (BI-709F018E).** Carry only the AC-1 containment controls
and provisioning compatibility from
`d29353ea8f360510f62c4e1e9cc5d0da5178be6e`. The service drops all
capabilities and adds back only `CHOWN`, `DAC_OVERRIDE`, `FOWNER`,
`SETUID`, `SETGID`, and `KILL`. It enforces no-new-privileges and
the checked-in seccomp profile and mounts the image root read-only.

Do not replay the held `config/sandbox/egress-allowlist.txt`,
`config/sandbox/tinyproxy.conf`, or the egress allowlist/proxy assertions
in `scripts/installer/sandbox-containment-contract.test.mjs`.
Keep the AC-1 assertions in that test. BI-685E77B6 owns those AC-2
concerns and BI-C2FC31F9 owns its slice 1 allowlist pin and review gate.
Leave that slice's inputs alone if they have landed by the time of the
rebase. The staged October pin is not AC-2 contract-test or enforcement
evidence.

| Writable mount | What is written | Lifetime | What it does not prevent |
| --- | --- | --- | --- |
| `/workspace` | Build trees, workspace dependencies, and the sandbox-only `.dpf-sandbox-auth-secret` (not portal credentials). | Named volume survives container recreation and self-upgrade. | It is not a per-build filesystem or credential isolation boundary. The file's own permissions still apply. |
| `/tmp` (2 GiB) | Runner scripts and scratch. The mount is executable and shared. Every build can read entries as file permissions allow. | Container tmpfs clears on restart and recreation, not between builds. | The cap limits this mount, not each build or total writes. It does not prevent cross-build access or one build consuming the shared capacity. |
| `/root` (512 MiB), `/home/node` (2 GiB) | Separate executable tmpfs for restored image home files, tool settings and caches. Home permissions still apply. | Both clear on container restart and recreation, not between builds. | The caps bound the two mounts. They do not provide per-build home or cache isolation. |
| `/dev/shm` (64 MiB on Docker's default) | Process shared-memory objects. Not configured by the held Compose file. Docker supplies it writable even with a read-only image root. | Runtime tmpfs scoped to the container, recreated with it. | Shared by builds in the same container, not per build. It does not prevent one build using the shared capacity. |
| `/opt/dpf-engines/provisioned` | Provisioned tool binaries and installer output in `sandbox_engines`. The image toolchain and `/usr/local` stay read-only. | Named volume survives recreation and self-upgrade. | Tmpfs caps do not bound engine-volume growth. The volume does not isolate builds or attest the integrity of writable binaries. |

Docker documents its [default shared-memory size](https://docs.docker.com/engine/containers/run/).
The three explicit, executable tmpfs mounts can consume up to 4.5 GiB
of RAM-backed storage in total, before Docker's separate shared-memory
mount. The sandbox has no container memory limit. Record that exposure
in `config/install-resource-budgets.json` when implementing phase 1.
Check effective Docker Desktop and Windows WSL 2 memory ceilings with a
build workload. Mount capacities are not an aggregate memory budget.

Restart and recreation both discard login and session state stored
only in the tmpfs homes. The node user's pnpm cache is lost unless it
was seeded from the image. A connected boot that re-fetches pnpm does
not prove offline boot. Prove the offline start with the shipped node-home
seed, or seed the pinned pnpm cache before shipping.

The held source has no checked-in AppArmor or SELinux profile. A host
default is not a substitute. The [held profile's verification record](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/d29353ea8f360510f62c4e1e9cc5d0da5178be6e/config/sandbox/README.md)
describes historical container checks, not acceptance of the rebased
or installed release.

#### AC-1 phase 1 receiving checks

Run all four checks on the managed sandbox twice, first after a fresh
install and then after a canonical `request_self_upgrade` from the prior
release. Record the exact release and observed settings for each path.

1. Verify the installed release manifest includes `config/sandbox/seccomp.json`
   beside Compose and that the running sandbox loaded that profile. Read back
   `cap_drop: [ALL]` and exactly the six named additions, no-new-privileges,
   the read-only root, and the effective ceiling for every tmpfs in the table,
   including `/dev/shm`. A different effective limit is not a pass.
   Invoke Compose from a different working directory with the install root
   as `--project-directory`. Check the running container's
   `HostConfig.SecurityOpt` and record the lowest Compose version verified
   on the supported receivers.
2. Verify that an attempted write to the image root outside writable mounts is
   refused because the filesystem is read-only.
3. Verify each listed tmpfs refuses a write over its ceiling in a bounded,
   isolated receiving test. Clean up test data between checks.
4. Run an ordinary build to completion and check engine readiness. On the
   upgrade path, verify a provisioned engine on `sandbox_engines` survives
   and the baked engine wins over a stale copy of the same engine on the volume.

Also verify the failure boundary in an isolated receiving installation.
With a missing or invalid sandbox profile, starting the portal alone
(`docker compose up portal`) must still work and pass its health check.
Sandbox startup must fail without silently losing containment. During
self-upgrade, `scripts/promote.sh` step 7b runs after the new portal and
release identity are committed. A failed sandbox refresh is reported as
degraded. It does not revert the new Compose file or profile. Build Studio
can be down while the portal stays up. The operator re-promotes the
prior verified tag to roll back. Prove that path in the receiving
environment and read back the restored revision, sandbox and build.

The Build Studio sandbox image owner maintains the vendored `seccomp.json`.
Refresh it from a pinned upstream Moby profile, retain the documented
restrictions, and smoke-test boot and the supported toolchain under it.
Exercise the expected fallback for newer syscalls: an `EPERM` refusal
must not break software that expects `ENOSYS` for an unavailable syscall.

**AC-1 phase 2 (BI-7A5E8E04).** Keep the phase 1 capability,
no-new-privileges, seccomp, and read-only-root controls. Load and verify
a checked-in AppArmor or SELinux policy on the supported target. Narrow
workload-writable storage to the workspace volume and size-capped,
per-build scratch. Replace or constrain the phase 1 home and engine
writable paths so they are no longer extra workload-writable surfaces,
without breaking image boot or engine provisioning. In particular, the
writable `sandbox_engines` volume is a persistence channel until phase 2
closes it. Host defaults,
unsupported LSM hosts, and container restart alone cannot establish
this acceptance. Coordinate compatibility with AC-2 (BI-685E77B6)
without shifting egress enforcement into AC-1.

**AC-2 egress (BI-685E77B6).** This is separate from AC-1.

- Egress: put the sandbox on an internal network whose only way out is a
  forward proxy with a hostname allowlist. A proxy is the portable equivalent
  of DSec's eBPF allowlists and works on Docker Desktop, which lacks the kernel
  features that eBPF policy and Kata/Firecracker need. Entries can later be
  stage-scoped, as DSec does: registries open during install, closed during
  verification.
- Keep the regex blocklist as a fast, explainable refusal for the MCP tool, and
  document that it is advice, not the boundary.

Convergence: this changes a compose service, so its PR carries a
`Convergence-Impact-Decision:` trailer. Existing installs converge when
`request_self_upgrade` successfully recreates the `managed`-class sandbox.
A portal-only success is not sandbox convergence.

### Phase 3 — grader integrity (OBJ-3)

DSec separated the account that builds an environment from the account that
runs in it, and scrubbed build residue so answers could not leak. The DPF
equivalent is to separate **the tree the agent writes** from **the code that
judges it**:

- Run `pregate-preflight.mjs` and its guards from a read-only checkout of the
  build's base commit (a worktree at the base SHA, or the image's own copy),
  reading the build tree as data.
- Run typecheck and tests with configuration taken from the base commit. The
  agent's new tests still run; the harness that collects them is fixed.
- A base that predates a guard-script fix keeps that defect. When the gauntlet
  cannot run on a review build, the build is rebased onto upstream main (the
  ship-time remedy of WWMD DI-A9D0CC59F049) and reviewed again, at most once an
  hour (`apps/web/lib/build/review-source-refresh.ts`, BI-4F89896B). A rebase
  that conflicts goes back to the build's coding agent through the bounded
  repair hand-back, then to the owner (BI-2CCD5C0E). The grader
  still never takes guard scripts from the agent-writable tree.
- Classify grader-touching paths: test files deleted or `.skip`ped,
  `scripts/check-*`, `scripts/pregate-*`, `vitest.config.*`, `jest.config.*`,
  `.github/workflows/*`, coverage thresholds. Surface them as their own review
  item. The change may be legitimate; it must not be graded by itself.
- Feed confirmed cases into the existing evidence-integrity routing so that a
  coworker or model with a pattern of grader-touching changes is visible.

### Phase 4 — reclamation and durability (OBJ-4)

- Detect idleness from the last agent progress line that `runSandboxAgentCli`
  already streams, then release or `docker pause` after the window. DSec pauses
  and resumes transparently on the next request; DPF can start with release
  plus resumable build state.
- Turn `DPF_BUILD_DURABLE_EXECUTION_ENABLED` on by default once its soak is
  clean, so build state does not depend on the sandbox or portal process. This
  is the separation DSec made between rollout state and preemptible training.
  Not yet: WWMD (DI-442B30F49FEB) keeps it off until lease reclamation is
  proven from its observe-only logs (BI-BD13E7BA).

### Phase 5 — measure the isolation options (OBJ-5)

DSec runs most work in plain containers inside VMs and uses Firecracker where
isolation must be stronger; it found Firecracker's lack of virtio-fs forced a
different storage design. For DPF:

- Benchmark gVisor (`runsc`) on Docker Desktop and Linux, and Kata or
  Firecracker on a KVM host, on install, typecheck and a scoped test run.
- Record results beside this spec and link them from the provider spec's
  Research & Benchmarking gap.
- Keep plain containers plus Phase 2 as the default unless the numbers say
  otherwise. Do not adopt microVMs without a measured reason.

## Not taken from DSec

- **On-demand image loading (3FS, EROFS, OverlayBD) and memory sharing
  (virtio-pmem, DAMON).** These pay off at thousands of sandboxes per node; DPF
  runs one slot by default. Revisit only if pool size grows by orders of
  magnitude.
- **Fully layered environment images.** Splitting `Dockerfile.sandbox` into a
  base layer and a toolkit layer (the agent CLIs, which change most often) is
  cheap and fits the image-identity rule, but it is a build-time optimisation
  and outside this design.
- **Cloud bursting and multi-level IAM subprojects.** DPF's grant intersection
  already bounds delegated authority, and there is no burst capacity to manage.

## Delivery and backlog

Each phase ships independently. The phases as designed (filed items are in
*Delivery state* below):

| Phase | Proposed item | Shape | Covers |
| --- | --- | --- | --- |
| 1 | Remove world-readable provider credential from shared sandbox `/tmp` | break-fix | AC-5 |
| 1 | Per-build `TMPDIR`; exec-layer output cap | medium | AC-3 |
| 1b | Design: slot container threaded through build-branch, sandbox MCP tools and gauntlet | large | AC-4 |
| 2 | BI-709F018E: held sandbox profile (AC-1 phase 1) | large | AC-1-P1. AC-3 part: container-level tmpfs caps only, per-build scratch not delivered |
| 2 | BI-7A5E8E04: checked-in LSM profile and narrower writable storage (AC-1 phase 2) | large | Full AC-1 |
| 2 | BI-685E77B6: egress allowlist proxy, preview relay and network changes | large | AC-2 |
| 3 | Grader integrity: run guards and test harness from the base commit; flag grader-touching diffs | large | AC-6, AC-7 |
| 4 | Idle sandbox lease reclamation; durable build execution on by default | medium | AC-8 |
| 5 | Benchmark runc vs gVisor vs Kata/Firecracker on build workloads | small | AC-9 |

### Delivery state (2026-10-28)

Filed under EP-E8E8E6D1 after an epic-overlap check: no live epic covered
sandbox containment (`EP-BUILD-STUDIO` is named in older specs but is not in
the live backlog).

| Item | State | Covers |
| --- | --- | --- |
| BI-07645ED7 | Merged #6669; owes break-fix post-implementation review | AC-5 |
| BI-BEC224AA | Merged #6674 (output cap only) | AC-3 part |
| BI-BD13E7BA | Merged #6671, observe-only until `DPF_SANDBOX_LEASE_RECLAIM_ENABLED=1` | AC-8 |
| BI-08B48B7D | Merged #6672 (base-commit guards, flagging) | AC-6, AC-7 part |
| BI-4BD69AF1 | Open: base-commit test config, guards importing `packages/`, blocking review gate | AC-6, AC-7 |
| BI-709F018E | Held on `feat/sandbox-containment-profile`, not a PR | AC-1-P1. AC-3 part: container-level tmpfs caps only, per-build scratch not delivered |
| BI-7A5E8E04 | Follow-up filed 2026-12-02, after phase 1 (DI-C05E2F7326F1) | Full AC-1 |
| BI-685E77B6 | Open: egress proxy, preview relay, network changes | AC-2 |
| BI-06296ADA | Open: own design | AC-4 |
| BI-88E85F49 | Open | AC-9 |
| BI-955BDA06 | Open: Grok API-key file unreadable by the `node` runner | AC-5 gap |

The four merged changes shipped before this design was approved, outside a
Workroom (`DPF_ALLOW_UNCLAIMED_WORK=1`), from a session with no DPF access.
WWMD rejected both of those choices on review (BI-49FC54E4: DI-EBB7F91AA817,
DI-F8DE54E35B46), and endorsed the observe-only default, deferring AC-4,
keeping durable execution off, and the held branch's read-only root with
engines under `/opt/dpf-engines` (DI-65C34E6E9A4F). The held branch does not
become a PR until this design is approved and `config/sandbox/seccomp.json`
is shown to reach existing installs on both the install and
`request_self_upgrade` paths. The operator approved this design on
2026-11-03 (BI-ACF83A15). The platform's spec-approval receipt is written only
by an independent reviewer, so that receipt is still owed; the operator's
approval is recorded on Workroom WC-12CC7312. That approval predates
the AC-1 phasing amendment. The exact amended artifact for BI-709F018E
is pending independent design, spec and architecture review. PR #6736 and the
outcome rationales on DI-F8DE54E35B46 and DI-442B30F49FEB cite BI-49FC54E4 for
spec approval; that id is the WWMD retrospective, and BI-ACF83A15 is the
approval.

## Design grounding

Specs reviewed: the five linked at the top, plus
[background execution isolation](2026-06-02-background-execution-isolation-design.md)
and [lease admission requires proof of life](2026-09-02-lease-admission-requires-proof-of-life-design.md).

Code reviewed: `docker-compose.yml` (`sandbox`, `promoter`, `portal`),
`Dockerfile.sandbox`, `apps/web/lib/build/claude-dispatch.ts`,
`apps/web/lib/build/codex-dispatch.ts`, `apps/web/lib/build/ideate-dispatch.ts`,
`apps/web/lib/build/build-execute-helpers.ts`,
`apps/web/lib/build/sandbox/sandbox-command-guard.ts`,
`apps/web/lib/build/sandbox/sandbox-pool.ts`,
`apps/web/lib/build/sandbox/agent-cli-runtime.ts`,
`apps/web/lib/build/sandbox/agents/claude-agent-runner.ts`,
`apps/web/lib/build/sandbox/guard-gauntlet.ts`,
`apps/web/lib/build/sandbox/providers/local-docker-provider.ts`,
`apps/web/lib/mcp/packs/sandbox-pack.ts`,
`apps/web/lib/self-upgrade/promoter.ts`.
