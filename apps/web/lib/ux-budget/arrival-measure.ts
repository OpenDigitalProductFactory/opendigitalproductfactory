// What a person must read and pass before reaching an answer control
// (BI-713DF34D). Test support for rendered pages: it walks the DOM in reading
// order and stops at the control. Text inside a closed <details> (other than
// its <summary>) is not on screen, so it is not counted, matching the
// disclosure rule in ./scope.ts. Text the reader typed into a <textarea> is
// their own and is not counted. A word is whitespace-separated, as in
// owner-first/ux-audit.ts countWords.

const CONTROL_SELECTOR = "button, a[href], summary, input, select, textarea";

function hiddenByDisclosure(node: Node): boolean {
  for (let element = node instanceof Element ? node : node.parentElement; element; element = element.parentElement) {
    if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") return true;
    if (["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"].includes(element.tagName)) return true;
    const details = element.parentElement;
    if (details?.tagName === "DETAILS" && !(details as HTMLDetailsElement).open && element.tagName !== "SUMMARY") return true;
  }
  return false;
}

export type ArrivalMeasure = {
  /** Words visible before the control, in reading order. */
  wordsBefore: number;
  /** Visible interactive controls (buttons, links, disclosures, inputs) before it. */
  controlsBefore: number;
  /** The visible text before the control, for reporting. */
  textBefore: string;
};

export function measureArrival(root: Node, control: Element): ArrivalMeasure {
  const walker = (root.ownerDocument ?? (root as Document)).createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  let controlsBefore = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node === control || control.contains(node)) break;
    if (hiddenByDisclosure(node)) continue;
    // The reader's own typed answer is not something they must read.
    if (node.nodeType === Node.TEXT_NODE && node.parentElement?.tagName === "TEXTAREA") continue;
    if (node.nodeType === Node.TEXT_NODE) {
      words.push(...(node.textContent ?? "").split(/\s+/).filter(Boolean));
    } else if ((node as Element).matches(CONTROL_SELECTOR)) {
      controlsBefore += 1;
    }
  }
  return { wordsBefore: words.length, controlsBefore, textBefore: words.join(" ") };
}

/**
 * The most a person reads before committing an answer on a decision page:
 * the headline, the choices offered and the platform's terms at the button
 * (BI-713DF34D). A caller's brief is capped separately and shown after the
 * button, so it cannot push the terms out of reach.
 */
export const ANSWER_ARRIVAL_WORD_BUDGET = 160;
