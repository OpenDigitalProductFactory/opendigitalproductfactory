import type { ToolCallEntry } from "@/lib/routing/chat-message-types";
import type { ResponseProducer } from "@/lib/routing/response-producer";
import type { RouteDecision } from "@/lib/routing/types";
import type { DowngradeCause } from "./downgrade-explanation";
import type { ActivityContract } from "@/lib/routing/activity-contract";
import type { GoldenTrianglePreference } from "@/lib/golden-triangle/types";
import type { ModelClass } from "@/lib/routing/model-card-types";
import type { RequestContract } from "@/lib/routing/request-contract";
import type { RouteDecisionActor } from "@/lib/routing/route-decision-attribution";
import type {
  AsyncOperationAuthorityActor,
  AsyncOperationAuthorityRequest,
} from "./async-operation-authority";

/** Caller-owned constraints and preferences for canonical routing plus dispatch. */
export interface RouteAndCallOptions {
  semanticReviewSettlement?: import("@/lib/routing/request-attempt-observer").ReviewAttemptObserver;
  /** Server-resolved Workroom boundary for the screened dispatch payload. Never accepted from model tool input. */
  workroomPayloadCeiling?: import("./data-screening/types").InferencePayloadSensitivity;
  /**
   * Exact spans of `systemPrompt` that are platform-authored INSTRUCTION rather
   * than the turn's data (BI-463BE12A / BI-9C14CB5D). Supplied by whoever knows
   * the provenance — the prompt assembler for its static blocks, the calling
   * surface for the coworker persona. Anything unlabelled is classified as data,
   * so omitting this is the safe default and changes nothing.
   */
  systemPromptInstructionSpans?: string[];
  /** What each entry of `messages` is — a label per index, never content. */
  messageOrigins?: readonly import(
    "@/lib/inference/data-screening/types"
  ).MessageOrigin[];
  tools?: Array<Record<string, unknown>>;
  taskType?: string;
  preferredProviderId?: string;
  preferredModelId?: string;
  /** BI-7F2FBDA3: lineage of the preferred model, so an unavailable pin can find its family successor. */
  preferredModelFamily?: string | null;
  requiresCodeExecution?: boolean;
  requiresWebSearch?: boolean;
  requiresComputerUse?: boolean;
  budgetClass?: "minimize_cost" | "balanced" | "quality_first";
  /** Hard provider boundary compiled by caller-owned policy/readiness. */
  allowedProviders?: string[];
  /** Providers explicitly forbidden by caller-owned policy. */
  deniedProviders?: string[];
  /** Hard residency boundary. Never widened by fallback. */
  residencyPolicy?: RequestContract["residencyPolicy"];
  /**
   * Repository the payload's source code belongs to, resolved by the caller
   * from a trusted record such as the Workroom's repository (BI-FC94F754).
   * Code from a repository proven public measures public, so every provider
   * cleared for public data can take it; private or unproven code stays
   * confidential. Omitting it keeps the fail-closed default.
   */
  sourceCodeProvenance?: import(
    "@/lib/inference/data-screening/types"
  ).SourceCodeProvenance;
  /** Optional system prompt text for side-effect-free route previews that need data screening parity. */
  screeningSystemPrompt?: string;
  /** Live governed-version reader, invoked again immediately before each provider attempt. */
  inferencePolicyVersionSource?: import(
    "@/lib/inference/data-screening/screen-inference-payload"
  ).ScreenInferencePayloadInput["policyVersionSource"];
  /**
   * Whether exact sensitive values are replaceable for this task. Unknown is
   * fail-closed and never authorizes a transform.
   */
  sensitiveDetailUse?: import(
    "@/lib/govern/data/mask-for-context"
  ).SensitiveDetailUse;
  /**
   * Immutable actor/subject/final-surface intent for a later response PEP.
   * Screening derives sensitivity and decision versions; this never authorizes
   * automatic rehydration inside the routing or provider-dispatch boundary.
   */
  responseRehydration?: import(
    "@/lib/govern/data/rehydration-token-vault"
  ).RehydrationRouteBinding | readonly import(
    "@/lib/govern/data/rehydration-token-vault"
  ).RehydrationRouteBinding[];
  modelTier?: "local" | "robust";
  minimumDimensions?: Record<string, number>;
  requiredModelClass?: ModelClass;
  interactionMode?: "sync" | "background";
  /** Token-streaming capability demand; independent of completed vs async delivery. */
  requiresStreaming?: boolean;
  /**
   * Semantic authority for a durable async route. The server resolves this to
   * the exact TaskRun/Workroom row; callers cannot pass an internal scope key.
   */
  durableAsyncOperation?: {
    request: AsyncOperationAuthorityRequest;
    actor: AsyncOperationAuthorityActor;
    /** Closed callers can constrain the selected plan before durable admission. */
    expectedExecution?: {
      providerId: string;
      contractFamily: string;
      executionAdapter: "async";
      explorationMode: "champion";
      plans: readonly {
        recipeId: string;
        modelId: string;
        maxTokens: number;
        providerSettings: Readonly<Record<string, unknown>>;
        toolPolicy: Readonly<Record<string, unknown>>;
        responsePolicy: Readonly<Record<string, unknown>>;
      }[];
    };
    /** The closed caller persists its TaskRun projection before the first wake. */
    deferInitialWake?: boolean;
  };
  threadId?: string;
  maxDurationMs?: number;
  persistDecision?: boolean;
  /** Forbid capability degradation that strips required tools. */
  requireTools?: boolean;
  /**
   * Caller-owned function-call requirement. `required` is stronger than
   * `requireTools`: the endpoint must not return a prose-only completion while
   * a governed terminal action is pending.
   */
  toolChoice?: "auto" | "required" | "none";
  /** Exact sole writer guarded by the caller's terminal-tool policy. */
  terminalWriterToolName?: string;
  minimumCapabilities?: import("@/lib/routing/agent-capability-types").AgentMinimumCapabilities;
  agentMinimumContextTokens?: number;
  agentId?: string;
  /**
   * EP-WORK-POSTURE §8.2 (BI-7ADEBDC1): the Cost/Quality/Time posture of the
   * Workroom this call runs in. Outranks the org/platform default in routing;
   * a caller with an exact durable execution plan still wins.
   */
  workroomPriority?: GoldenTrianglePreference | null;
  agentMessageId?: string;
  /** FeatureBuild this call belongs to. Threaded into AdapterRunTelemetry so
   *  completeBuildPhaseRun can aggregate per-phase tokens/cost (BI-0A6B8B38). */
  buildId?: string;
  routingActor?: RouteDecisionActor;
  /**
   * Portal route this call originates from, e.g. "/customer/marketing".
   * Persisted on the RouteDecisionLog so a declared-vs-measured sensitivity
   * drift is attributable to the route-context entry that declared the level,
   * rather than only to the agent that happened to be on that page.
   */
  routeContext?: string;
  effort?: "low" | "medium" | "high" | "max";
  previousResponseId?: string;
  /** Store with responseId to prevent transferring provider context across accounts. */
  previousResponseProviderConnectionId?: string;
  activityContract?: ActivityContract;
  agentDisplayName?: string;
  mcpSession?: import("@/lib/routing/adapter-types").AdapterMcpSession;
}

