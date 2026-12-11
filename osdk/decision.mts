// Who decides what, as a DMN decision table (AWAI-4411): the owner asked on 2026-12-11 that basic confirmations be decided by
// this table and not by asking. Hit policy FIRST: the first rule whose every condition holds. Anything else goes to the owner.
// The table never stands in for an approval: "ask-owner" means wait for one.
// The agent's own judgement counts too (asked the same day): it may turn a thing down, and settle a design choice that can be
// undone. It never outweighs a rule that sends something to the owner, and the ledger wants its reason.
export type Outcome = "proceed" | "do-not-adopt" | "ask-owner";

export interface DecisionInput {
  readonly kind: string;
  readonly userData: "untouched" | "touched"; // the owner's own data, keys or running services
  readonly reversible: "yes" | "no";
  readonly tests: "pass" | "fail" | "unknown";
  readonly olderProgramsRead: "yes" | "no" | "not-applicable"; // what the new program writes
  readonly agent?: "adopt" | "reject"; // the agent's judgement, if it has made one
  readonly worse: "no" | "yes" | "unknown"; // any measured step more than 5% slower or larger than before
}

export const CONFIRMATION = {
  name: "Confirmation",
  hitPolicy: "FIRST",
  rules: [
    {
      id: "owner-only", then: "ask-owner",
      when: { kind: ["production-switch", "data-migration", "signing", "finder-registration", "delete-user-data", "download", "send-or-publish-elsewhere", "account-or-security", "decision-table-change"] },
    },
    { id: "owners-data", then: "ask-owner", when: { userData: ["touched"] } },
    { id: "cannot-be-undone", then: "ask-owner", when: { reversible: ["no"] } },
    { id: "agent-turns-down", then: "do-not-adopt", when: { agent: ["reject"] } },
    { id: "older-programs-cannot-read", then: "ask-owner", when: { olderProgramsRead: ["no"] } },
    { id: "tests", then: "do-not-adopt", when: { tests: ["fail", "unknown"] } },
    { id: "worse", then: "do-not-adopt", when: { worse: ["yes", "unknown"] } },
    { id: "agent-adopts", then: "proceed", when: { kind: ["design-choice"], userData: ["untouched"], reversible: ["yes"], tests: ["pass"], olderProgramsRead: ["yes", "not-applicable"], worse: ["no"], agent: ["adopt"] } },
    { id: "basic", then: "proceed", when: { kind: ["code-change", "measurement", "document", "merge-own-pull-request"], userData: ["untouched"], reversible: ["yes"], tests: ["pass"], olderProgramsRead: ["yes", "not-applicable"], worse: ["no"] } },
  ],
} as const satisfies {
  name: string;
  hitPolicy: "FIRST";
  rules: readonly { id: string; then: Outcome; when: { readonly [K in keyof DecisionInput]?: readonly DecisionInput[K][] } }[];
};

export function decide(input: DecisionInput): { readonly rule: string; readonly outcome: Outcome } {
  for (const { id, then, when } of CONFIRMATION.rules) {
    if (Object.entries(when).every(([key, values]) => (values as readonly string[]).includes(input[key as keyof DecisionInput] as string))) return { rule: id, outcome: then };
  }
  return { rule: "default", outcome: "ask-owner" };
}
