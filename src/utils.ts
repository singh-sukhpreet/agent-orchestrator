import { exec as execCb } from "node:child_process";
import { readdir, mkdir, writeFile, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import type { Changes, ReviewIssue } from "./types.js";

const exec = promisify(execCb);

export async function run(cmd: string, cwd: string): Promise<{ stdout: string; stderr: string }> {
  return exec(cmd, { cwd, maxBuffer: 64 * 1024 * 1024 });
}

export async function runOrNull(cmd: string, cwd: string): Promise<string> {
  try {
    const { stdout } = await exec(cmd, { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch {
    return "";
  }
}

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "artifacts",
  ".DS_Store",
]);

async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(relative(root, full));
    }
  }
  await walk(root);
  return out.sort();
}

export async function collectChanges(cwd: string): Promise<Changes> {
  const isRepo = (await runOrNull("git rev-parse --is-inside-work-tree", cwd)).trim() === "true";
  if (isRepo) {
    const status = await runOrNull("git status --short", cwd);
    const diff = [
      await runOrNull("git diff HEAD", cwd),
      await runOrNull("git diff --cached", cwd),
    ]
      .join("\n")
      .trim();
    return { type: "git", status, diff };
  }
  return { type: "files", files: await listFiles(cwd) };
}

export function formatChanges(changes: Changes, cwd: string): string {
  if (changes.type === "git") {
    return [
      `Working directory: ${cwd}`,
      "",
      "Git status:",
      changes.status || "(clean)",
      "",
      "Diff (git diff HEAD + staged):",
      changes.diff || "(no diff)",
    ].join("\n");
  }
  return [
    `Working directory: ${cwd}`,
    "",
    "Project files:",
    changes.files.length ? changes.files.join("\n") : "(no files found)",
  ].join("\n");
}

export function formatIssues(issues: ReviewIssue[]): string {
  if (!issues.length) return "No issues.";
  return issues
    .map(
      (i) =>
        `- [${i.severity.toUpperCase()}] ${i.id}${i.location ? ` (${i.location})` : ""}\n  ${i.description}${
          i.suggestion ? `\n  Suggested fix: ${i.suggestion}` : ""
        }`,
    )
    .join("\n");
}

export async function writeArtifact(dir: string, name: string, data: unknown): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, name);
  await writeFile(file, JSON.stringify(data, null, 2), "utf8");
  return file;
}

export async function readPromptFile(promptFile: string): Promise<string | null> {
  try {
    return await readFile(promptFile, "utf8");
  } catch {
    return null;
  }
}
