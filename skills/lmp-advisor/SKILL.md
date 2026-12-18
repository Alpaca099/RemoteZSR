---
name: lmp-advisor
description: 外脑顾问模式：新开一个独立只读子代理（优先不同模型）审阅当前问题或代码，给出第二意见而不修改任何文件。适用于方案评估、代码审查、交叉核验（advisor / second opinion）。
user-invocable: true
argument-hint: "[--profile <配置名>] <问题或主题>"
---

# LMP Advisor（外脑顾问模式）

Spin up a single independent read-only advisor agent. It reviews your situation and returns a judgment; you decide what to do — the advisor never edits files.

Use the user's request and current conversation as input, including any arguments supplied with the skill invocation. Optional syntax: `[--profile <name>] <question or topic>`.

## Prerequisites

Read the **lmp** skill. Call `list_profiles` before choosing the advisor. Do not create the advisor until you have read the configured profiles and their `notes`.

## Picking the advisor

1. **User named a profile** (`--profile UI Work`) → select it by name.
2. **Otherwise** choose the profile whose `notes` best fit the question (design and approach, audit and review, or research and root-cause analysis).
3. **Contrast helps.** When several profiles fit, prefer a different provider/model family from your own so the second opinion is genuinely fresh.

Materialize the selected profile into `create_agent` as described by the **lmp** skill. If no profile fits, use LMP's provider discovery fallback (`list_providers` / `list_models`).

## The briefing

The advisor has zero context. Make it self-contained:

- The question, sharply.
- What you've considered and what you've ruled out.
- Relevant files by path (don't paste full files — let the advisor read them).
- Explicit ask: "Give me a recommendation with clear reasoning."

End with the no-edits suffix:

```
This is analysis only. Do NOT edit, create, or delete any files. Do NOT write code.
```

## Forwarded skills

If the user's request contains another skill reference, such as `/review`, `/skill:review`, or `$review`, the user is asking the advisor to run that skill against the current task. Examples:

- `/lmp-advisor /review` → advisor runs `/review` on the current diff.
- `/lmp-advisor $diagnose this build failure` → advisor invokes `/diagnose`.

Parse the forwarded skill name from the user's request (`/<name>`, `/skill:<name>`, or `$<name>`), excluding this skill's own invocation. In the briefing, tell the advisor explicitly:

```
Invoke the `<name>` skill against this task. Load it via the Skill tool before doing anything else.
```

Pass through any remaining arguments after the skill name as the skill's own input. The advisor — not you — runs the skill; you remain the orchestrator.

## Launch and synthesize

Create the advisor agent via `create_agent` with an `[Advisor] <topic>` title and the briefing as `initialPrompt`. Wait for the finish notification, read its response, and synthesize the advisor's verdict plus your own recommendation for the user.

## Persistent advisor

If the user wants ongoing input ("keep this advisor for the next few decisions"), don't archive it after the first reply. Send follow-ups via `send_agent_prompt` when you need another take, and archive it when the user says they're done or the topic shifts.
