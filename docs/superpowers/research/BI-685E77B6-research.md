# BI-685E77B6 research gate: sandbox egress deny-by-default (AC-2)

Author: research sub-agent (Claude Opus 5.5, Mac), for coordinator thread mcp:launch:4509c822…
Read 2026-12-02 (UTC 14:07–14:40). Read-only: `/Users/markbodman/dpf` with `GIT_NO_LAZY_FETCH=1`, no fetch.
Refs read: `origin/main` = `a8999cfa72f5`; `origin/feat/sandbox-containment-profile` = `d29353ea8f36` (merge base `3f7b744a2459`).
Item profile: feature. Epic EP-E8E8E6D1. Spec `docs/superpowers/specs/2026-10-21-agent-sandbox-containment-and-grader-integrity-design.md` (AC-2 at line 156).

## 1. Current state

### On the held branch (`origin/feat/sandbox-containment-profile`, local remote-tracking ref only, two commits, 2026-10-28)

- `3640d31de4e7` wires AC-1 (cap_drop ALL + six caps, no-new-privileges, `config/sandbox/seccomp.json`, read-only root, capped exec tmpfs). AC-2 is **staged, not wired**.
- `d29353ea8f36` moves provisioned engines to `/opt/dpf-engines/provisioned` so the read-only root does not break provisioning.
- AC-2 material already there:
  - `config/sandbox/egress-allowlist.txt:13–29` at `d29353ea8f36`: 12 anchored ERE host rules (registry.npmjs.org, github.com, codeload.github.com, objects.githubusercontent.com, binaries.prisma.sh, api.anthropic.com, api.openai.com, auth.openai.com, chatgpt.com, api.x.ai, host.docker.internal, model-runner.docker.internal).
  - `config/sandbox/tinyproxy.conf:3-15`: `FilterDefaultDeny Yes`, `FilterType ere`, `ConnectPort 443` and `80` only, `FilterURLs Off`.
  - `scripts/installer/sandbox-containment-contract.test.mjs:112-135`: pins the exact host list, anchoring, deny-default and the two CONNECT ports.
  - `config/sandbox/README.md:101–124`: 12 hand-run checks on a Docker `--internal` network with tinyproxy. The direct egress targets tested were unroutable. npm, HTTPS git, `pnpm add` and proxy-aware Node fetch worked. Unlisted destinations and CONNECT :8443 were refused. Compose peers were reachable by name and a socat relay served the preview. That run did not establish host isolation. The README's statement that internal networks cannot publish ports is an October observation to re-probe, not an engine rule. Unwired work at `README.md:115–124`: proxy and relay services, pinned images, registry entries, network membership and Grok/OpenCode client proxy checks.
- The branch is now **636 commits behind** `origin/main`. On 2026-11-11 (BI-709F018E body) it already conflicted in `Dockerfile`, `scripts/installer/install-release-assets.test.mjs` and `scripts/lib/ci-policy-guards.mjs`.

### On `origin/main` (`a8999cfa72f5`)

- **No containment profile is merged.** `git merge-base --is-ancestor 3640d31de4e7 origin/main` is false. `config/sandbox/` and the contract test are absent. The `sandbox` service (`docker-compose.yml:567–634`) has only `init`, `pids_limit: 4096`, `cpus: "4.0"`, the published port `127.0.0.1:3035:3000` (`:594`) and `host.docker.internal:host-gateway` (`:620`), on the default Compose network. Egress is unrestricted, as the spec states at `:120–123`.
- **A second creation path exists in source.** `buildSandboxCreateArgs` (`apps/web/lib/build/sandbox/sandbox.ts:64–94`) includes `--network` only when a network is supplied. `createSandboxNetwork` (`:652–656`) has no production caller at this ref. The live agent path uses `docker exec` in the Compose sandbox, defaulting to `dpf-sandbox-1` (`apps/web/lib/build/sandbox/agent-cli-runtime.ts`). `createSandbox` is disabled on DEV. Check for use on other supported installs before treating this as an AC-2 dependency.
- The trailer machinery exists. `scripts/lib/pr-trailer-contract.mjs:7-16` lists the canonical PR trailers, and `scripts/check-convergence-impact.mjs` runs a narrow surface registry and requires a trailer (`ci-policy-guards.mjs:1225-1227`). No egress-review trailer exists yet.

### Predecessor BI-709F018E (AC-1): **not done**

