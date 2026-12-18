---
name: lmp-handoff
description: 任务交接模式：将当前任务的完整上下文、已完成进度、踩过的坑、约束和验收标准打包成简报，交给全新子代理（可选独立 Git Worktree）无缝接手继续推进。
user-invocable: true
---

# LMP Handoff（任务交接模式）

Transfer the current task — context, decisions, failed attempts, constraints — to a fresh agent. The receiving agent starts with **zero context**, so the handoff prompt must be a self-contained briefing.

Use the user's request and current conversation as input, including any arguments supplied with the skill invocation.

## Prerequisites

Read the **lmp** skill. Call `list_profiles` before choosing the receiving agent. Do not create it until you have read the configured profiles and their `notes`.

## Parsing arguments

1. **Agent profile** — explicit profile name first; otherwise choose the profile whose `notes` best match the work. Materialize it into `create_agent` as described by the **lmp** skill. If no profile fits, use LMP's provider discovery fallback.
2. **Isolation** — if the user mentions "worktree" / "新分支" / "隔离分支" → create a workspace with `isolation: "worktree"`, using a short branch name derived from the task.
3. **Task description** — anything else the user said.

## The handoff prompt

The receiving agent has zero context. Include:

```
## Task
[Imperative description.]

## Context
[Why this task exists, required context.]

## Relevant files
- `path/to/file.ts` — [what it is and why it matters]

## Current state
[What's done, what works, what doesn't.]

## What was tried
- [Approach] — [why it failed or was abandoned]

## Decisions
- [Decision — rationale]

## Acceptance criteria
- [ ] [Criterion]

## Constraints
- [Must-not / must-preserve]
```

**Preserve task semantics.** Investigate-only → "DO NOT edit files." Fix → "implement the fix." Refactor → "refactor, not rewrite." Carry the user's exact intent.

## Launch

Prepare the handoff in a dedicated workspace when requested:

1. Select the current workspace or call `create_workspace` with the requested isolation.
2. Call `create_agent` with a `[Handoff] <task>` title, the briefing as `initialPrompt`, and the selected `workspaceId` when explicit placement is needed.
3. Return the created agent and workspace info to the user, explaining that it remains in the subagents track until detached manually.

Do not wait or poll for the receiving agent to finish.
