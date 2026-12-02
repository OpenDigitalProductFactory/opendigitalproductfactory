/** Served approval scenarios in the existing exact-tree GitHub UX runtime.
 * The normal budget sweep runs first. Fixtures never submit a server decision.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { isDeepStrictEqual } from "node:util";
import { SOURCE_CATALOG } from "@dpf/i18n";
import { RATCHET_AXES, verdictForRoute, type RouteMeasurement } from "../lib/ux-budget/ratchet";
import frozenBudget from "../lib/ux-budget/route-budget-baseline.json";
import { measureUxBudget } from "../lib/ux-budget/measure";
import { waitForRouteDomToSettle, BROWSER_EVALUATION_RUNTIME, uxSweepAxeOptions } from "./ux-route-sweep";

import { approvalFixtureScope, prepareApprovalFixtures, cleanupApprovalFixtures, createApprovalFixtureEnvelope } from "./approval-disclosure-fixtures";
export { APPROVAL_FIXTURE_WORKROOM_SOURCE } from "./approval-disclosure-fixtures";

/** The approval card's drawer label, read from the catalog the card renders so a copy change cannot strand this check. */
export const APPROVAL_DRAWER_LABEL = SOURCE_CATALOG.approvals.card.technicalEvidence;

const PRIMARY_COPY = SOURCE_CATALOG.approvals.card.primary;

/** Wording on a card that says a request's effect is not established (BI-5C5DF972). */
export function unestablishedEffectWording(view: { text: string; undoValue: string | null }): string[] {
  const found = [PRIMARY_COPY.effectUnknown, PRIMARY_COPY.effectNotEstablished, PRIMARY_COPY.posture.unverified]
    .filter((phrase) => view.text.includes(phrase));
  // The bare undo wording could appear in unrelated text, so it counts only as the undo row's value.
  if (view.undoValue === PRIMARY_COPY.undo.unverified) found.push(`${PRIMARY_COPY.undoLabel} ${PRIMARY_COPY.undo.unverified}`);
  return found;
}

/** The card's "Can it be undone" row and the other row labels a card can show beside it. */
export const UNDO_ROWS = {
  label: PRIMARY_COPY.undoLabel,
  otherLabels: [PRIMARY_COPY.whatLabel, PRIMARY_COPY.whyLabel, PRIMARY_COPY.impactLabel,
    PRIMARY_COPY.ifAuthorizeLabel, PRIMARY_COPY.ifDeclineLabel, PRIMARY_COPY.limitLabel],
};

/**
 * The value in the card's "Can it be undone" row outside Details: the first
 * <dd> after the matching <dt>, past an extra term but never past another row's
 * label, so it cannot borrow the next row's value. Self-contained, with no inner
 * functions: it also runs in the page.
 */
export function undoRowValue(root: Element, rows: { label: string; otherLabels: string[] }): string | null {
  for (const term of Array.from(root.querySelectorAll("dt"))) {
    if (term.closest("details") || term.textContent?.trim() !== rows.label) continue;
    let value = term.nextElementSibling;
    while (value && value.tagName === "DT" && !rows.otherLabels.includes(value.textContent?.trim() ?? "")) value = value.nextElementSibling;
    if (value && value.tagName === "DD") return value.textContent?.trim() ?? null;
  }
  return null;
}

const TRIAGE_EFFECT_FAILURE = "discovery-triage: ordinary internal tool shown with an unestablished effect";

/** The served discovery-triage acceptance: a known internal tool never reads as having an unestablished effect. */
export function assertDiscoveryTriageEffectEstablished(view: { text: string; undoValue: string | null }): void {
  const unestablished = unestablishedEffectWording(view);
  check(unestablished.length === 0, TRIAGE_EFFECT_FAILURE + ": " + unestablished.join(" | "));
}

