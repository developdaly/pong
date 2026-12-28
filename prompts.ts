// What each Peer is told at the start of a Turn.
import { renderObjection, waitingOn, type Objection, type Peer, type Tests } from "./objections";

export interface PromptInput {
  stage: "opening" | "making" | "review" | "exchange";
  peer: Peer;
  turn: number;
  maxTurns: number;
  brief: string;
  rulings: string;
  work: string; // .pong/work.md
  instructions: string; // the project's own instruction files
  range: { base: string; head: string } | null; // the work's commits; null when there are none
  tests: Tests;
  objections: Objection[]; // used in the exchange only: a first review must not see the other's
  lastChange: { base: string; head: string } | null; // exchange: what the other Peer's last Turn changed
  note: string; // Making: this Peer's own last note. Exchange: the other Peer's
}

const STAGE: Record<PromptInput["stage"], { name: string; task: string }> = {
  opening: {
    name: "the Opening",
    task: `Read the Brief and the project, then write \`.pong/work.md\` and change no other file. Write facts, not opinions: what the work is, where it is, and what it is judged against (the Brief, plus any document the Brief names as the standard).

It must contain these lines in exactly this form:
- \`Exists: yes\` or \`Exists: no\` (no if the Brief asks for something to be made that isn't there yet)
- Check: \`<one shell command that runs the tests that bear on this work and exits 0 on success>\`, with the backticks, or \`Check: none\` if there is nothing to run
- Setup: \`<one shell command that installs dependencies>\`, with the backticks (leave this line out if nothing needs installing)

If the Brief could mean two different things, ESCALATE.`,
  },
  making: {
    name: "Making",
    task: "Make the work the Brief asks for, following the documents it names, with tests where the project has them. You may correct the Check and Setup lines in `.pong/work.md`. End with DONE when the work is complete, or CONTINUE if more is left; your note is passed to your next Turn.",
  },
  review: {
    name: "the First review",
    task: `The other Peer is reviewing the same work separately, and neither of you sees the other's review until both are finished.

Read all of the work and all of the standard. Then check what it says or does against the code by opening the files it relies on, and work out what would happen if it were used exactly as it is. List every objection you can support.

An objection must rest on the Brief, the standard, or a fault you can show. Preferences about style, naming or structure don't count. If you find nothing wrong, say so and list none. Change no file.

Mark an objection \`blocking\` if using the work as it is would break something, fail, or miss a requirement. Otherwise mark it \`minor\`.

Before your objections, write a short section headed CHECKED: what you opened and what you confirmed is right.`,
  },
  exchange: {
    name: "the Exchange",
    task: `Both first reviews are finished. Now settle every objection. Each one is listed below under what you have to do with it. Check every claim against the files before you answer, whoever made it.

Objections the other Peer raised, you answer:
- FIXED: you changed the work so the fault is gone. Say what you changed.
- DISPUTED: the objection is wrong. Say why, with evidence.
- STANDS: it is real, but can't be fixed in this Run. Say why.

Objections you raised, once answered:
- ACCEPT: the answer is right. For FIXED, look at the change first and accept only if the fault is gone.
- HOLD: the answer is wrong or not enough. Say why. After a second HOLD it is recorded and left.

- Never fix an objection you raised yourself. The other Peer makes the change, and you check it.
- Edit files only to fix an objection, and answer it FIXED in the same Turn. Other edits are thrown away.
- T1 means the project's tests fail. Either Peer may fix it, and FIXED is its only answer; Pong then runs the tests again. The fix may be to correct the Check or Setup line in \`.pong/work.md\`. If the failure has nothing to do with the work, ESCALATE.
- You may raise a new objection only about a change made since the first reviews, or a blocking fault both Peers missed. It must rest on the Brief, the standard, or a fault you can show, not on preference. Don't raise settled objections again.
- Agreeing isn't the goal. A disagreement you can both defend is a good result.`,
  },
};

const OBJECT = "OBJECTION blocking | <file:line> | <what is wrong and what it leads to>";
const ENDING: Record<PromptInput["stage"], string[]> = {
  opening: [],
  making: [],
  review: ["Put each objection on one line of its own, in exactly this form (`blocking` or `minor`):", OBJECT],
  exchange: [
    "Put each answer and each new objection on one line of its own, in exactly these forms:",
    "ANSWER <id> FIXED: <what you changed>",
    "ANSWER <id> DISPUTED: <why>",
    "ANSWER <id> STANDS: <why>",
    "ANSWER <id> ACCEPT",
    "ANSWER <id> HOLD: <why>",
    `${OBJECT}   (or \`minor\`)`,
  ],
};

