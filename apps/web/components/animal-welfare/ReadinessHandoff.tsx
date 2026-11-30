import { translate, type MessageKey, type MessageArgs } from "@dpf/i18n";
import { formatInstant } from "@/lib/datetime";
import type { RescueQueueRow } from "@/lib/animal-welfare/cockpit";

export function ReadinessHandoff({ row, timeZone, language }: { row: RescueQueueRow; timeZone: string; language: string }) {
  const decision = row.readinessDecision;
  if (!decision) return null;
  const previous = row.status !== "placement_ready";
  const t = (key: MessageKey<"rescue">, args?: MessageArgs) => translate(language, "rescue", key, args);
  const label = t(previous ? "readiness.previousHeading" : "readiness.heading");
  return (
    <details className="sm:col-span-2">
      <summary
        aria-label={t(previous ? "readiness.previousTrigger" : "readiness.trigger", { name: row.primary })}
        className="dpf-tap-target min-h-11 w-fit max-w-full cursor-pointer rounded px-1 py-3 font-medium text-[var(--dpf-accent)] focus-visible:outline-2 focus-visible:outline-[var(--dpf-accent)]"
      >
        {label}
      </summary>
      <div className="space-y-3 rounded-md bg-[var(--dpf-surface-2)] p-3 text-[var(--dpf-text)]">
        {decision.state === "not-recorded" ? (
          <p>{t("readiness.noRecord")}</p>
        ) : (
          <>
            {previous ? <p>{t("readiness.pastDecision")}</p> : null}
            <dl className="flex flex-wrap gap-x-8 gap-y-2">
              <div>
                <dt className="text-xs text-[var(--dpf-muted)]">{t("readiness.verifiedOn")}</dt>
                <dd><time dateTime={decision.verifiedAt}>{formatInstant(decision.verifiedAt, { timeZone })}</time></dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--dpf-muted)]">{t("readiness.verifiedBy")}</dt>
                <dd className="break-words">{decision.verifierName ?? t("readiness.nameUnavailable")}</dd>
              </div>
            </dl>
            {decision.checkKeys ? (
              <div>
                <p className="font-medium">{t("readiness.checklist")}</p>
                <ul className="list-disc space-y-1 ps-5 sm:columns-2">
                  {decision.checkKeys.map((key) => <li key={key}>{t(`readiness.checks.${key}`)}</li>)}
                </ul>
              </div>
            ) : <p>{t("readiness.checklistUnavailable")}</p>}
          </>
        )}
      </div>
    </details>
  );
}
