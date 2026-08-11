export interface PlanStep {
  id: string;
  title: string;
  description: string;
  files?: string[];
  dependencies?: string[];
  acceptanceCriteria: string[];
}

export interface Plan {
  title: string;
  summary: string;
  requirements: string[];
  architecture?: string;
  steps: PlanStep[];
  risks: string[];
}

export type IssueSeverity = "critical" | "warning" | "suggestion";

export interface ReviewIssue {
  id: string;
  severity: IssueSeverity;
  description: string;
  location?: string;
  suggestion?: string;
}

export interface ReviewVerdict {
  approved: boolean;
  summary: string;
  issues: ReviewIssue[];
}

export type Changes =
  | { type: "git"; status: string; diff: string }
  | { type: "files"; files: string[] };

export interface PlanRound {
  round: number;
  plan: Plan | null;
  verdict: ReviewVerdict | null;
}

export interface ImplementRound {
  round: number;
  changes: Changes;
  verdict: ReviewVerdict | null;
}

export interface FinalReport {
  task: string;
  workingDirectory: string;
  finishedAt: string;
  planRounds: PlanRound[];
  finalPlan: Plan | null;
  planApproved: boolean;
  implementRounds: ImplementRound[];
  implementationApproved: boolean;
  finalChanges: Changes | null;
}

export const planSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "Short descriptive title of the plan" },
    summary: { type: "string", description: "One-paragraph summary of what will be built" },
    requirements: {
      type: "array",
      items: { type: "string" },
      description: "Functional and non-functional requirements derived from the task",
    },
    architecture: {
      type: "string",
      description: "High-level architecture, tech stack, and structural choices",
    },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Unique step id, e.g. S1, S2" },
          title: { type: "string", description: "Short step name" },
          description: {
            type: "string",
            description: "What to do in this step: components to build, files to create or modify",
          },
          files: {
            type: "array",
            items: { type: "string" },
            description: "Files this step creates or modifies (relative paths)",
          },
          dependencies: {
            type: "array",
            items: { type: "string" },
            description: "Step ids this step depends on",
          },
          acceptanceCriteria: {
            type: "array",
            items: { type: "string" },
            description: "Concrete, verifiable checks that prove this step is done",
          },
        },
        required: ["id", "title", "description", "acceptanceCriteria"],
      },
    },
    risks: {
      type: "array",
      items: { type: "string" },
      description: "Risks, unknowns, and open questions",
    },
  },
  required: ["title", "summary", "requirements", "steps", "risks"],
} as const;

export const reviewVerdictSchema = {
  type: "object",
  properties: {
    approved: {
      type: "boolean",
      description:
        "true only if the artifact fully satisfies all requirements with no critical or warning issues",
    },
    summary: { type: "string", description: "Short overall assessment" },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Unique issue id, e.g. I1, I2" },
          severity: {
            type: "string",
            enum: ["critical", "warning", "suggestion"],
          },
          description: { type: "string", description: "What is wrong" },
          location: {
            type: "string",
            description: "Optional file, step, or section the issue refers to",
          },
          suggestion: { type: "string", description: "Recommended fix" },
        },
        required: ["id", "severity", "description"],
      },
    },
  },
  required: ["approved", "summary", "issues"],
} as const;
