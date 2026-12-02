import { readFileSync } from "node:fs";
import { isEntryModule } from "./lib/entry-module.mjs";
import { sanitizeForLog } from "./lib/safe-log.mjs";

function safeDiagnostic(value, token, limit) {
  if (typeof value !== "string") return "";
  const redacted = value.replaceAll(token, "[REDACTED]")
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9+/_=.-]+/gi, "[REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, "[REDACTED]")
    .replace(/\b(?:authorization|cookie|set-cookie|token|access_token|password|secret)["']?\s*[:=]\s*["']?[^\s"',;]+/gi, "[REDACTED]");
  return sanitizeForLog(redacted).slice(0, limit);
}

const rateLimitMessage = /\brate limit (?:already )?(?:exceeded|reached)\b|\bexceeded (?:a |the |your )?(?:secondary |primary |API )?rate limit\b/i;

async function githubReadDiagnostic(response, token) {
  const details = [];
  let rateLimited = false;
  for (const name of ["x-github-request-id", "x-ratelimit-remaining", "x-ratelimit-reset", "retry-after"]) {
    try {
      const value = safeDiagnostic(response.headers?.get(name), token, 120);
      if (value) details.push(`${name}=${value}`);
    } catch { /* Optional diagnostics never replace the original refusal. */ }
  }
  let reader, timer;
  try {
    reader = response.body?.getReader();
    if (reader) {
      const capture = async () => {
        const decoder = new TextDecoder();
        let text = "", bytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) return text + decoder.decode();
          bytes += value.byteLength;
          if (bytes > 8192) return "";
          text += decoder.decode(value, { stream: true });
        }
      };
      const text = await Promise.race([capture(), new Promise(resolve => { timer = setTimeout(() => resolve(""), 1000); })]);
      const rawMessage = JSON.parse(text)?.message;
      rateLimited = typeof rawMessage === "string" && rateLimitMessage.test(rawMessage);
      const message = safeDiagnostic(rawMessage, token, 500);
      if (message) details.unshift(`message=${message}`);
    }
  } catch { /* Missing, malformed, oversized or unreadable body: keep status and safe headers. */ }
  finally {
    clearTimeout(timer);
    try { reader?.cancel().catch(() => {}); } catch { /* Cancellation cannot erase the refusal. */ }
  }
  return { diagnostic: details.length ? ` ${details.join("; ")}` : "", rateLimited };
}

export function reviewHeads(event, entries = []) {
  if (event.pull_request?.head?.sha) {
    if (!/^[a-f0-9]{40}$/.test(event.pull_request.head.sha)) throw new Error("PR source identity is malformed.");
    return [event.pull_request.head.sha];
  }
  const group = event.merge_group;
  const target = entries.find(entry => entry.headCommit?.oid === group?.head_sha);
  if (!group || !target) throw new Error("Current merge group is not present in the authoritative queue snapshot.");
  const heads = entries.filter(entry => entry.position <= target.position).map(entry => entry.pullRequest?.headRefOid);
  if (!heads.length || heads.some(sha => !/^[a-f0-9]{40}$/.test(sha ?? ""))) throw new Error("Merge queue source identity is incomplete.");
  return [...new Set(heads)];
}

/**
 * Is this gate configured well enough to reach a verdict at all?
 *
 * Without a trusted publisher there is nothing to compare a status against, so
 * the check cannot pass OR fail honestly — it can only refuse. Returning
 * `valid: false` for that made the gate red on 30 of the last 30 merged PRs
 * (measured 2026-09-09), every one of which merged anyway. A gate that is
 * always red teaches every reader that red means nothing, which is worse than
 * having no gate: it spends the signal that a real failure needs.
 *
 * "Cannot run" is a third state, and it is reported as such (BI-*): exit 2,
 * distinct from a verdict. Same shape as the room-addressing guard's refusal
 * in #5228.
 */
export function failureReadinessConfigured(publisher) {
  return typeof publisher === "string" && publisher.trim().length > 0;
}

