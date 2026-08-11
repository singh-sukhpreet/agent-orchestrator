import { createOpencode, createOpencodeClient } from "@opencode-ai/sdk";
import type {
  Plan,
  ReviewVerdict,
  Changes,
  PlanRound,
  ImplementRound,
  FinalReport,
} from "./types.js";
import type { OrchestratorConfig, AgentConfig } from "./config.js";
import {
  PLANNER_SYSTEM_PROMPT,
  PLAN_REVIEWER_SYSTEM_PROMPT,
  IMPLEMENTER_SYSTEM_PROMPT,
  CODE_REVIEWER_SYSTEM_PROMPT,
} from "./agents.js";
import {
  collectChanges,
  formatChanges,
  formatIssues,
  readPromptFile,
  writeArtifact,
} from "./utils.js";

export interface RunOptions {
  task: string;
  config: OrchestratorConfig;
  cwd: string;
  artifactsDir: string;
  serverUrl?: string;
  onLog?: (message: string) => void;
}

interface ModelRef {
  providerID: string;
  modelID: string;
}

function parseModel(model: string): ModelRef {
  const slash = model.indexOf("/");
  if (slash === -1) return { providerID: "opencode", modelID: model };
  return { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) };
}

type AnyClient = {
  session: {
    create: (args: unknown) => Promise<unknown>;
    prompt: (args: unknown) => Promise<unknown>;
    messages: (args: unknown) => Promise<unknown>;
  };
};

type MessageInfo = {
  id: string;
  role: string;
  finish?: string;
  error?: { name?: string; message?: string } | null;
};

type SessionMessage = {
  info: MessageInfo;
  parts: { type?: string; text?: string }[];
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * `session.prompt` enqueues the user message and returns immediately; the
 * assistant reply is produced asynchronously. Poll `session.messages` until a
 * NEW assistant message (created after `beforeId`) finishes, then return its
 * aggregated text.
 */
async function promptAndWait(
  client: AnyClient,
  sessionId: string,
  body: Record<string, unknown>,
  label: string,
  timeoutMs = 15 * 60_000,
): Promise<string> {
  const existing = (await client.session.messages({
    path: { id: sessionId },
    responseStyle: "data",
    throwOnError: true,
  })) as SessionMessage[];
  const beforeId = existing[existing.length - 1]?.info.id ?? null;

  await client.session.prompt({
    path: { id: sessionId },
    body,
    responseStyle: "data",
    throwOnError: true,
  });

  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const messages = (await client.session.messages({
      path: { id: sessionId },
      responseStyle: "data",
      throwOnError: true,
    })) as SessionMessage[];
    const last = messages[messages.length - 1];
    if (last && last.info.id !== beforeId && last.info.role === "assistant") {
      if (last.info.error) {
        throw new Error(
          `${label}: assistant message failed (${last.info.error.name ?? "error"}): ${
            last.info.error.message ?? "unknown"
          }`,
        );
      }
      if (last.info.finish) {
        return last.parts
          .filter((p) => p.type === "text" && p.text)
          .map((p) => p.text ?? "")
          .join("\n");
      }
    }
    await sleep(1500);
  }
  throw new Error(`${label}: timed out waiting for the assistant response`);
}

function extractJson(text: string): unknown | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through to brace extraction */
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      /* not recoverable */
    }
  }
  return undefined;
}

function isPlan(v: unknown): v is Plan {
  const p = v as Plan;
  return (
    typeof p?.title === "string" &&
    Array.isArray(p?.requirements) &&
    Array.isArray(p?.steps) &&
    Array.isArray(p?.risks)
  );
}

function isReviewVerdict(v: unknown): v is ReviewVerdict {
  const r = v as ReviewVerdict;
  return typeof r?.approved === "boolean" && Array.isArray(r?.issues);
}

async function openCodeClient(serverUrl?: string): Promise<{
  client: AnyClient;
  close: () => Promise<void>;
}> {
  if (serverUrl) {
    const client = createOpencodeClient({ baseUrl: serverUrl }) as unknown as AnyClient;
    return {
      client,
      close: async (): Promise<void> => {
        /* connecting to an existing server — nothing to shut down */
      },
    };
  }
  const opened = await createOpencode({ hostname: "127.0.0.1", port: 4096, timeout: 20000 });
  return { client: opened.client as unknown as AnyClient, close: async () => opened.server.close() };
}

async function resolveSystemPrompt(agent: AgentConfig, fallback: string): Promise<string> {
  if (agent.promptFile) {
    const custom = await readPromptFile(agent.promptFile);
    if (custom) return custom;
  }
  return fallback;
}