/** Unified inference result — flat token fields, V2 metadata included. */
export interface RoutedInferenceResult {
  responseProducer?: ResponseProducer;
  providerId: string;
  providerConnectionId?: string;
  quotaScopeKey?: string;
  modelId: string;
  content: string;
  toolCalls: ToolCallEntry[];
  inputTokens: number;
  outputTokens: number;
  downgraded: boolean;
  downgradeMessage: string | null;
  /**
   * WHY this turn left the preferred route: "provider-unavailable" = a real
   * dispatch failed; "not-eligible" = ranking ruled every configured route out
   * before dispatch and nothing was down. Owner-facing copy MUST branch on this
   * rather than on `downgraded`, which conflated the two and let one reply
   * assert both at once. See ./downgrade-explanation.ts (BI-F4D3B9E9d).
   */
  downgradeReason: "provider-unavailable" | "not-eligible" | null;
  downgradeCause?: DowngradeCause | null;
  /** True when tools were stripped due to capability degradation (local model). */
  toolsStripped: boolean;
  /**
   * True when the provider stopped generation at the output-token ceiling
   * (Anthropic max_tokens / OpenAI length / Gemini MAX_TOKENS / Responses
   * incomplete). The agentic loop continues generation on a truncated turn
   * rather than returning the partial as a final answer (BI-1D144CC1).
   */
  truncated?: boolean;
  /** Responses API: the response ID for chaining subsequent calls. */
  responseId?: string;
  /** The V2 route decision that selected this endpoint (for audit/metadata). */
  routeDecision: RouteDecision;
  /** EP-INF-009d: Set when interactionMode is "background". Poll via pollAsyncOperation(). */
  asyncOperationId?: string;
  /** Opaque handle for the later actor/surface-authorized rehydration gate. */
  rehydrationHandle?: string;
  /** Resolved endpoint's context window (tokens) when known; null for local /
   *  unknown. The agentic loop learns this from the first dispatch to size
   *  compaction + the context-pressure gauge to the real window (BI-9679EB1A). */
  resolvedMaxContextTokens?: number | null;
}