export function validateFailureStatus(statuses, publisher, now = Date.now()) {
  if (!publisher) return { valid: false, unconfigured: true, reason: "Trusted status publisher is not configured." };
  const current = statuses.filter(status => status.context === "dpf/failure-readiness")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (!current) return { valid: false, reason: "Final-change failure readiness evidence is missing." };
  // A status row carrying NO creator is not evidence of the wrong publisher —
  // it is evidence read from the wrong endpoint. GitHub's COMBINED status
  // endpoint (`/commits/{sha}/status`) omits `creator` entirely; only the LIST
  // endpoint (`/commits/{sha}/statuses`) returns it. Reading the combined one
  // made `creator?.login` undefined for every row, so a genuine passing status
  // published by the platform was rejected as "not issued by the configured
  // publisher" — unpassable by construction, and indistinguishable from a real
  // impostor. Say which of the two it is (§4: report only the verdict you
  // reached).
  if (!current.creator || typeof current.creator.login !== "string") {
    return { valid: false, unidentified: true,
      reason: "Failure readiness evidence carries no publisher identity; use the creator-bearing per-commit status LIST endpoint (/statuses) or GraphQL StatusContext, not the combined /status endpoint." };
  }
  if (current.creator.login !== publisher) return { valid: false, reason: "Status was not issued by the configured platform publisher." };
  if (current.state !== "success") return { valid: false, reason: "Failure readiness has not passed; use internal review recovery." };
  const age = now - Date.parse(current.created_at);
  if (!Number.isFinite(age) || age < 0 || age > 60 * 60 * 1000) return { valid: false, reason: "Failure readiness status is stale; republish from current evidence." };
  return { valid: true };
}

class EvidenceUnavailable extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function transportUnavailable(reason) {
  return new EvidenceUnavailable("github-transport", `${reason}; no approval inferred.`);
}