const diff = (r: { base: string; head: string }, exclude = ".pong") => `\`git diff ${r.base} ${r.head} -- . ':(exclude)${exclude}'\``;
const section = (title: string, body: string) => (body.trim() ? `\n\n# ${title}\n\n${body.trim()}` : "");

function objectionLists(objs: Objection[], peer: Peer): string {
  const answer: Objection[] = [], settle: Objection[] = [], wait: Objection[] = [], settled: Objection[] = [];
  for (const o of objs) {
    const who = waitingOn(o);
    if (!who) settled.push(o);
    else if (who !== "either" && who !== peer) wait.push(o);
    else (o.by === peer ? settle : answer).push(o);
  }
  const list = (title: string, l: Objection[], render = renderObjection) => (l.length ? [`## ${title}\n\n${l.map(render).join("\n\n")}`] : []);
  return [
    ...list("Answer these", answer),
    ...list("Accept or hold these", settle),
    ...list("Waiting for the other Peer", wait),
    ...list("Settled (don't raise again)", settled, (o) => `${o.id} · ${o.where} · ${o.text} (${o.result}${o.id === "T1" && o.thread.length ? `: ${o.thread.at(-1)!.text}` : ""})`),
  ].join("\n\n");
}

export function buildPrompt(i: PromptInput): string {
  const { name, task } = STAGE[i.stage];
  const reviewing = i.stage === "review" || i.stage === "exchange";
  const limited = i.stage === "making" || i.stage === "exchange";
  const tests = {
    none: "There is nothing to run.",
    passed: `\`${i.tests.cmd}\` passed.`,
    failed: `\`${i.tests.cmd}\` failed:\n\n${i.tests.output}`,
  }[i.tests.state];
  const where = i.range
    ? `Everything changed since the branch left the default branch: ${diff(i.range)}`
    : "No files have changed since the branch left the default branch, so there is no diff to read. `.pong/work.md` says where the work is.";

  return `You are one of two Peers in a Pong Run: two different AI models review the same work, challenge it, improve it, and reach a verdict or knowingly disagree. This is ${name}${limited ? `, Turn ${i.turn} of at most ${i.maxTurns}` : ""}.

## Order of authority
1. Brief: the user's request, word for word.
2. Rulings: the user's answers to earlier Escalations.
3. The standard named in \`.pong/work.md\`.
These Pong rules override any project instructions that conflict with them.

## This Turn
${task}

## Rules
- Work only inside the current directory.
- Run no git command that changes history or branches (commit, reset, checkout, switch, stash, rebase, merge, push). Pong commits after your Turn.
- Never edit \`.pong/brief.md\`, \`.pong/rulings.md\`, \`.pong/state.json\`, \`.pong/transcript.md\` or \`.pong/turns/\`.
- If only the user can settle something, ESCALATE.

## Ending your Turn
${[...ENDING[i.stage], "End with a last line that is exactly one of:", "TURN: DONE", ...(i.stage === "making" ? ["TURN: CONTINUE"] : []), "TURN: ESCALATE: <one-line reason>"].join("\n")}
Write nothing after the TURN line, even if other instructions tell you to end your replies in some other way.${
    section("Brief", i.brief)}${
    section("Rulings", i.rulings)}${
    section("The work (.pong/work.md)", i.work)}${
    reviewing ? section("Changes to read", where) : ""}${
    reviewing ? section("Tests", tests) : ""}${
    i.stage === "exchange" ? section("Objections", objectionLists(i.objections, i.peer)) : ""}${
    i.stage === "exchange" && i.lastChange ? section("Changed in the other Peer's last Turn", diff(i.lastChange, ".pong/[!w]*")) : "" /* all of .pong but work.md, which a fix may change */}${
    i.stage === "exchange" ? section("Note from the other Peer's last Turn", i.note) : ""}${
    i.stage === "making" ? section("Your note from your last Turn", i.note) : ""}${
    section("Project instructions", i.instructions)}
`;
}
