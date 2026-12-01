import type { ChatMessage } from "@/lib/routing/chat-message-types";
import { invalidateLocalNativeContinuations, localNativeContinuationFingerprint } from "@/lib/routing/local-native-continuation";
import type { ActivityContract } from "@/lib/routing/activity-contract";
import {
  ContextMaskAuthorizationError,
  ContextMaskCoverageError,
  ContextMaskMaterialityError,
  maskForContext,
  type SensitiveDetailUse,
} from "@/lib/govern/data/mask-for-context";
import type {
  RehydrationAuthorizationBinding,
  RehydrationRouteBinding,
} from "@/lib/govern/data/rehydration-token-vault";
import {
  screenInferencePayload,
  type ScreenInferencePayloadInput,
} from "./screen-inference-payload";
import type { InferenceDataScreenReceipt, MessageOrigin } from "./types";
import { isPublishedSourceMatch } from "./source-code-provenance";

type RoutedScreenInput = {
  messages: ChatMessage[];
  systemPrompt: string;
  /** Platform-authored instruction spans within `systemPrompt` (BI-463BE12A). */
  systemPromptInstructionSpans?: string[];
  /** Positional labels for `messages` (BI-40EF7C44). Labels only, never content. */
  messageOrigins?: readonly MessageOrigin[];
  tools?: Array<Record<string, unknown>>;
  taskType: string;
  routeContext: ScreenInferencePayloadInput["routeContext"];
  activityContract?: ActivityContract;
  /** Repository the payload's code belongs to (BI-FC94F754). */
  sourceCodeProvenance?: ScreenInferencePayloadInput["sourceCodeProvenance"];
  policyVersionSource?: ScreenInferencePayloadInput["policyVersionSource"];
  sensitiveDetailUse?: SensitiveDetailUse;
  responseRehydration?: RehydrationRouteBinding | readonly RehydrationRouteBinding[];
};

export class ResponseRehydrationBindingError extends Error {
  constructor() {
    super("Response rehydration bindings must share one actor, purpose, and surface.");
    this.name = "ResponseRehydrationBindingError";
  }
}

export function routedRehydrationHandle(rehydrationHandle?: string) {
  return rehydrationHandle ? { rehydrationHandle } : {};
}

export function createRoutedInferenceScreen(input: RoutedScreenInput) {
  const {
    sensitiveDetailUse = "unknown",
    responseRehydration,
    ...baseInput
  } = input;
  const routeBindings = normalizeRouteBindings(responseRehydration);
  const screenInput = {
    ...baseInput,
    ...(routeBindings[0] ? { purpose: routeBindings[0].purpose } : {}),
  } satisfies ScreenInferencePayloadInput;
  let rawScreen = screenInferencePayload(screenInput);
  let directMaskDecision = rawScreen.decisions.find(hasMaskObligation);
  let projectionScreen = directMaskDecision
    ? null
    : screenInferencePayload({ ...screenInput, destinationClass: "in-process" });
  let maskDecision = directMaskDecision ??
    projectionScreen?.decisions.find(hasMaskObligation);

  if (maskDecision && screenInput.messages.some(localNativeContinuationFingerprint)) {
    invalidateLocalNativeContinuations(screenInput.messages);
    rawScreen = screenInferencePayload(screenInput);
    directMaskDecision = rawScreen.decisions.find(hasMaskObligation);
    projectionScreen = directMaskDecision
      ? null : screenInferencePayload({ ...screenInput, destinationClass: "in-process" });
    maskDecision = directMaskDecision ?? projectionScreen?.decisions.find(hasMaskObligation);
  }

  function withoutTransform(reason: NonNullable<InferenceDataScreenReceipt["maskAttemptReason"]>) {
    const receipt = rawScreen.receipt;
    return {
      screenInput,
      screen: { ...rawScreen, receipt: { ...receipt, maskAttemptReason: reason } },
      rehydrationHandle: undefined,
    };
  }

  if (!maskDecision) {
    return withoutTransform("mask-no-obligation");
  }

  try {
    const authorityReceipt = (projectionScreen ?? rawScreen).receipt;
    const masked = maskForContext(
      {
        messages: screenInput.messages,
        systemPrompt: screenInput.systemPrompt,
        tools: screenInput.tools,
      },
      {
        decision: maskDecision,
        // A span the public forge already serves is probed for the record but is
        // never data evidence (BI-3D5AC133); it needs no transform, so it must
        // not make an otherwise covered mask fail coverage (BI-D95E97B1).
        // Unpublished source keeps its existing coverage rule (BI-F9E1A9CB).
        matches: rawScreen.classification.matches.filter((match) => !isPublishedSourceMatch(match)),
        detailUse: sensitiveDetailUse,
        ...(routeBindings.length > 0
          ? {
              rehydrationBindings: bindingsFromScreen(
                routeBindings,
                rawScreen,
                authorityReceipt,
              ),
            }
          : {}),
      },
    );
    const transformation = masked.transformation;
    if (transformation === "none") {
      return withoutTransform("mask-no-transformation");
    }

    const appliedTransformation = transformationEvidence(
      authorityReceipt,
      rawScreen,
      transformation,
    );
    const appliedTransformationSource = () => {
      const refreshedRaw = screenInferencePayload(screenInput);
      const refreshedDirect = refreshedRaw.decisions.find(hasMaskObligation);
      const refreshedProjection = refreshedDirect
        ? null
        : screenInferencePayload({ ...screenInput, destinationClass: "in-process" });
      const refreshedDecision = refreshedDirect ??
        refreshedProjection?.decisions.find(hasMaskObligation);
      if (!refreshedDecision) throw new ContextMaskAuthorizationError();
      return transformationEvidence(
        (refreshedProjection ?? refreshedRaw).receipt,
        refreshedRaw,
        transformation,
      );
    };
    const transformedInput = {
      ...screenInput,
      messages: masked.value.messages,
      systemPrompt: masked.value.systemPrompt,
      tools: masked.value.tools,
      appliedTransformation,
      appliedTransformationSource,
    } satisfies ScreenInferencePayloadInput;
    return {
      screenInput: transformedInput,
      screen: screenInferencePayload(transformedInput),
      rehydrationHandle: masked.rehydrationHandle,
    };
  } catch (error) {
    if (error instanceof ContextMaskAuthorizationError) return withoutTransform("mask-authorization-refused");
    if (error instanceof ContextMaskCoverageError) return withoutTransform("mask-coverage-unsupported");
    if (error instanceof ContextMaskMaterialityError) {
      return withoutTransform(routeBindings.length ? "mask-materiality-refused" : "mask-materiality-unbound");
    }
    throw error;
  }
}

