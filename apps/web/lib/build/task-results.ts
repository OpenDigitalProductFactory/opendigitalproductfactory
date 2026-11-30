import type { TaskResult } from "@/lib/feature-build-types";
import type { TruthNumericSnapshot } from "./progress-visibility-types";
import { isRecord } from "../shared/coerce";

export type NormalizedTaskResult = {
  taskIndex: number | null;
  title: string;
  specialist: string;
  outcome: string;
  durationMs: number | null;
  summary: string | null;
  files: string[];
};

export type NormalizedTaskResults = {
  completedTasks: number;
  totalTasks: number;
  tasks: NormalizedTaskResult[];
  source: TruthNumericSnapshot;
};

const EMPTY_RESULTS: NormalizedTaskResults = {
  completedTasks: 0,
  totalTasks: 0,
  tasks: [],
  source: {
    source: "db-task-results",
    completed: 0,
    total: 0,
    observedAt: null,
  },
};

/** Legacy per-task results use the last result for a retried title. Single-shot
 * summaries carry no per-task state for these indicators. */
export function taskPassByTitle(rows: TaskResult[] | null): Map<string, boolean> {
  return new Map((Array.isArray(rows) ? rows : []).map(row => [row.title, row.testResult?.passed ?? true]));
}

export function normalizeTaskResults(value: unknown): NormalizedTaskResults {
  if (Array.isArray(value)) {
    const tasks = value.map(normalizeLegacyTaskResult).filter((task): task is NormalizedTaskResult => task !== null);
    const completedTasks = countCompleted(tasks);
    return {
      completedTasks,
      totalTasks: tasks.length,
      tasks,
      source: {
        source: "db-task-results",
        completed: completedTasks,
        total: tasks.length,
        observedAt: null,
      },
    };
  }

  if (!isRecord(value)) {
    return EMPTY_RESULTS;
  }

  const rawTasks = Array.isArray(value.tasks) ? value.tasks : [];
  const tasks = rawTasks.map(normalizeTaskResult).filter((task): task is NormalizedTaskResult => task !== null);
  const completedTasks = numberOrNull(value.completedTasks) ?? countCompleted(tasks);
  const totalTasks = numberOrNull(value.totalTasks) ?? tasks.length;
  const observedAt = stringOrNull(value.timestamp) ?? stringOrNull(value.updatedAt);

  return {
    completedTasks,
    totalTasks,
    tasks,
    source: {
      source: "db-task-results",
      completed: completedTasks,
      total: totalTasks,
      observedAt,
    },
  };
}

export const skippedImplementation = {
  title: "Implementation missing",
  reason: "Only QA ran.",
  next: "Return to implementation to run the approved plan.",
} as const;

/** Historical builds could dispatch only synthetic QA for an entire implementation plan. */
export function skippedPlannedImplementation(evidence: {
  buildPlan?: unknown; taskResults?: unknown; verificationOut?: unknown;
}) {
  const { buildPlan, taskResults, verificationOut } = evidence;
  if (!isRecord(buildPlan) || !Array.isArray(buildPlan.tasks) || !buildPlan.tasks.length
    || !isRecord(verificationOut) || !Array.isArray(verificationOut.scopedToChangedFiles)
    || verificationOut.scopedToChangedFiles.length !== 0) return false;
  const { tasks } = normalizeTaskResults(taskResults);
  return tasks.length > 0 && tasks.every(task => task.taskIndex === -1);
}

function normalizeTaskResult(value: unknown, index: number): NormalizedTaskResult | null {
  if (!isRecord(value)) {
    return null;
  }

  const title = stringOrNull(value.title);
  if (!title) {
    return null;
  }

  const taskIndex = numberOrNull(value.taskIndex) ?? index;
  const specialist = stringOrNull(value.specialist) ?? "unknown";
  const outcome = stringOrNull(value.outcome) ?? "UNKNOWN";
  const durationMs = numberOrNull(value.durationMs);
  const summary = stringOrNull(value.artifactSummary)
    ?? stringOrNull(value.summary)
    ?? stringOrNull(value.content);

  return {
    taskIndex,
    title,
    specialist,
    outcome,
    durationMs,
    summary,
    files: normalizeFiles(value.files),
  };
}

function normalizeLegacyTaskResult(value: unknown, index: number): NormalizedTaskResult | null {
  if (!isRecord(value)) {
    return null;
  }

  const title = stringOrNull(value.title) ?? `Task ${numberOrNull(value.taskIndex) ?? index}`;
  const testResult = isRecord(value.testResult) ? value.testResult : null;
  const codeReview = isRecord(value.codeReview) ? value.codeReview : null;
  const testPassed = testResult ? valueAsBoolean(testResult.passed) : false;
  const reviewPassed = codeReview ? codeReview.decision === "pass" : false;

  return {
    taskIndex: numberOrNull(value.taskIndex) ?? index,
    title,
    specialist: stringOrNull(value.specialist) ?? "software-engineer",
    outcome: testPassed && reviewPassed ? "DONE" : stringOrNull(value.outcome) ?? "BLOCKED",
    durationMs: numberOrNull(value.durationMs),
    summary: stringOrNull(value.content) ?? stringOrNull(value.summary),
    files: normalizeFiles(value.files),
  };
}

function normalizeFiles(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => {
      if (typeof item === "string") {
        return item;
      }
      if (isRecord(item)) {
        return stringOrNull(item.path);
      }
      return null;
    })
    .filter((path): path is string => Boolean(path));
}

function countCompleted(tasks: NormalizedTaskResult[]): number {
  return tasks.filter((task) => task.outcome === "DONE" || task.outcome === "DONE_WITH_CONCERNS").length;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function valueAsBoolean(value: unknown): boolean {
  return value === true;
}
