---
name: lmp-committee
description: 专家委员会模式：并行启动两个不同高推理子代理独立做根因分析并互相辩论收敛，最终给出共识方案（只分析不改代码）。适合疑难 Bug、卡壳或复杂架构决策。
user-invocable: true
---

# LMP Committee（专家委员会模式）

Two agents from contrasting profiles, fresh context, planning and analyzing a solution in parallel.

Use the user's request and current conversation as input, including any arguments supplied with the skill invocation.

## Prerequisites

Read the **lmp** skill. Call `list_profiles` before choosing committee members. Do not create committee agents until you have read the configured profiles and their `notes`.

Contrast is the point of a committee, so pick profiles from different provider/model families when possible. Materialize each profile into `create_agent`.

## Composition

Two members with different reasoning styles, selected from configured Agent profiles:

- one whose notes fit planning, research, or root-cause analysis
- one contrasting high-reasoning profile from another provider family

If the user names profiles, use those. If fewer than two suitable profiles are configured, use LMP's provider discovery fallback for the missing member and tell the user. Override the selection only when the user explicitly asks for different members.

## Hard rules

- **No edits.** Every prompt to a committee member ends with the no-edits suffix:

  ```
  This is analysis only. Do NOT edit, create, or delete any files. Do NOT write code.
  ```

- **Trust the finish notification.** Do not poll, send hurry-ups, or interrupt. Deep reasoning can take several minutes; go idle and let LMP notify you when both complete.

## Workflow

1. Write a clear, problem-level prompt with relevant file paths.
2. Create both agents in parallel via `create_agent` with `[Committee] <task>` titles and the same prompt.
3. Wait for both responses.
4. Resolve disagreements by passing each member's key arguments to the other via `send_agent_prompt`.
5. Iterate until they converge on a plan.

Share the consensus with the user, summarizing where the agents diverged and how they resolved it.