Status is open, held as a branch with no PR. Its body (updated 2026-11-11) lists what still blocks a PR: rebase and its conflicts; a full preflight on the rebased head; proof that `seccomp.json` reaches existing installs on both the fresh-install path and `request_self_upgrade`; and the feature plan gates (research, plan with coverage, plan review). An independent spec-approval receipt is also owed. The operator approved the design on 2026-11-03 (BI-ACF83A15).

### Gap between the staged AC-2 work and AC-2 as written

1. **No review trailer.** The contract test fails on any change to the allowlist, but the same commit can edit the expected list and pass. AC-2 says a widening must also carry a review trailer.
2. **The portal MCP endpoint is not scoped.** AC-2 names "the portal MCP endpoint". The staged design puts `portal` on the sandbox's internal network and lets the sandbox reach it directly through `NO_PROXY`, which exposes every portal port and path to the sandbox, not only MCP.
3. **A hostname rule does not establish port scope.** The staged filter matches the hostname. `ConnectPort` limits CONNECT, not necessarily plain HTTP. The 12 checks did not test plain HTTP to an allowlisted host on a different port. Slice 2 tests that case before selecting a proxy.
4. **Broad exfiltration paths.** `github.com`/`codeload`/`objects.githubusercontent.com` let an agent push to any repository or fetch any code. `chatgpt.com` is the whole site. Claude Code's sandbox documentation names "github.com" as an exfiltration path and warns about domain fronting. The spec's stage scoping addresses this: registries open during install, closed during verification (`spec:200-207`).
5. **Second creation path.** Its use outside DEV is unverified (see above).

## 2. Design exploration

