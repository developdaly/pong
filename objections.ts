// The rules of a review: reading a Peer's reply, settling objections, and working out the verdict.
// Pure functions only; pong.ts does the git, processes and files. Vocabulary: see GLOSSARY.md.

export type Peer = "claude" | "gemini";
export type Stage = "opening" | "making" | "tests" | "review" | "exchange";
export type Severity = "blocking" | "minor";
export type AnswerKind = "FIXED" | "DISPUTED" | "STANDS" | "ACCEPT" | "HOLD";
export interface Answer { id: string; kind: AnswerKind; text: string }
export interface Reply {
  end: "DONE" | "CONTINUE" | "ESCALATE";
  reason: string; // ESCALATE only
  body: string; // everything above the last line
  note: string; // body without OBJECTION and ANSWER lines
  objections: { severity: Severity; where: string; text: string }[];
  answers: Answer[];
}

// A line without its list marks, and without bold or code marks that wrap all of it.
function bare(line: string): string {
  const s = line.trim().replace(/^(?:[-*>]\s+)+/, "");
  return s.match(/^([*`_]+)(.*)\1$/)?.[2].trim() ?? s;
}

// A string says why the reply is invalid. A line that starts like an objection or an answer but can't be read
// makes the whole reply invalid: dropping it silently could turn a real fault into a Ready verdict.
export function parseReply(out: string, stage: Stage): Reply | string {
  const all = out.trimEnd().split("\n");
  const above = all.slice(0, -1);
  const last = bare(all[all.length - 1]).match(/^TURN:\s*(DONE|CONTINUE|ESCALATE)\b\s*:?\s*(.*)$/);
  if (!last || (last[1] !== "ESCALATE" && last[2])) return "gave no valid TURN line at the end";
  const [, end, reason] = last;
  if (end === "ESCALATE" && !reason) return "gave TURN: ESCALATE without a reason";
  if (end === "CONTINUE" && stage !== "making") return "gave TURN: CONTINUE outside Making";

  const r: Reply = { end: end as Reply["end"], reason, body: above.join("\n").trim(), note: "", objections: [], answers: [] };
  const note: string[] = [];
  for (const line of above) {
    const s = bare(line);
    if (/^OBJECTION\b/.test(s)) {
      const m = s.match(/^OBJECTION\s+(blocking|minor)\s*\|\s*([^|]*[^|\s])\s*\|\s*(\S.*)$/);
      if (!m) return `gave an objection Pong can't read: ${s}`;
      r.objections.push({ severity: m[1] as Severity, where: m[2], text: m[3] });
    } else if (/^ANSWER\b/.test(s)) {
      const m = s.match(/^ANSWER\s+([A-Za-z]\d+)\s+(FIXED|DISPUTED|STANDS|ACCEPT|HOLD)\b\s*:?\s*(.*)$/);
      if (!m || (m[2] !== "ACCEPT" && !m[3])) return `gave an answer Pong can't read: ${s}`;
      r.answers.push({ id: m[1].toUpperCase(), kind: m[2] as AnswerKind, text: m[3] });
    } else note.push(line);
  }
  r.note = note.join("\n").trim();
  return r;
}

// What .pong/work.md says; null when it lacks `Exists: yes|no` or a Check line (a command in backticks, or "none").
export function parseWork(md: string): { exists: boolean; check?: string; setup?: string } | null {
  const get = (k: string, value: string) => md.match(new RegExp(`^[\\s>*-]*\\**${k}\\**:\\**\\s*${value}`, "mi"))?.[1].trim();
  const exists = get("Exists", "(yes|no)\\b")?.toLowerCase();
  const check = get("Check", "`([^`]+)`");
  if (!exists || (!check && !get("Check", "(none)\\b"))) return null;
  return { exists: exists === "yes", check, setup: get("Setup", "`([^`]+)`") };
}