export function assertApprovalScenarioBudget(measurement: RouteMeasurement, cardAxeViolations: number) {
  const baseline = frozenBudget.routes["/workspace/inbox"];
  check(frozenBudget.bootstrapped && baseline, "Inbox has no frozen scenario budget");
  for (const axis of RATCHET_AXES) {
    const value = axis === "axeViolations" ? measurement.axeViolations : measurement.metrics[axis];
    check(Number.isFinite(value) && value >= 0, "Unavailable scenario measurement: " + axis);
  }
  check(cardAxeViolations === 0, "Approval card has serious or critical accessibility violations");
  const verdict = verdictForRoute(measurement, baseline);
  // Scenario content deliberately changes the hierarchy. The preceding ordinary
  // route sweep enforces its frozen structure; scenarios enforce every numeric
  // ratchet through the same evaluator, without fabricating a matching snapshot.
  check(verdict.regressions.length === 0, "Approval scenario exceeds the frozen Inbox budget: " + verdict.regressions.join("; "));
  return verdict;
}

export function assertApprovalVerificationRuntime(env: Readonly<Record<string, string | undefined>>) {
  const sourceSha = env.GITHUB_SHA ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const attempt = env.GITHUB_RUN_ATTEMPT ?? "1";
  if (env.CI !== "true" || env.GITHUB_ACTIONS !== "true" || env.DPF_APPROVAL_SCENARIO_CI !== "1"
    || !/^\d+$/.test(runId) || !/^\d+$/.test(attempt) || !/^[a-f0-9]{40}$/.test(sourceSha)) {
    throw new Error("Approval fixtures require the explicitly opted-in GitHub UX runtime");
  }
  const db = new URL(env.DATABASE_URL ?? "");
  const target = new URL(env.UX_SWEEP_BASE_URL ?? "");
  if (db.protocol !== "postgresql:" || db.hostname !== "localhost" || db.port !== "5432"
    || db.pathname !== "/dpf" || db.username !== "dpf" || db.password !== "ci_test_password"
    || db.search || db.hash
    || target.origin !== "http://localhost:3000" || target.pathname !== "/" || target.search
    || target.hash || target.username || target.password) {
    throw new Error("Approval fixtures refuse any target outside the declared isolated CI services");
  }
  return { origin: target.origin, sourceSha, runKey: "ux-approval-" + runId + "-" + attempt };
}

type Case = { key: string; tool: string; args: Record<string, unknown>; expired?: boolean; primaryTitle?: string; primaryEffect?: string };
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT = resolve(ROOT, "apps/web/test-results/ux-route-sweep/approval-scenarios");
function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }

const DISCOVERY_TRIAGE_CASE: Case = { key: "discovery-triage", tool: "run_discovery_triage", args: { trigger: "cadence", includeDecisions: false },
  primaryTitle: "Run inventory discovery triage?", primaryEffect: "high-confidence catalog matches" };

/**
 * The served checks on what a card says before Details is opened, run for every
 * case, viewport and theme. It reads the card the way the owner sees it
 * (innerText), so text inside a closed Details never counts. Exported so the
 * fixture self-test runs this same code in the same browser.
 */
export async function checkInitialCard(page: Page, card: ReturnType<Page["locator"]>, value: Case, roomId: string): Promise<void> {
  const text = await card.innerText();
  if (value.primaryTitle) {
    check(await card.getByRole("heading", { name: value.primaryTitle, exact: true }).count() === 1,
      value.key + ": operation missing from the initial question");
    if (value.primaryEffect) {
      const requiresBacklogRefs = value.key === "merge-work" || value.key === "retire-duplicate";
      check(
        text.includes(value.primaryEffect)
        && (!requiresBacklogRefs || (text.includes("BI-FIXTURE-KEEP") && text.includes("BI-FIXTURE-DUP"))),
        value.key + ": requested effect or affected work missing from the initial card",
      );
      check(!text.includes("Keep this on hold until its effect is clear."), value.key + ": known effect shown as unresolved");
      if (value.key === "discovery-triage") {
        await page.evaluate(BROWSER_EVALUATION_RUNTIME);
        assertDiscoveryTriageEffectEstablished({ text, undoValue: await card.evaluate(undoRowValue, UNDO_ROWS) });
      }
    } else {
      check(text.includes("Keep this on hold until its effect is clear."), value.key + ": unresolved-effect recommendation lost");
      check(!text.includes("NPEL-FIXTURE"), value.key + ": technical identity leaked into the initial question");
    }
    if (value.key === "app-update") check(text.includes("This app") && text.includes("approval does not mean it is installed"),
      "Update request presented as installed");
  }
  if (value.key === "report") check(!text.includes("Internal verification detail.")
    && !text.includes(roomId) && !text.includes("fixture-internal-command"), "Internal evidence leaked into the default summary");
  if (value.key === "unknown") for (const fact of ["1250", "USD", "monthly", "supplier@example.test", "admin_write", "2026-11-01"]) {
    check(text.includes(fact), "Material fact hidden: " + fact);
  }
  if (value.key === "grant" || value.key === "revoke") check(text.includes("admin_write")
    && text.includes("Build Lead") && text.includes(value.key), "Permission scope or direction hidden");
  if (value.key === "missing") check(text.includes("Keep this on hold until its effect is clear."),
    "An empty request lost its unresolved-effect warning");
  if (value.key === "irreversible") check(text.includes("/reports/closing.csv") && text.includes("delete"), "Deletion target hidden");
  if (value.expired) check(await card.getByRole("button", { name: "Ask again", exact: true }).count() === 1
    && await card.getByRole("button", { name: "Authorize", exact: true }).count() === 0, "Expired request offers authorization");
}