| # | Implementation | Mechanism | Standard or convention it follows | Fit for DPF |
|---|---|---|---|---|
| A | **Anthropic Claude Code sandboxing / `@anthropic-ai/sandbox-runtime`** ([code.claude.com/docs/en/sandboxing](https://code.claude.com/docs/en/sandboxing), [github.com/anthropic-experimental/sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime), [anthropic.com/engineering/claude-code-sandboxing](https://anthropic.com/engineering/claude-code-sandboxing); read 2026-12-02) | The process runs with no direct route out. An HTTP proxy and a SOCKS5 proxy outside the sandbox check each hostname against allow and deny lists, which start empty. TLS is not terminated. Domain fronting and broad domains such as github.com are documented as exfiltration risks. An entry with no port allows every port on that host. | Deny-by-default with allow-by-exception (NIST SP 800-53 SC-7(5)). Proxy-mediated egress. | Same shape as the staged design: a hostname proxy outside the boundary, with no direct route. Uses OS primitives (bubblewrap, seatbelt) instead of a Docker network, which does not suit a compose service that already has a container boundary. |
| B | **OpenAI Codex Cloud (Legacy)** ([internet access](https://learn.chatgpt.com/docs/cloud/internet-access)) | The legacy page describes internet off by default during the agent phase with setup still networked. Its preset names are None, Common dependencies and All, with a custom domain allowlist option. An optional HTTP-method restriction allows only GET, HEAD and OPTIONS. | Phase-scoped deny-by-default. | Supports the spec's stage scoping (install phase open, agent phase narrow). Method restriction would require TLS inspection on HTTPS. |
| C | **GitHub Copilot agent firewall** ([GitHub firewall docs](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-the-firewall)) | A recommended allowlist plus a custom one. “Bash only” describes the legacy page. Current cloud-sandbox docs also cover built-in Playwright MCP and its browser, but not other MCP servers directly or configured setup processes. | A vendor-maintained recommended list plus a reviewed custom list. | Supports a checked-in, reviewed list. DPF should enforce at the network layer for the whole workload, including `docker exec` sessions. |
| D | **Docker internal bridge + CONNECT proxy (tinyproxy / Squid)** ([Docker gateway modes](https://docs.docker.com/engine/network/port-publishing/#gateway-modes), [Squid SslPeekAndSplice](https://wiki.squid-cache.org/Features/SslPeekAndSplice)) | `internal: true` alone leaves a bridge address that can expose host services. Set both bridge gateway modes to `isolated` so Docker does not assign that address. The dual-homed proxy is the intended path for allowed external traffic. Squid can match host and port and check SNI without decrypting traffic. | Network segmentation and one external egress control point (NIST SP 800-190 §3.4.2 and §4.4.2, citations checked in independent review, and NIST SP 800-53 SC-7(5)). | The branch's 12 checks support prototyping. They do not prove the isolated bridge on either Docker Desktop host. Prove it before design freeze. |
| (ref) | StepSecurity harden-runner `egress-policy: block` ([github.com/step-security/harden-runner](https://github.com/step-security/harden-runner); read 2026-12-02) | A domain allowlist for CI runners. The README documents only audit mode, and block mode for self-hosted runners is Enterprise-only. | | Rejected as a dependency because it is GitHub-runner specific. It confirms the audit-then-block rollout pattern. |

### What DPF adopts

- **D as the boundary.** Put `sandbox` on an `internal: true` bridge with `com.docker.network.bridge.gateway_mode_ipv4=isolated` and `com.docker.network.bridge.gateway_mode_ipv6=isolated`. Use a dual-homed CONNECT proxy for allowed external traffic. Keep `cap_drop: [ALL]` in the workload. Treat host isolation as unproven until the slice 2 probe passes on Docker Desktop for Mac and Windows.
- **Deny-by-default, hostname allowlist, no TLS interception** (as in A). The proxy never holds a CA, so agent provider credentials are never decrypted by DPF infrastructure.
- **Host and port, not just host** (a lesson from A's documented caveat). Each rule names host:port. For `host.docker.internal` and the model runner, allow only the required port or remove the entry in favour of a Compose peer.
- **A reviewed list plus a review trailer** (C's model, DPF-enforced). The contract test pins the list. A new `Egress-Allowlist-Review:` trailer in `scripts/lib/pr-trailer-contract.mjs` is required by a narrow gate patterned on `check-convergence-impact.mjs` whenever `config/sandbox/egress-allowlist.txt`, the proxy configuration or the sandbox network block changes. The trailer names an independent review receipt, so an edit to the list and the test in the same commit no longer passes alone.
- **Portal reachable only at MCP.** The sandbox never joins the portal's default network. It reaches the portal MCP endpoint through the proxy, under a path-scoped rule for plain HTTP, or through a one-port relay to `portal:3000/api/mcp`. `sandbox-postgres` alone joins the internal network.
- **Stage scoping later (B).** Install-phase registries stay open and the verification phase is narrower. It is a follow-on slice, not part of the first wiring.

### What DPF rejects

- **iptables/ipset in the container** (the Claude Code devcontainer `init-firewall.sh` pattern). It needs `NET_ADMIN`/`NET_RAW` in the workload, which undoes AC-1's cap_drop. Domain-to-IP sets are also brittle behind CDNs.
- **eBPF / Cilium FQDN policy and Kata/Firecracker** for now. Docker Desktop on Mac and Windows cannot run them (spec `:200-204`). AC-9 (BI-88E85F49) measures the options later.
- **TLS-intercepting proxy** (Squid bump, method filtering on HTTPS). It needs a CA trusted inside the sandbox and decrypts provider credentials. HTTP-method restriction (B) is therefore rejected for HTTPS.
- **A per-tool allowlist** (the limited coverage described in row C). DPF enforces at the network layer for every process in the container.
- **A new service registry or policy store.** Use the existing compose files, the service-classification and resource-budget registries, and the PR-trailer contract.

## 3. Slice sequence to AC-2

Each slice is about an hour, in its own lane, with a failing test first.

0. **Prerequisite (BI-709F018E, separate item).** Rebase AC-1 onto main and land it. AC-2 slices 2–4 depend on it because the compose `sandbox` block and the contract test file come from it. Slice 1 does not.
1. **Slice 1, first (about 1 h): pin the egress policy and the review trailer, with no runtime change.**
   - Files: `config/sandbox/egress-allowlist.txt`, cherry-picked from the branch and narrowed to host:port. `scripts/lib/pr-trailer-contract.mjs`, adding `egressAllowlistReview: "Egress-Allowlist-Review"`. New `scripts/check-egress-allowlist-review.mjs` and `.test.mjs`, patterned on `check-convergence-impact.mjs` and reusing its git and changed-file helpers rather than writing a new parser. One guard line in `scripts/lib/ci-policy-guards.mjs`.
   - Acceptance test (`node --test scripts/check-egress-allowlist-review.test.mjs`): a fixture diff that adds a host to the allowlist with no trailer fails. The same diff with `Egress-Allowlist-Review: <receipt-id>` passes. A diff that removes a host passes with no trailer, since narrowing needs no review. A diff that touches nothing in `config/sandbox/` is not applicable. Anchoring and port-scope assertions on the list.
   - Why first: it adds the allowlist review rule without waiting for the rebase. This is a process latch, not network enforcement. Later slices land under the gate.
2. **Slice 2: egress proxy service and internal network (compose), plus a runtime proof.**
   - Files: `docker-compose.yml` (`sandbox-egress` service on a digest-pinned image; `sandbox-internal` with `internal: true` and both bridge gateway modes set to `isolated`; `sandbox` and `sandbox-postgres` on it; `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY=sandbox-postgres`/`NODE_USE_ENV_PROXY=1` on `sandbox`). Ship the proxy configuration like `seccomp.json`, add the service classification and resource budget entries, and extend the contract test to the network block.
   - **Select the proxy here, not in slice 1.** Send plain HTTP through each candidate to an allowlisted fixture host on a non-80 port. A host rule that does not allow that port must deny it. Explicitly allowing the exact host:port must permit it as a positive control. If tinyproxy cannot express both cases, use Squid if it passes them. Do not pin tinyproxy 1.11.3 as safe. [Issue #602](https://github.com/tinyproxy/tinyproxy/issues/602) tracks a chunked-transfer integer overflow that can cause denial of service. The fix is on `master` only, and [upstream](https://github.com/tinyproxy/tinyproxy/releases) has no 1.11.4 tag as of December 2.
   - **Before design freeze, probe Docker Desktop for Mac and Windows.** With all proxy settings unset in a disposable sandbox, probe `host.docker.internal`, `gateway.docker.internal`, the workload bridge gateway and one controlled host outside the allowlist. None may be directly reachable. Record Docker Desktop and Engine versions, results for each enabled IP family, and whether the isolated bridge has no gateway address to probe. Use known reachable fixtures where applicable so a closed service is not mistaken for isolation.
   - **Check DNS separately.** Test whether [Docker's embedded resolver at `127.0.0.11`](https://docs.docker.com/engine/network/#dns-services) forwards a controlled external lookup from the isolated sandbox. Record any forwarding as residual egress. Failed HTTP probes do not prove DNS containment.
   - **Acceptance.** The contract test and direct probes pass. With the proxy configured, allowed host:port pairs work and unlisted hosts, unlisted ports and suffix lookalikes are refused. Claude, Codex, Grok and OpenCode CLIs pass the version and proxy-routed auth checks on DEV, closing README `:123–124`.
3. **Slice 3: preview relay and the portal MCP path.**
   - Files: `docker-compose.yml` (a `sandbox-preview-relay` socat service on the default network and `sandbox-internal`, publishing `127.0.0.1:3035` → `sandbox:3000`, plus pool slots `3037`/`3038`), `resolve-sandbox-url.ts` if the preview host changes, and the portal MCP route rule.
   - Acceptance: an existing preview UX test (`run_ux_test` on the sandbox URL) passes. The sandbox reaches `portal` only at the MCP path, and other portal paths and ports are refused.
   - Re-probe direct loopback port publishing with the isolated bridge on Docker Desktop for Mac and Windows, and compare it with the relay before deciding whether to land the slices together. The October README does not settle that decision. Bundling remains an option if it preserves previews during rollout.
4. **Slice 4: retire or contain after a usage check.** Trace actual dispatch on supported installs for `sandbox.ts:64–94` and `local-docker-provider.ts`. If there is no live consumer, retire the unused path. If an install uses it, bind it to the same isolated network and proxy policy and require source and runtime proof for that path before claiming coverage there.
5. **Slice 5 (follow-on, not AC-2 blocking): stage-scoped allowlists** (install open, verify narrow) and blocked-egress telemetry. Every 403 is logged as an observation, which addresses the missing-observability gap reported for Codex.

## 4. When AC-2 counts as enforced

**AC-2 is enforced only after slices 2 and 3 land, the Mac and Windows Docker Desktop host-isolation finding is closed, and the installed result passes the egress, DNS, preview and portal MCP probes on Windows DEV .214.** Record the running revision and probe results there. A pinned list or a merged change not running on .214 does not prove enforcement.

## Recommendation

Start with the review trailer and pinned list while AC-1 (BI-709F018E) is rebased. Keep enforcement at the network layer with the isolated bridge and CONNECT proxy. Enforce host:port rules and expose only the portal MCP path. Complete the cross-platform pre-freeze probes and verify the installed slices on Windows DEV .214 before calling AC-2 enforced. No TLS interception, in-container firewall or new policy store.

## Open questions for the design or plan step (not blocking research)

- Is `local-docker-provider` (`docker create`) a live dispatch path on any install? This decides slice 4's position.
- Which model-runner and host ports do OpenCode and LLM_BASE_URL actually use? This decides the exact `host.docker.internal`/`model-runner.docker.internal` entries.
- Does Codex with a ChatGPT sign-in need all of `chatgpt.com` or only `chatgpt.com:443` (the backend API)? Without TLS inspection the path cannot be narrowed, so this stays a reviewed residual risk.
