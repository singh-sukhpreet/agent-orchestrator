#!/usr/bin/env node
import { parseArgs } from "node:util";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { runOrchestration } from "./orchestrator.js";

const USAGE = `Multi-agent orchestrator for coding tasks.

Usage:
  npx tsx src/index.ts "<task description>" [options]

Options:
  -c, --config <path>            Path to agent config JSON (default: ./config/agents.json)
  -a, --artifacts <dir>          Artifacts output directory (default: ./artifacts)
      --max-plan-iterations <n>  Max plan review iterations (default: from config)
      --max-impl-iterations <n>  Max code review iterations (default: from config)
  -m, --model <provider/model>   Override model for ALL agents (e.g. opencode/deepseek-v4-flash-free)
      --server-url <url>         Connect to a running opencode server instead of spawning one
  -h, --help                     Show this help

Examples:
  npx tsx src/index.ts "Build a REST API for a todo app in Node.js"
  npx tsx src/index.ts "Create a static landing page" --model opencode/big-pickle
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: {
      config: { type: "string", short: "c" },
      artifacts: { type: "string", short: "a" },
      "max-plan-iterations": { type: "string" },
      "max-impl-iterations": { type: "string" },
      model: { type: "string", short: "m" },
      "server-url": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }

  const task = positionals.join(" ").trim();
  if (!task) {
    console.error("Missing task. Provide a task description as the first argument.\n");
    console.error(USAGE);
    process.exit(1);
  }

  const cwd = process.cwd();
  const config = await loadConfig(values.config);

  if (values["max-plan-iterations"]) {
    config.maxPlanIterations = Number(values["max-plan-iterations"]);
  }
  if (values["max-impl-iterations"]) {
    config.maxImplementIterations = Number(values["max-impl-iterations"]);
  }
  if (values.model) {
    config.planner.model = values.model;
    config.planReviewer.model = values.model;
    config.implementer.model = values.model;
    config.codeReviewer.model = values.model;
  }

  const artifactsDir = values.artifacts ? join(cwd, values.artifacts) : join(cwd, "artifacts");

  console.log("=".repeat(64));
  console.log("  agent-orchestrator");
  console.log("=".repeat(64));

  const report = await runOrchestration({
    task,
    config,
    cwd,
    artifactsDir,
    serverUrl: values["server-url"],
    onLog: (m) => console.log(`  ${m}`),
  });

  console.log("-".repeat(64));
  console.log("  Summary");
  console.log("-".repeat(64));
  console.log(`  Plan approved:            ${report.planApproved ? "yes" : "no"}`);
  console.log(`  Implementation approved:  ${report.implementationApproved ? "yes" : "no"}`);
  console.log(`  Plan review rounds:       ${report.planRounds.length - 1}`);
  console.log(`  Code review rounds:       ${report.implementRounds.length}`);
  console.log(`  Artifacts:                ${artifactsDir}`);
  console.log("-".repeat(64));
}

main().catch((err) => {
  console.error("\nOrchestration failed:");
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
