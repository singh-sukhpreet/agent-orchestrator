import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface AgentConfig {
  /** Provider/model id, e.g. "opencode/deepseek-v4-flash-free". null = opencode default. */
  model: string | null;
  /** Optional path to a file containing a custom system prompt for this agent. */
  promptFile: string | null;
}

export interface OrchestratorConfig {
  maxPlanIterations: number;
  maxImplementIterations: number;
  planner: AgentConfig;
  planReviewer: AgentConfig;
  implementer: AgentConfig;
  codeReviewer: AgentConfig;
}

export const DEFAULT_CONFIG: OrchestratorConfig = {
  maxPlanIterations: 5,
  maxImplementIterations: 5,
  planner: { model: null, promptFile: null },
  planReviewer: { model: null, promptFile: null },
  implementer: { model: null, promptFile: null },
  codeReviewer: { model: null, promptFile: null },
};

const AGENT_KEYS = ["planner", "planReviewer", "implementer", "codeReviewer"] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function mergeAgentConfig(base: AgentConfig, raw: unknown): AgentConfig {
  if (!isRecord(raw)) return { ...base };
  return {
    model: typeof raw.model === "string" ? raw.model : base.model,
    promptFile: typeof raw.promptFile === "string" ? raw.promptFile : base.promptFile,
  };
}

export function mergeConfig(base: OrchestratorConfig, raw: unknown): OrchestratorConfig {
  if (!isRecord(raw)) return base;
  const merged: OrchestratorConfig = { ...base };
  if (typeof raw.maxPlanIterations === "number") merged.maxPlanIterations = raw.maxPlanIterations;
  if (typeof raw.maxImplementIterations === "number") {
    merged.maxImplementIterations = raw.maxImplementIterations;
  }
  for (const key of AGENT_KEYS) {
    merged[key] = mergeAgentConfig(base[key], raw[key]);
  }
  return merged;
}

/** Default config file shipped next to the project. */
export const DEFAULT_CONFIG_PATH = fileURLToPath(new URL("../config/agents.json", import.meta.url));

export async function loadConfig(configPath?: string): Promise<OrchestratorConfig> {
  const path = configPath ?? DEFAULT_CONFIG_PATH;
  let merged: OrchestratorConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as OrchestratorConfig;
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    merged = mergeConfig(merged, raw);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code !== "ENOENT") {
      throw new Error(`Failed to load config file "${path}": ${e.message}`);
    }
  }
  return merged;
}
