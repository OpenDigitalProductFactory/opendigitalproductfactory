import type { Prisma } from "@dpf/db";
import type { RuntimeCommand } from "./runtime-decider";
import type { StoredRuntimeSession } from "./supervised-session";

/** A trusted server caller can recheck its authority under the runtime's room lock.
 * Return a stored reply when the work already exists, or throw to roll back the command.
 */
export type RuntimeCommandAdmission = (tx: Prisma.TransactionClient, context: {
  capsuleId: string; commandId: string; commandType: RuntimeCommand["type"];
  session: StoredRuntimeSession | null; expectedRuntimeGeneration?: string; now: () => Date;
}) => Promise<Record<string, unknown> | void>;

export class RuntimeAdmissionRefused extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