function bindingsFromScreen(
  routeBindings: readonly RehydrationRouteBinding[],
  rawScreen: ReturnType<typeof screenInferencePayload>,
  authorityReceipt: ReturnType<typeof screenInferencePayload>["receipt"],
): RehydrationAuthorizationBinding[] {
  return routeBindings.map((binding) => ({
    ...binding,
    sensitivity: rawScreen.classification.overallSensitivity,
    decisionVersions: authorityReceipt.decisionVersions.map((version) => ({
      ...version,
    })),
    dataClasses: [...rawScreen.receipt.classifiedDataClasses],
  }));
}

function normalizeRouteBindings(
  input: RehydrationRouteBinding | readonly RehydrationRouteBinding[] | undefined,
): RehydrationRouteBinding[] {
  if (!input) return [];
  const bindings = Array.isArray(input) ? [...input] : [input];
  const first = bindings[0];
  if (!first) return [];
  const actorKey = JSON.stringify(first.expectedActor);
  if (
    bindings.some((binding) =>
      binding.purpose !== first.purpose ||
      binding.surface !== first.surface ||
      JSON.stringify(binding.expectedActor) !== actorKey
    )
  ) {
    throw new ResponseRehydrationBindingError();
  }
  return bindings;
}

function transformationEvidence(
  authorityReceipt: ReturnType<typeof screenInferencePayload>["receipt"],
  rawScreen: ReturnType<typeof screenInferencePayload>,
  transformation: "masked" | "tokenized",
): NonNullable<ScreenInferencePayloadInput["appliedTransformation"]> {
  return {
    transformation,
    decisionIds: authorityReceipt.decisionIds,
    decisionVersions: authorityReceipt.decisionVersions,
    classifiedDataClasses: rawScreen.receipt.classifiedDataClasses,
    explanationCodes: [
      ...authorityReceipt.explanationCodes,
      "payload-transformed-before-dispatch",
    ],
    obligationKinds: authorityReceipt.obligationKinds,
  };
}

function hasMaskObligation(
  decision: ReturnType<typeof screenInferencePayload>["decisions"][number],
): boolean {
  return decision.effect === "allow-with-obligations" &&
    decision.obligations.some((obligation) => obligation.kind === "mask");
}

export function rescreenRoutedInferenceWithoutTools(
  input: ScreenInferencePayloadInput,
) {
  return rescreenRoutedInferencePayload(input, { tools: undefined });
}

export function rescreenRoutedInferencePayload(
  input: ScreenInferencePayloadInput,
  payload: Partial<Pick<ScreenInferencePayloadInput, "messages" | "systemPrompt">> & {
    tools?: ScreenInferencePayloadInput["tools"];
  },
) {
  const screenInput = { ...input, ...payload } satisfies ScreenInferencePayloadInput;
  const { receipt, routeContext } = screenInferencePayload(screenInput);
  return { screenInput, receipt, routeContext };
}
