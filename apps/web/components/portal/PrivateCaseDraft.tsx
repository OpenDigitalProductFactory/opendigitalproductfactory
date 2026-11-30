"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { draftPrivateCaseReply } from "@/lib/actions/private-case-draft";

export function PrivateCaseDraft({ caseKey }: { caseKey: string }) {
  const [reply, setReply] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return <section aria-label="Private case draft" className="space-y-2">
    <Button variant="secondary" disabled={pending} onClick={() => {
      setReply(null);
      start(async () => {
        try {
          setReply(await draftPrivateCaseReply(caseKey) ?? "A private draft is unavailable for this case.");
        } catch {
          setReply("The draft could not be loaded.");
        }
      });
    }}>{pending ? "Drafting…" : "Draft a private update request"}</Button>
    <p role="status" className="whitespace-pre-wrap">{reply}</p>
  </section>;
}