async function githubEvidenceRequest(fetchImpl, token, path, body) {
  let response;
  try {
    response = await fetchImpl(`https://api.github.com/${path}`, { method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      signal: AbortSignal.timeout(6_000), ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch (error) {
    if (!(error instanceof TypeError) && !["AbortError", "TimeoutError"].includes(error?.name)) throw error;
    throw transportUnavailable("GitHub evidence request did not complete");
  }
  if (!response.ok) {
    const { diagnostic, rateLimited } = await githubReadDiagnostic(response, token);
    const message = `GitHub evidence read failed (${response.status}); no approval inferred.${diagnostic}`;
    // A zero remaining budget can accompany a permission denial. A 403 needs
    // GitHub's explicit rate-limit message, not quota headers alone.
    if (response.status === 429 || (response.status === 403 && rateLimited)) {
      throw new EvidenceUnavailable("github-rate-limit", message);
    }
    if (response.status === 408 || response.status >= 500) throw new EvidenceUnavailable("github-transport", message);
    throw new Error(message);
  }
  let value;
  try {
    value = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("GitHub evidence payload is not JSON.");
    if (!(error instanceof TypeError) && !["AbortError", "TimeoutError"].includes(error?.name)) throw error;
    throw transportUnavailable("GitHub evidence response did not complete");
  }
  if (body && value?.errors) {
    if (Array.isArray(value.errors) && value.errors.some(error => error?.type === "RATE_LIMITED"
      || (typeof error?.message === "string" && rateLimitMessage.test(error.message)))) {
      throw new EvidenceUnavailable("github-rate-limit", "GitHub GraphQL evidence was rate limited; no approval inferred.");
    }
    throw new Error("GitHub GraphQL evidence is unavailable.");
  }
  return value;
}

const statusBatchSize = 50;
const queuePageLimit = 10;

async function statusBatch(request, owner, name, heads) {
  const variables = { owner, name };
  const definitions = [], selections = [];
  for (const [i, sha] of heads.entries()) {
    variables[`oid${i}`] = sha;
    definitions.push(`$oid${i}:GitObjectID!`);
    selections.push(`commit${i}:object(oid:$oid${i}){... on Commit {oid status {context(name:"dpf/failure-readiness"){context creator{login} state createdAt}}}}`);
  }
  const value = await request("graphql", { variables, query:
    `query($owner:String!,$name:String!,${definitions.join(",")}){repository(owner:$owner,name:$name){${selections.join(" ")}}}` });
  return heads.map((sha, i) => {
    const commit = value?.data?.repository?.[`commit${i}`];
    if (commit?.oid !== sha || !Object.hasOwn(commit, "status")) throw new Error("Merge queue source status identity is incomplete.");
    const row = commit.status?.context;
    return row ? [{ context: row.context, creator: row.creator, state: row.state?.toLowerCase(), created_at: row.createdAt }] : [];
  });
}

function requirePassingEvidence(rows, publisher) {
  const verdict = validateFailureStatus(rows, publisher);
  if (!verdict.valid) throw new Error(verdict.reason);
}

async function verifyEvidence(event, owner, name, request, publisher) {
  const entries = [];
  if (event.merge_group) {
    let cursor = null;
    for (let page = 0; page < queuePageLimit; page++) {
      const result = await request("graphql", { query: `query($owner:String!,$name:String!,$branch:String!,$cursor:String){repository(owner:$owner,name:$name){mergeQueue(branch:$branch){entries(first:100,after:$cursor){nodes{position headCommit{oid} pullRequest{headRefOid}} pageInfo{hasNextPage endCursor}}}}}`,
        variables: { owner, name, branch: event.merge_group.base_ref.replace(/^refs\/heads\//, ""), cursor } });
      const connection = result.data?.repository?.mergeQueue?.entries;
      if (!connection) throw new Error("Merge queue evidence is missing.");
      entries.push(...connection.nodes);
      if (!connection.pageInfo.hasNextPage) break;
      if (!connection.pageInfo.endCursor || connection.pageInfo.endCursor === cursor || page === queuePageLimit - 1) throw new Error("Queue pagination did not complete.");
      cursor = connection.pageInfo.endCursor;
    }
  }
  const heads = reviewHeads(event, entries);
  if (event.merge_group) {
    for (let start = 0; start < heads.length; start += statusBatchSize) {
      const rows = await statusBatch(request, owner, name, heads.slice(start, start + statusBatchSize));
      for (const list of rows) requirePassingEvidence(list, publisher);
    }
  } else {
    // The REST LIST endpoint, unlike the combined endpoint, returns creator.
    const result = await request(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${heads[0]}/statuses?per_page=100`);
    requirePassingEvidence(Array.isArray(result) ? result : [], publisher);
  }
}

export async function checkFailureReadiness({ event, repository, token, publisher, fetchImpl = fetch }) {
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository ?? "") || !token) throw new Error("GitHub repository and read token are required.");
  const [owner, name] = repository.split("/");
  try {
    await verifyEvidence(event, owner, name, (path, body) => githubEvidenceRequest(fetchImpl, token, path, body), publisher);
    return { outcome: "pass" };
  } catch (error) {
    if (!(error instanceof EvidenceUnavailable)) throw error;
    return { outcome: "inconclusive", code: error.code, reason: error.message };
  }
}

if (isEntryModule(import.meta.url)) {
  const publisher = process.env.DPF_REVIEW_STATUS_PUBLISHER;
  if (!failureReadinessConfigured(publisher)) {
    console.error("[failure-readiness] CANNOT RUN - no trusted status publisher configured.");
    console.error("Set the repository variable DPF_REVIEW_STATUS_PUBLISHER to the login that");
    console.error("publishes the `dpf/failure-readiness` commit status. Until then this gate");
    console.error("has no evidence to check, so it reports that rather than failing every PR.");
    process.exitCode = 2;
  } else {
    try {
      const result = await checkFailureReadiness({ event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")),
        repository: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN, publisher });
      if (result.outcome === "inconclusive") {
        console.error(`[failure-readiness] INCONCLUSIVE (${result.code}) - ${result.reason}`);
        process.exitCode = 3;
      } else {
        console.log("Final-change failure analysis and recovery evidence verified.");
      }
    } catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