function modelBody(model: string | null): { model?: ModelRef } {
  return model ? { model: parseModel(model) } : {};
}

/**
 * Ask the model to return structured JSON in plain text and parse it.
 * Text-based (rather than tool-based structured output) so it works across
 * SDK versions and weaker/free models. Retries once on parse failure.
 */
async function promptStructured<T>(
  client: AnyClient,
  sessionId: string,
  system: string,
  text: string,
  validate: (v: unknown) => v is T,
  model: string | null,
  label: string,
): Promise<T> {
  let currentText = text;
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await promptAndWait(
      client,
      sessionId,
      {
        system,
        parts: [{ type: "text", text: currentText }],
        ...modelBody(model),
      },
      label,
    );
    const value = extractJson(raw);
    if (value !== undefined && validate(value)) return value;
    const reason =
      value === undefined
        ? "the response was not valid JSON"
        : "the JSON was missing required fields";
    currentText = `${text}\n\nYour previous response failed parsing: ${reason}. Respond again with ONLY a single JSON object matching the schema. Do not wrap it in markdown.`;
  }
  throw new Error(`${label}: failed to produce valid structured JSON after retries`);
}

export async function runOrchestration(opts: RunOptions): Promise<FinalReport> {
  const { task, cwd, config, artifactsDir, serverUrl, onLog } = opts;
  const log = (m: string) => {
    if (onLog) onLog(m);
  };

  const { client, close } = await openCodeClient(serverUrl);
  const newSession = async (title: string): Promise<string> => {
    const created = (await client.session.create({ body: { title } })) as {
      data?: { id: string };
      id?: string;
      response?: { id?: string };
    };
    return created.data?.id ?? created.id ?? created.response?.id ?? "";
  };

  const promptPlain = async (
    sessionId: string,
    system: string,
    text: string,
    model: string | null,
  ): Promise<string> => {
    return promptAndWait(
      client,
      sessionId,
      { system, parts: [{ type: "text", text }], ...modelBody(model) },
      "Implementer",
    );
  };

  try {
    log(`Target working directory: ${cwd}`);
    log(`Task: ${task}`);
    log("Phase A: planning + independent plan review");

    // ---------------------------------------------------------
    // Phase A — Plan, then loop: fresh reviewer -> feedback -> revise
    // ---------------------------------------------------------
    const plannerSession = await newSession("Planner");
    const plannerPrompt = await resolveSystemPrompt(config.planner, PLANNER_SYSTEM_PROMPT());
    const planReviewerPrompt = await resolveSystemPrompt(
      config.planReviewer,
      PLAN_REVIEWER_SYSTEM_PROMPT(),
    );

    log("[plan] Planner agent produces the initial plan...");
    let plan = (await promptStructured(
      client,
      plannerSession,
      plannerPrompt,
      `Working directory: ${cwd}\n\nTASK:\n${task}\n\nRespond with ONLY the Plan JSON object.`,
      isPlan,
      config.planner.model,
      "Planner",
    )) as Plan;

    const planRounds: PlanRound[] = [{ round: 0, plan, verdict: null }];
    await writeArtifact(artifactsDir, "plan-round-0.json", plan);

    let planApproved = false;
    for (let round = 1; round <= config.maxPlanIterations; round++) {
      log(`[plan] Round ${round}: independent reviewer evaluates the plan...`);
      const reviewerSession = await newSession(`Plan Reviewer (round ${round})`);
      const verdict = (await promptStructured(
        client,
        reviewerSession,
        planReviewerPrompt,
        `ORIGINAL TASK:\n${task}\n\nPLAN TO REVIEW (JSON):\n${JSON.stringify(plan, null, 2)}\n\nRespond with ONLY the ReviewVerdict JSON object.`,
        isReviewVerdict,
        config.planReviewer.model,
        `Plan Reviewer round ${round}`,
      )) as ReviewVerdict;

      planRounds.push({ round, plan, verdict });
      await writeArtifact(artifactsDir, `plan-review-round-${round}.json`, { verdict, plan });

      if (verdict.approved) {
        log(
          `[plan] Round ${round}: plan APPROVED (${verdict.issues.length} issue(s) noted, none blocking).`,
        );
        planApproved = true;
        break;
      }

      log(
        `[plan] Round ${round}: plan REJECTED — ${verdict.issues.length} issue(s). Feeding feedback to planner.`,
      );
      if (round === config.maxPlanIterations) break;

      log("[plan] Planner revises the plan...");
      plan = (await promptStructured(
        client,
        plannerSession,
        plannerPrompt,
        `An independent reviewer found the following issues in your plan. Revise the FULL plan.\n\nREVIEWER FEEDBACK:\n${formatIssues(verdict.issues)}\n\nRespond with ONLY the revised Plan JSON object.`,
        isPlan,
        config.planner.model,
        "Planner revision",
      )) as Plan;
      planRounds.push({ round, plan, verdict: null });
      await writeArtifact(artifactsDir, `plan-round-${round}.json`, plan);
    }

    log(
      planApproved
        ? "Phase A complete: plan approved."
        : `Phase A complete: plan NOT approved after ${config.maxPlanIterations} review iteration(s).`,
    );
    await writeArtifact(artifactsDir, "final-plan.json", plan);

    // ---------------------------------------------------------
    // Phase B — Implement, then loop: fresh code reviewer -> feedback -> fix
    // ---------------------------------------------------------
    log("Phase B: implementation + independent code review");

    const implementerSession = await newSession("Implementer");
    const implementerPrompt = await resolveSystemPrompt(
      config.implementer,
      IMPLEMENTER_SYSTEM_PROMPT(),
    );
    const codeReviewerPrompt = await resolveSystemPrompt(
      config.codeReviewer,
      CODE_REVIEWER_SYSTEM_PROMPT(),
    );

    log("[impl] Implementer agent builds the approved plan...");
    await promptPlain(
      implementerSession,
      implementerPrompt,
      `Working directory: ${cwd}\n\nAPPROVED PLAN:\n${JSON.stringify(plan, null, 2)}`,
      config.implementer.model,
    );

    let changes: Changes = await collectChanges(cwd);
    log(`[impl] Captured changes (${describeChanges(changes)})`);

    const implementRounds: ImplementRound[] = [];
    let implementationApproved = false;
    for (let round = 1; round <= config.maxImplementIterations; round++) {
      log(`[impl] Round ${round}: independent code reviewer evaluates the changes...`);
      const reviewerSession = await newSession(`Code Reviewer (round ${round})`);
      const verdict = (await promptStructured(
        client,
        reviewerSession,
        codeReviewerPrompt,
        `ORIGINAL TASK:\n${task}\n\nAPPROVED PLAN:\n${JSON.stringify(plan, null, 2)}\n\nCHANGES:\n${formatChanges(changes, cwd)}\n\nRespond with ONLY the ReviewVerdict JSON object.`,
        isReviewVerdict,
        config.codeReviewer.model,
        `Code Reviewer round ${round}`,
      )) as ReviewVerdict;

      implementRounds.push({ round, changes, verdict });
      await writeArtifact(artifactsDir, `impl-review-round-${round}.json`, { verdict, changes });

      if (verdict.approved) {
        log(
          `[impl] Round ${round}: implementation APPROVED (${verdict.issues.length} issue(s) noted, none blocking).`,
        );
        implementationApproved = true;
        break;
      }

      log(
        `[impl] Round ${round}: implementation REJECTED — ${verdict.issues.length} issue(s). Feeding feedback to implementer.`,
      );
      if (round === config.maxImplementIterations) break;

      log("[impl] Implementer fixes the reported issues...");
      await promptPlain(
        implementerSession,
        implementerPrompt,
        `An independent code reviewer found the following issues in the current implementation. Fix them.\n\nREVIEWER FEEDBACK:\n${formatIssues(verdict.issues)}`,
        config.implementer.model,
      );
      changes = await collectChanges(cwd);
      log(`[impl] Captured updated changes (${describeChanges(changes)})`);
    }

    log(
      implementationApproved
        ? "Phase B complete: implementation approved."
        : `Phase B complete: implementation NOT approved after ${config.maxImplementIterations} review iteration(s).`,
    );

    const report: FinalReport = {
      task,
      workingDirectory: cwd,
      finishedAt: new Date().toISOString(),
      planRounds,
      finalPlan: plan,
      planApproved,
      implementRounds,
      implementationApproved,
      finalChanges: changes,
    };
    await writeArtifact(artifactsDir, "final-report.json", report);
    log(`Artifacts written to: ${artifactsDir}`);
    return report;
  } finally {
    await close();
  }
}

function describeChanges(changes: Changes): string {
  if (changes.type === "git") {
    const lines = changes.status.trim().split("\n").filter(Boolean);
    return `${lines.length} changed file(s)`;
  }
  return `${changes.files.length} file(s)`;
}
