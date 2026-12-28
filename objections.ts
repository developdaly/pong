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
  const s = line.trim().replace(/^(?:(?:[-*>+•]|#+|\d+[.)]|\[[ x]\])\s+)+/i, "");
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
    const s = bare(line).replace(/^[^A-Za-z]+/, "");
    // In capitals the keyword alone counts; otherwise only with what has to follow it, so prose isn't caught.
    if (/^OBJECTION\b/.test(s) || /^objection\W+(blocking|minor)\b/i.test(s)) {
      const m = s.match(/^OBJECTION[\s*_`]+(blocking|minor)[\s*_`]*\|\s*([^|]*[^|\s])\s*\|\s*(\S.*)$/i);
      if (!m) return `gave an objection Pong can't read: ${s}`;
      r.objections.push({ severity: m[1].toLowerCase() as Severity, where: m[2], text: m[3] });
    } else if (/^ANSWER\b/.test(s) || /^answer\W+[a-z]\d+\b/i.test(s)) {
      const m = s.match(/^ANSWER[\s*_`]+([A-Z]\d+)[\s*_`]+(FIXED|DISPUTED|STANDS|ACCEPT|HOLD)\b[*_`]*\s*:?\**\s*(.*)$/i);
      if (!m || (m[2].toUpperCase() !== "ACCEPT" && !m[3])) return `gave an answer Pong can't read: ${s}`;
      r.answers.push({ id: m[1].toUpperCase(), kind: m[2].toUpperCase() as AnswerKind, text: m[3] });
    } else note.push(line);
  }
  r.note = note.join("\n").trim();
  return r;
}

// What .pong/work.md says; null when it lacks `Exists: yes|no` or a Check line (a command in backticks, or "none").
export function parseWork(md: string): { exists: boolean; check?: string; setup?: string } | null {
  const get = (k: string, value: string) => md.match(new RegExp(`^[\\s>*\`-]*${k}\\**:\\**\\s*${value}`, "mi"))?.[1].trim();
  const exists = get("Exists", "(yes|no)\\b")?.toLowerCase();
  const check = get("Check", "`([^`]+)`");
  if (!exists || (!check && !get("Check", "(none)\\b"))) return null;
  return { exists: exists === "yes", check, setup: get("Setup", "`([^`]+)`") };
}

export interface Objection {
  id: string;
  by: Peer | "pong";
  severity: Severity;
  where: string;
  text: string;
  thread: { by: Peer; kind: AnswerKind; text: string }[];
  result?: "fixed" | "withdrawn" | "unfixed" | "disagreement"; // absent: open
  outOfTurns?: boolean;
}
export interface Tests {
  state: "none" | "passed" | "failed";
  cmd: string;
  output: string;
  at?: string; // the commit the Check last passed on
}

// Who has to act on an objection: null once settled, "either" for an open T1.
export function waitingOn(o: Objection): Peer | "either" | null {
  if (o.result) return null;
  if (o.by === "pong") return "either";
  const last = o.thread.at(-1);
  if (last && last.kind !== "HOLD") return o.by;
  return o.by === "claude" ? "gemini" : "claude";
}

// Changes objs in place. Answers that don't apply are ignored, so the objection stays open and is shown again.
export function applyReply(objs: Objection[], peer: Peer, r: Reply): { raised: string[]; applied: Answer[]; ignored: string[] } {
  const applied: Answer[] = [];
  const ignored: string[] = [];
  for (const a of r.answers) {
    const o = objs.find((x) => x.id === a.id);
    const who = o && waitingOn(o);
    const settling = a.kind === "ACCEPT" || a.kind === "HOLD";
    const allowed = who === "either" ? a.kind === "FIXED" : who === peer && settling === (o!.by === peer);
    if (!o || !allowed) {
      ignored.push(`ANSWER ${a.id} ${a.kind}${a.text ? `: ${a.text}` : ""}`);
      continue;
    }
    const answered = o.thread.at(-1)?.kind;
    o.thread.push({ by: peer, kind: a.kind, text: a.text });
    applied.push(a);
    if (a.kind === "ACCEPT") o.result = answered === "FIXED" ? "fixed" : answered === "DISPUTED" ? "withdrawn" : "unfixed";
    if (a.kind === "HOLD" && o.thread.filter((t) => t.kind === "HOLD").length === 2) o.result = answered === "STANDS" ? "unfixed" : "disagreement";
  }
  let n = objs.filter((o) => o.by === peer).length;
  const raised = r.objections.map((x) => {
    const id = `${peer === "claude" ? "C" : "G"}${++n}`;
    objs.push({ id, by: peer, ...x, thread: [] });
    return id;
  });
  return { raised, applied, ignored };
}

// T1, the one objection Pong raises: the project's tests fail. Adds it, or reopens it.
export function openT1(objs: Objection[], cmd: string, what: "Check" | "Setup"): void {
  let t = objs.find((o) => o.id === "T1");
  if (!t) objs.push((t = { id: "T1", by: "pong", severity: "blocking", where: "", text: "", thread: [] }));
  t.where = `\`${cmd}\``;
  t.text = `The ${what} fails.`;
  delete t.result;
}

export function runOut(objs: Objection[]): void {
  for (const o of objs) {
    if (o.result) continue;
    o.result = o.id === "T1" ? "unfixed" : "disagreement"; // nobody disagrees about a failing Check
    o.outOfTurns = true;
  }
}

export function verdict(objs: Objection[]): "Ready" | "Split" | "Not ready" {
  const ended = (result: Objection["result"]) => objs.some((o) => o.severity === "blocking" && o.result === result);
  return ended("unfixed") ? "Not ready" : ended("disagreement") ? "Split" : "Ready";
}

const NAMES = { claude: "Claude", gemini: "Gemini", pong: "Pong" };

export function renderObjection(o: Objection): string {
  const head = `${o.id} · ${o.severity} · ${o.where}${o.outOfTurns ? " · ran out of Turns" : ""}`;
  const says = (t: Objection["thread"][number]) => `  ${NAMES[t.by]}: ${t.kind === "ACCEPT" ? "Accepted." : t.text} (${t.kind})`;
  return [head, `  ${NAMES[o.by]}: ${o.text}`, ...o.thread.map(says)].join("\n");
}

export function report(i: {
  title: string; brief: string; objections: Objection[]; tests: Tests; checked: Partial<Record<Peer, string>>;
  rulings: number; branch: string; record: string; unseen?: boolean; checkChange?: string;
}): string {
  const ended = (result: Objection["result"], severity?: Severity) => i.objections.filter((o) => o.result === result && (!severity || o.severity === severity));
  const count = (n: number, what: string) => (n ? [`${n} ${what}`] : []);

  const split = ended("disagreement", "blocking").length;
  const counts = [
    ...count(ended("fixed").length, "fixed"),
    ...count(ended("withdrawn").length, "withdrawn"),
    ...count(ended("disagreement", "minor").length + ended("unfixed", "minor").length, "minor left"),
    ...count(ended(undefined).length, "open"),
  ].join(", ");
  const summary = [
    ...count(split, `blocking disagreement${split === 1 ? "" : "s"}.`),
    ...count(ended("unfixed", "blocking").length, "blocking not fixed."),
    ...(i.objections.length ? [] : ["No objections."]),
    { none: "No tests to run.", passed: "Tests passed.", failed: "Tests failed." }[i.tests.state],
    ...(counts ? [`${counts}.`] : []),
  ].join(" ");

  const section = (title: string, body: string) => (body ? `\n## ${title}\n${body}\n` : "");
  const full = (objs: Objection[]) => objs.map(renderObjection).join("\n\n");
  const line = (o: Objection) => `- ${o.id} · ${o.severity} · ${o.where} · ${o.text}`;
  const fixedBy = (o: Objection) => {
    const by = o.thread.findLast((t) => t.kind === "FIXED")?.by;
    return by ? ` Fixed by ${NAMES[by]}.` : "";
  };
  const cut = (s: string) => (s.length > 1500 ? `${s.slice(0, 1500)}… (the rest is in the record)` : s);

  return `# ${i.title}
${summary}
${i.checkChange ? `The test command changed during this Run: ${i.checkChange}.\n` : ""}${i.unseen ? "The other Peer did not see the last change.\n" : ""}${
    section("Disagreements", full(ended("disagreement")))}${
    section("Agreed, not fixed", full(ended("unfixed")))}${
    section("Fixed", ended("fixed").map((o) => line(o) + fixedBy(o)).join("\n"))}${
    section("Withdrawn", ended("withdrawn").map(line).join("\n"))}${
    section("Open", full(ended(undefined)))}${
    section("Tests", i.tests.state === "failed" ? `\`${i.tests.cmd}\` failed:\n\n${i.tests.output.slice(-1500)}` : "")}${
    section("What each Peer checked", (["claude", "gemini"] as Peer[]).filter((p) => i.checked[p]).map((p) => `**${NAMES[p]}:** ${cut(i.checked[p]!)}`).join("\n\n"))}
## Branch and record
Brief: ${i.brief}
Rulings: ${i.rulings}${i.rulings ? " (see rulings.md)" : ""}
Branch: \`${i.branch}\` (\`git diff HEAD...${i.branch}\`). Squash-merge it for a clean history.
Record: \`${i.record}\`
`;
}