const fixtureRow = (label: string, value: string) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;

/** A local discovery-triage card shaped like the served one: question, consequence rows, control, closed Details. */
function triageFixture(parts: { rows?: string; undo?: string; visible?: string; hidden?: string; before?: string }): string {
  const known = DISCOVERY_TRIAGE_CASE;
  return `<article id="fixture-card"><h3>${known.primaryTitle}</h3>${parts.before ?? ""}<dl>`
    + fixtureRow(PRIMARY_COPY.ifAuthorizeLabel, `Reviews unmatched inventory items and applies safe ${known.primaryEffect}.`)
    + (parts.rows ?? fixtureRow(PRIMARY_COPY.undoLabel, parts.undo ?? "Stays inside DPF. Any catalog match can be reassigned later."))
    + fixtureRow(PRIMARY_COPY.limitLabel, "Inventory catalog")
    + `</dl>${parts.visible ? `<p>${parts.visible}</p>` : ""}<button type="button">Authorize</button>`
    + `<details><summary>${APPROVAL_DRAWER_LABEL}</summary>${parts.hidden ?? ""}</details></article>`;
}

/**
 * Runs checkInitialCard on local discovery-triage cards in this browser: each
 * unestablished-effect wording on view must fail it, and the same wording only
 * inside a closed Details, or as another row's value, must not. No server, no
 * fixture records. Returns how many cards were checked.
 */
export async function verifyInitialCardChecks(page: Page): Promise<number> {
  const unverifiedRow = fixtureRow(PRIMARY_COPY.undoLabel, PRIMARY_COPY.undo.unverified);
  const everyWording = `<p>${PRIMARY_COPY.effectUnknown}</p><p>${PRIMARY_COPY.effectNotEstablished}</p>`
    + `<p>${PRIMARY_COPY.posture.unverified}</p><dl>${unverifiedRow}</dl>`;
  const fixtures: Array<{ name: string; html: string; fails: boolean }> = [
    { name: "known effect", html: triageFixture({}), fails: false },
    { name: "effectUnknown on view", html: triageFixture({ visible: PRIMARY_COPY.effectUnknown }), fails: true },
    { name: "effectNotEstablished on view", html: triageFixture({ visible: PRIMARY_COPY.effectNotEstablished }), fails: true },
    { name: "posture.unverified on view", html: triageFixture({ visible: PRIMARY_COPY.posture.unverified }), fails: true },
    { name: "undo row unverified", html: triageFixture({ undo: PRIMARY_COPY.undo.unverified }), fails: true },
    { name: "every wording only inside closed Details", html: triageFixture({ hidden: everyWording }), fails: false },
    { name: "closed-Details undo row before the real row", html: triageFixture({ before: `<details><dl>${unverifiedRow}</dl></details>` }), fails: false },
    { name: "bare undo wording outside the row", html: triageFixture({ visible: `Owner notes: ${PRIMARY_COPY.undo.unverified}` }), fails: false },
    { name: "next row's value is not borrowed",
      html: triageFixture({ rows: `<div><dt>${PRIMARY_COPY.undoLabel}</dt><dt>${PRIMARY_COPY.limitLabel}</dt><dd>${PRIMARY_COPY.undo.unverified}</dd></div>` }), fails: false },
    { name: "value after an extra term is read",
      html: triageFixture({ rows: `<div><dt>${PRIMARY_COPY.undoLabel}</dt><dt>Owner note</dt><dd>${PRIMARY_COPY.undo.unverified}</dd></div>` }), fails: true },
  ];
  for (const fixture of fixtures) {
    await page.setContent(fixture.html);
    let failure: string | null = null;
    try {
      await checkInitialCard(page, page.locator("#fixture-card"), DISCOVERY_TRIAGE_CASE, "fixture-room");
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    if (fixture.fails) {
      check(failure?.startsWith(TRIAGE_EFFECT_FAILURE), `Initial card self-test "${fixture.name}" must fail the discovery-triage check, got: ${failure ?? "pass"}`);
    } else {
      check(failure === null, `Initial card self-test "${fixture.name}" must pass, got: ${failure}`);
    }
  }
  return fixtures.length;
}

export async function verifyApprovalDisclosure() {
  const runtime = assertApprovalVerificationRuntime(process.env);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  check(git("rev-parse", "HEAD") === runtime.sourceSha, "CI source identity differs from its declared build");
  // No database import, browser launch or fixture access before the boundary above.
  const { prisma } = await import("@dpf/db");
  const browser = await chromium.launch({ headless: true });
  const contexts: Array<{ context: BrowserContext; page: Page; layout: "desktop" | "mobile"; theme: "light" | "dark" }> = [];
  let unexpectedDecisionPosts = 0;
  const roomId = "WC-" + runtime.runKey.toUpperCase();
  const threadId = runtime.runKey + "-presentation-only";
  const prefix = runtime.runKey + "-";
  let userId = "";
  let principalId = "";
  let fixturesOwned = false;
  const captures: unknown[] = [];
  let execution: Record<string, unknown> | undefined;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, "execution.json"), JSON.stringify({ status: "running", sourceSha: runtime.sourceSha, runKey: runtime.runKey }));

  async function removeEnvelopes() {
    if (fixturesOwned) await prisma.coworkerActionEnvelope.deleteMany({
      where: { id: { startsWith: prefix }, threadId, delegatingUserId: userId },
    });
  }

  try {
    for (const layout of ["desktop", "mobile"] as const) for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext({
        storageState: resolve(ROOT, "e2e/.auth/state.json"),
        viewport: layout === "mobile" ? { width: 320, height: 900 } : { width: 1440, height: 1000 },
        colorScheme: theme,
      });
      const page = await context.newPage();
      await context.route(runtime.origin + "/api/agent/envelope/**", route => {
        if (route.request().method() === "POST") { unexpectedDecisionPosts++; return route.abort("failed"); }
        return route.continue();
      });
      contexts.push({ context, page, layout, theme });
    }
    const response = await contexts[0]!.context.request.get(runtime.origin + "/api/auth/session");
    const session = await response.json();
    check(response.ok() && typeof session?.user?.id === "string", "Existing authenticated CI session is unavailable");
    userId = session.user.id;
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    check(user.email === session.user.email, "Authenticated CI user does not match fixture ownership");
    const alias = await prisma.principalAlias.findFirstOrThrow({
      where: { aliasType: "user", aliasValue: userId, issuer: "" }, select: { principalId: true },
    });
    principalId = alias.principalId;
    const scope = approvalFixtureScope(runtime.runKey, userId, principalId);
    await prepareApprovalFixtures(prisma, scope);
    fixturesOwned = true;
    const long = "The release candidate was not supplied. " + "Internal verification detail. ".repeat(40);
    const cases: Case[] = [
      DISCOVERY_TRIAGE_CASE,
      { key: "app-update", tool: "request_self_upgrade", args: { reason: "Ready release batch" },
        primaryTitle: "Request an update for this app?" },
      { key: "merge-work", tool: "merge_backlog_items", args: { canonicalItemId: "BI-FIXTURE-KEEP", duplicateItemId: "BI-FIXTURE-DUP" },
        primaryTitle: "Combine these duplicate work requests?", primaryEffect: "add its recorded demand" },
      { key: "retire-duplicate", tool: "retire_backlog_item", args: { itemId: "BI-FIXTURE-DUP", duplicateOfId: "BI-FIXTURE-KEEP",
        outcome: "duplicate", rationale: "Same work" },
        primaryTitle: "Retire this duplicate work request?", primaryEffect: "does not combine their recorded demand" },
      { key: "release-reservation", tool: "release_nonprod_environment_lease", args: { leaseId: "NPEL-FIXTURE" },
        primaryTitle: "Release this shared test reservation?" },
      { key: "report", tool: "record_workroom_evidence", args: { capsuleId: roomId, kind: "assurance-finding",
        outcome: "blocked", summary: long, stageKey: "report", commandId: "fixture-internal-command" } },
      { key: "handover", tool: "reassign_workroom_executor", args: { capsuleId: roomId,
        toExecutorKind: "codex-desktop", executorRef: "fixture-session",
        handoffManifest: { nextAction: "Review supplier commitments and report missing amounts." } } },
      { key: "grant", tool: "manage_coworker_tool_grant", args: { coworker: "Build Lead", grantKey: "admin_write", action: "grant" } },
      { key: "revoke", tool: "manage_coworker_tool_grant", args: { coworker: "Build Lead", grantKey: "admin_write", action: "revoke" } },
      { key: "unknown", tool: "unsupported_internal_operation", args: { routingId: "fixture-internal-routing",
        payment: { amount: 1250, currency: "USD", recurrence: "monthly", recipient: { email: "supplier@example.test" } },
        permission: { grant: "admin_write" }, deadline: "2026-11-01", emptyRecipients: [],
        body: "x".repeat(900) + "<script>unsafe()</script>" } },
      { key: "irreversible", tool: "apply_platform_update", args: { path: "/reports/closing.csv",
        action: "delete", routingId: "fixture-internal-routing" } },
      { key: "missing", tool: "record_workroom_evidence", args: {} },
      { key: "research", tool: "record_initiative_evidence",
        args: { itemId: "BI-038AA4BC", gate: "research", decision: "pass", findings: [] } },
      { key: "expired", tool: "record_workroom_evidence", expired: true,
        args: { capsuleId: roomId, kind: "assurance-finding", outcome: "blocked", summary: long, stageKey: "report" } },
    ];
    async function addEnvelope(value: Case, suffix = value.key) {
      return createApprovalFixtureEnvelope(prisma, scope, value, suffix);
    }

    // The initial-card checks must reject each wrong card before they are trusted on the served ones.
    const initialCardSelfTest = await verifyInitialCardChecks(contexts[0]!.page);
    for (const value of cases) {
      await removeEnvelopes();
      const id = await addEnvelope(value);
      for (const target of contexts) {
        const { page, layout, theme } = target;
        await page.bringToFront();
        await page.goto(runtime.origin + "/workspace/inbox?approval=" + encodeURIComponent(id),
          { waitUntil: "domcontentloaded", timeout: 60_000 });
        await waitForRouteDomToSettle(page);
        const card = page.locator('[id="owner-decision-coworker-envelope-' + id + '"]');
        await card.waitFor({ state: "visible" });
        check(await card.locator("details").evaluateAll(nodes => nodes.every(node => !(node as HTMLDetailsElement).open)),
          value.key + ": technical detail opened without a request");
        const complete = card.locator("pre");
        check(await complete.count() === 1 && isDeepStrictEqual(JSON.parse(await complete.textContent() ?? "null"), value.args),
          value.key + ": complete input differs from the original proposal");
        check(await card.locator("script").count() === 0, "Proposal content became executable markup");
        await checkInitialCard(page, card, value, roomId);
        await page.evaluate(BROWSER_EVALUATION_RUNTIME);
        const html = await page.evaluate(() => {
          const doc = document.cloneNode(true) as Document;
          const live = document.querySelectorAll("body *"), clone = doc.querySelectorAll("body *");
          const drop: Element[] = [];
          for (let i = 0; i < live.length; i++) {
            const style = getComputedStyle(live[i]);
            if ((style.display === "none" || style.visibility === "hidden") && clone[i]) drop.push(clone[i]);
          }
          for (const node of drop) node.remove();
          return doc.body.innerHTML;
        });
        const geometry = await page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth,
          dark: matchMedia("(prefers-color-scheme: dark)").matches, visibility: document.visibilityState }));
        check(geometry.documentWidth <= geometry.width && geometry.dark === (theme === "dark")
          && geometry.visibility === "visible", "Viewport, theme or visibility does not match the declared capture");
        const axe = await new AxeBuilder({ page }).options(uxSweepAxeOptions()).analyze();
        const cardAxe = await new AxeBuilder({ page }).include('[id="owner-decision-coworker-envelope-' + id + '"]')
          .options(uxSweepAxeOptions()).analyze();
        const cardAxeViolations = cardAxe.violations.filter(v => v.impact === "critical" || v.impact === "serious").length;
        const ariaSnapshot = await page.locator("body").ariaSnapshot();
        const slug = value.key + "-" + layout + "-" + theme;
        await card.screenshot({ path: resolve(OUT, slug + ".png") });
        const result = { case: value.key, layout, theme, sourceSha: runtime.sourceSha,
          metrics: { ...measureUxBudget(html), axeViolations: axe.violations.filter(v => v.impact === "critical" || v.impact === "serious").length },
          cardAxeViolations,
          cardAxeFindings: cardAxe.violations.map(finding => ({ id: finding.id, impact: finding.impact,
            description: finding.description, helpUrl: finding.helpUrl,
            nodes: finding.nodes.map(node => ({ target: node.target, html: node.html, failureSummary: node.failureSummary })) })),
          ariaSnapshot,
          geometry, checks: { completeOriginalInput: true, materialFactsVisible: true, technicalInitiallyClosed: true },
          domSha256: createHash("sha256").update(html).digest("hex") };
        writeFileSync(resolve(OUT, slug + ".json"), JSON.stringify({ ...result, status: "measured" }, null, 2));
        let verdict;
        try {
          verdict = assertApprovalScenarioBudget({ routePath: "/workspace/inbox", shell: "detail", audience: "worker",
            exemptChecks: ["next-action-marker", "lead-band"], metrics: result.metrics,
            axeViolations: result.metrics.axeViolations, ariaSnapshot }, cardAxeViolations);
        } catch (error) {
          throw new Error(`${slug}: ${error instanceof Error ? error.message : String(error)}`);
        }
        const accepted = { ...result, status: "passed", numericBudgetVerdict: verdict };
        captures.push(accepted);
        writeFileSync(resolve(OUT, slug + ".json"), JSON.stringify(accepted, null, 2));
        if (layout === "mobile" && theme === "dark" && ["report", "unknown"].includes(value.key)) {
          const summary = card.getByText(APPROVAL_DRAWER_LABEL, { exact: true });
          await summary.focus(); await page.keyboard.press("Enter");
          check(await summary.locator("..").evaluate(node => (node as HTMLDetailsElement).open), "Keyboard cannot open technical evidence");
          const full = complete.locator("..").locator(":scope > summary");
          await full.focus(); await page.keyboard.press("Enter");
          check(await complete.isVisible(), "Full input is not keyboard-readable");
          await card.screenshot({ path: resolve(OUT, slug + "-keyboard.png") });
        }
      }
    }

    // A real served fourth-card fault injection. No request reaches a server decision endpoint.
    await removeEnvelopes();
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push(await addEnvelope(cases[0]!, "retained-" + i));
    const page: Page = contexts[0]!.page;
    await page.bringToFront();
    await page.goto(runtime.origin + "/workspace/inbox", { waitUntil: "domcontentloaded" });
    await waitForRouteDomToSettle(page);
    let hiddenId: string | undefined;
    for (const id of ids) if (!await page.locator('[id="owner-decision-coworker-envelope-' + id + '"]').isVisible()) { hiddenId = id; break; }
    check(hiddenId, "Four pending cards did not provide a deferred decision");
    const card = page.locator('[id="owner-decision-coworker-envelope-' + hiddenId + '"]');
    check(await card.count() === 1, "Deferred stateful card was unmounted");
    const list = card.locator("xpath=ancestor::div[@data-dpf-disclosure-trigger][1]");
    const expand = () => list.getByRole("button", { name: /^Show \d+ more$/ }).click();
    const fold = () => list.getByRole("button", { name: "Show fewer", exact: true }).click();
    await expand();
    let release!: () => void;
    const held = new Promise<void>(resolveHeld => { release = resolveHeld; });
    let interceptedPosts = 0;
    await page.route(runtime.origin + "/api/agent/envelope/" + hiddenId + "/approve", async route => {
      interceptedPosts++; await held; await route.abort("failed").catch(() => {});
    });
    await page.route(runtime.origin + "/api/agent/envelope/" + hiddenId, route => route.abort("failed").catch(() => {}));
    try {
    await card.getByRole("button", { name: "Authorize", exact: true }).click();
    await card.getByRole("status").waitFor({ state: "visible" });
    await fold(); await expand();
    check((await card.getByRole("status").textContent())?.includes("Saving your decision")
      && !await card.getByRole("button", { name: "Authorize", exact: true }).isEnabled(), "Pending lock reset on collapse");
    release();
    await card.getByRole("alert").filter({ hasText: "Do not approve again" }).waitFor({ state: "visible" });
    await fold(); await expand();
    check(await card.getByRole("button", { name: "Authorize", exact: true }).count() === 0
      && (await card.innerText()).includes("Do not approve again") && interceptedPosts === 1, "Unknown result lock reset or resubmitted");
    await card.screenshot({ path: resolve(OUT, "retained-unknown-result.png") });
    } finally { release(); }
    check(unexpectedDecisionPosts === 0, "An unexpected server decision was attempted during presentation checks");
    check(git("rev-parse", "HEAD") === runtime.sourceSha, "CI source changed during scenarios");
    check(captures.length === cases.length * contexts.length, "Scenario captures do not cover every case, viewport and theme");
    execution = { status: "passed", sourceSha: runtime.sourceSha, runKey: runtime.runKey,
      cases: cases.length, closedCaptures: captures.length, initialCardSelfTest, keyboardCaptures: 2, stateRetentionFaultInjection: "passed",
      interceptedDecisionPosts: interceptedPosts, serverAuthorizations: 0, fixtureCleanup: "completed", captures };
  } finally {
    try {
      await removeEnvelopes();
      if (fixturesOwned) {
        await cleanupApprovalFixtures(prisma, approvalFixtureScope(runtime.runKey, userId, principalId));
      }
    } finally {
      try { await browser.close(); } finally { await prisma.$disconnect(); }
    }
  }
  check(execution, "No complete scenario result was produced");
  // A cleanup failure cannot leave a passing receipt or success message.
  writeFileSync(resolve(OUT, "execution.json"), JSON.stringify(execution, null, 2));
  console.log(`Approval scenarios passed: ${execution.cases} cases, ${execution.closedCaptures} viewport/theme captures, keyboard and retained-state checks; no server authorization.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href && process.argv.includes("--self-test")) {
  void (async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      console.log("Initial card self-test passed: " + await verifyInitialCardChecks(await browser.newPage()) + " cards");
    } finally {
      await browser.close();
    }
  })().catch(error => {
    console.error("Initial card self-test failed: " + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  });
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void verifyApprovalDisclosure().catch(error => {
    const message = String(error instanceof Error ? error.message : error)
      .replace(/postgres(?:ql)?:\/\/\S+/g, "[PRIVATE_DATABASE_URL]").replace(/https?:\/\/\S+/g, "[PRIVATE_URL]")
      .replace(/[\r\n]/g, " ").slice(0, 1000);
    console.error("Approval scenario verification failed: " + message);
    process.exitCode = 1;
  });
}
