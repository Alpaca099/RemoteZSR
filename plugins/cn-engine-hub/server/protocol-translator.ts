import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { StoredModelRoute } from "./store.js";

// ---------------------------------------------------------------------------
// 1. Model Mapping Resolver (cc-switch tier + wildcard rules + per-chat pin)
// ---------------------------------------------------------------------------

function matchWildcard(pattern: string, value: string): boolean {
  const cleanPattern = pattern.trim().toLowerCase();
  const cleanValue = value.trim().toLowerCase();
  if (!cleanPattern) return false;
  if (cleanPattern === "*") return true;
  const escaped = cleanPattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(cleanValue);
}

export function resolveMappedModel(input: {
  requestedModel: string;
  route: StoredModelRoute;
  pinnedModel?: string | null;
  isFailover: boolean;
  isProtocolTranslated: boolean;
}): string {
  const { requestedModel, route, pinnedModel, isFailover, isProtocolTranslated } = input;
  const req = requestedModel.trim();
  const lowerReq = req.toLowerCase();

  // If user pinned a concrete model for this conversation on the primary route:
  // still honor explicit haiku tier mapping for fast background helper calls (like Claude Code titles).
  if (pinnedModel && !isFailover) {
    if (lowerReq.includes("haiku") && route.tierMapping.haiku.trim()) {
      return route.tierMapping.haiku.trim();
    }
    return pinnedModel;
  }

  // 1. Explicit wildcard rules (evaluated top-to-bottom)
  if (req) {
    for (const rule of route.modelMappings) {
      if (matchWildcard(rule.sourcePattern, req)) {
        return rule.targetModel;
      }
    }
  }

  // 2. Built-in Opus / Sonnet / Haiku tier mapping (essential for Claude Code!)
  if (lowerReq.includes("opus") && route.tierMapping.opus.trim()) {
    return route.tierMapping.opus.trim();
  }
  if (lowerReq.includes("haiku") && route.tierMapping.haiku.trim()) {
    return route.tierMapping.haiku.trim();
  }
  if (lowerReq.includes("sonnet") && route.tierMapping.sonnet.trim()) {
    return route.tierMapping.sonnet.trim();
  }

  // 3. If caller explicitly requested one of this route's declared models, preserve it
  if (req && !isFailover && route.models.includes(req)) {
    return req;
  }

  // 4. Fallback to route default model when rewriting, failing over, translating protocol, or missing
  if (
    route.forceModelRewrite ||
    isFailover ||
    isProtocolTranslated ||
    !req ||
    req === "auto" ||
    req === "default"
  ) {
    return route.model;
  }

  return req;
}

// ---------------------------------------------------------------------------
// 2. Anthropic Messages -> OpenAI Chat Completions (Request + Response + SSE)
// ---------------------------------------------------------------------------

type AnyRecord = Record<string, unknown>;

function extractTextFromAnthropicContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (block && typeof block === "object" && (block as AnyRecord).type === "text") {
        return String((block as AnyRecord).text ?? "");
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export function anthropicToOpenAiRequest(anthropicBody: AnyRecord, targetModel: string): AnyRecord {
  const outMessages: AnyRecord[] = [];

  if (anthropicBody.system) {
    const sysText = extractTextFromAnthropicContent(anthropicBody.system);
    if (sysText) {
      outMessages.push({ role: "system", content: sysText });
    }
  }

  const inMessages = Array.isArray(anthropicBody.messages) ? anthropicBody.messages : [];
  for (const rawMsg of inMessages) {
    if (!rawMsg || typeof rawMsg !== "object") continue;
    const msg = rawMsg as AnyRecord;
    const role = msg.role === "assistant" ? "assistant" : "user";
    const content = msg.content;

    if (typeof content === "string") {
      outMessages.push({ role, content });
      continue;
    }

    if (!Array.isArray(content)) {
      outMessages.push({ role, content: "" });
      continue;
    }

    if (role === "assistant") {
      const textParts: string[] = [];
      const toolCalls: AnyRecord[] = [];
      for (const rawBlock of content) {
        if (!rawBlock || typeof rawBlock !== "object") continue;
        const block = rawBlock as AnyRecord;
        if (block.type === "text" && typeof block.text === "string") {
          textParts.push(block.text);
        } else if (block.type === "tool_use") {
          toolCalls.push({
            id: String(block.id ?? `call_${randomUUID().slice(0, 8)}`),
            type: "function",
            function: {
              name: String(block.name ?? "tool"),
              arguments: JSON.stringify(block.input ?? {}),
            },
          });
        }
      }
      const assistantMsg: AnyRecord = {
        role: "assistant",
        content: textParts.length > 0 ? textParts.join("\n") : null,
      };
      if (toolCalls.length > 0) {
        assistantMsg.tool_calls = toolCalls;
      }
      outMessages.push(assistantMsg);
    } else {
      // User messages may interleave tool_result blocks and text/image blocks.
      const userParts: AnyRecord[] = [];
      const flushUser = () => {
        if (userParts.length === 0) return;
        const allText = userParts.every((p) => p.type === "text");
        if (allText) {
          outMessages.push({
            role: "user",
            content: userParts.map((p) => String(p.text ?? "")).join("\n"),
          });
        } else {
          outMessages.push({ role: "user", content: [...userParts] });
        }
        userParts.length = 0;
      };

      for (const rawBlock of content) {
        if (!rawBlock || typeof rawBlock !== "object") continue;
        const block = rawBlock as AnyRecord;
        if (block.type === "tool_result") {
          flushUser();
          outMessages.push({
            role: "tool",
            tool_call_id: String(block.tool_use_id ?? ""),
            content: extractTextFromAnthropicContent(block.content),
          });
        } else if (block.type === "text" && typeof block.text === "string") {
          userParts.push({ type: "text", text: block.text });
        } else if (block.type === "image" && block.source && typeof block.source === "object") {
          const src = block.source as AnyRecord;
          if (src.type === "base64" && typeof src.data === "string") {
            const mediaType = typeof src.media_type === "string" ? src.media_type : "image/png";
            userParts.push({
              type: "image_url",
              image_url: { url: `data:${mediaType};base64,${src.data}` },
            });
          } else if (src.type === "url" && typeof src.url === "string") {
            userParts.push({
              type: "image_url",
              image_url: { url: src.url },
            });
          }
        }
      }
      flushUser();
    }
  }

  const out: AnyRecord = {
    model: targetModel,
    messages: outMessages,
    stream: Boolean(anthropicBody.stream),
  };

  if (typeof anthropicBody.max_tokens === "number") {
    out.max_tokens = anthropicBody.max_tokens;
  }
  if (typeof anthropicBody.temperature === "number") {
    out.temperature = anthropicBody.temperature;
  }
  if (typeof anthropicBody.top_p === "number") {
    out.top_p = anthropicBody.top_p;
  }
  if (Array.isArray(anthropicBody.stop_sequences) && anthropicBody.stop_sequences.length > 0) {
    out.stop = anthropicBody.stop_sequences;
  }
  if (out.stream) {
    out.stream_options = { include_usage: true };
  }

  if (Array.isArray(anthropicBody.tools) && anthropicBody.tools.length > 0) {
    out.tools = anthropicBody.tools
      .filter((t): t is AnyRecord => Boolean(t && typeof t === "object"))
      .map((tool) => ({
        type: "function",
        function: {
          name: String(tool.name ?? "tool"),
          ...(typeof tool.description === "string" ? { description: tool.description } : {}),
          parameters:
            tool.input_schema && typeof tool.input_schema === "object"
              ? tool.input_schema
              : { type: "object", properties: {} },
        },
      }));
  }

  if (anthropicBody.tool_choice && typeof anthropicBody.tool_choice === "object") {
    const tc = anthropicBody.tool_choice as AnyRecord;
    if (tc.type === "auto") out.tool_choice = "auto";
    else if (tc.type === "any") out.tool_choice = "required";
    else if (tc.type === "none") out.tool_choice = "none";
    else if (tc.type === "tool" && typeof tc.name === "string") {
      out.tool_choice = { type: "function", function: { name: tc.name } };
    }
  }

  return out;
}

function mapOpenAiFinishReasonToAnthropic(reason: unknown): string {
  if (reason === "tool_calls" || reason === "function_call") return "tool_use";
  if (reason === "length") return "max_tokens";
  return "end_turn";
}

export function openAiToAnthropicResponse(openAiJson: AnyRecord, displayModel: string): AnyRecord {
  const choices = Array.isArray(openAiJson.choices) ? openAiJson.choices : [];
  const first = (choices[0] ?? {}) as AnyRecord;
  const msg = (first.message ?? {}) as AnyRecord;
  const contentBlocks: AnyRecord[] = [];

  if (typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0) {
    contentBlocks.push({ type: "thinking", thinking: msg.reasoning_content });
  }
  if (typeof msg.content === "string" && msg.content.length > 0) {
    contentBlocks.push({ type: "text", text: msg.content });
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const rawTc of msg.tool_calls) {
      if (!rawTc || typeof rawTc !== "object") continue;
      const tc = rawTc as AnyRecord;
      const fn = (tc.function ?? {}) as AnyRecord;
      let parsedInput: Record<string, unknown> = {};
      if (typeof fn.arguments === "string" && fn.arguments.trim()) {
        try {
          parsedInput = JSON.parse(fn.arguments) as Record<string, unknown>;
        } catch {
          parsedInput = { raw: fn.arguments };
        }
      }
      contentBlocks.push({
        type: "tool_use",
        id: String(tc.id ?? `toolu_${randomUUID().slice(0, 12)}`),
        name: String(fn.name ?? "tool"),
        input: parsedInput,
      });
    }
  }
  if (contentBlocks.length === 0) {
    contentBlocks.push({ type: "text", text: "" });
  }

  const usage = (openAiJson.usage ?? {}) as AnyRecord;
  return {
    id: typeof openAiJson.id === "string" ? openAiJson.id : `msg_${randomUUID().slice(0, 16)}`,
    type: "message",
    role: "assistant",
    model: displayModel,
    content: contentBlocks,
    stop_reason: mapOpenAiFinishReasonToAnthropic(first.finish_reason),
    stop_sequence: null,
    usage: {
      input_tokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
      output_tokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
    },
  };
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function pipeOpenAiSseToAnthropicSse(
  upstreamBody: ReadableStream<Uint8Array>,
  res: ServerResponse,
  displayModel: string,
): Promise<void> {
  const msgId = `msg_${randomUUID().slice(0, 16)}`;
  writeSseEvent(res, "message_start", {
    type: "message_start",
    message: {
      id: msgId,
      type: "message",
      role: "assistant",
      model: displayModel,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });

  let nextBlockIndex = 0;
  let activeThinkingIdx: number | null = null;
  let activeTextIdx: number | null = null;
  const toolBlocks = new Map<number, number>();
  let stopReason = "end_turn";
  let inputTokens = 0;
  let outputTokens = 0;

  const closeActiveTextOrThinking = () => {
    if (activeThinkingIdx !== null) {
      writeSseEvent(res, "content_block_stop", {
        type: "content_block_stop",
        index: activeThinkingIdx,
      });
      activeThinkingIdx = null;
    }
    if (activeTextIdx !== null) {
      writeSseEvent(res, "content_block_stop", {
        type: "content_block_stop",
        index: activeTextIdx,
      });
      activeTextIdx = null;
    }
  };

  const reader = upstreamBody.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf("\n");

        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let chunk: AnyRecord;
        try {
          chunk = JSON.parse(payload) as AnyRecord;
        } catch {
          continue;
        }

        if (chunk.usage && typeof chunk.usage === "object") {
          const u = chunk.usage as AnyRecord;
          if (typeof u.prompt_tokens === "number") inputTokens = u.prompt_tokens;
          if (typeof u.completion_tokens === "number") outputTokens = u.completion_tokens;
        }

        const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
        const choice = choices[0] as AnyRecord | undefined;
        if (!choice) continue;

        if (choice.finish_reason) {
          stopReason = mapOpenAiFinishReasonToAnthropic(choice.finish_reason);
        }

        const delta = (choice.delta ?? {}) as AnyRecord;

        if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
          if (activeThinkingIdx === null) {
            closeActiveTextOrThinking();
            activeThinkingIdx = nextBlockIndex++;
            writeSseEvent(res, "content_block_start", {
              type: "content_block_start",
              index: activeThinkingIdx,
              content_block: { type: "thinking", thinking: "" },
            });
          }
          writeSseEvent(res, "content_block_delta", {
            type: "content_block_delta",
            index: activeThinkingIdx,
            delta: { type: "thinking_delta", thinking: delta.reasoning_content },
          });
        }

        if (typeof delta.content === "string" && delta.content.length > 0) {
          if (activeTextIdx === null) {
            closeActiveTextOrThinking();
            activeTextIdx = nextBlockIndex++;
            writeSseEvent(res, "content_block_start", {
              type: "content_block_start",
              index: activeTextIdx,
              content_block: { type: "text", text: "" },
            });
          }
          writeSseEvent(res, "content_block_delta", {
            type: "content_block_delta",
            index: activeTextIdx,
            delta: { type: "text_delta", text: delta.content },
          });
        }

        if (Array.isArray(delta.tool_calls)) {
          closeActiveTextOrThinking();
          for (const rawTc of delta.tool_calls) {
            if (!rawTc || typeof rawTc !== "object") continue;
            const tc = rawTc as AnyRecord;
            const tcIdx = typeof tc.index === "number" ? tc.index : 0;
            const fn = (tc.function ?? {}) as AnyRecord;
            let blockIdx = toolBlocks.get(tcIdx);
            if (blockIdx === undefined) {
              blockIdx = nextBlockIndex++;
              toolBlocks.set(tcIdx, blockIdx);
              writeSseEvent(res, "content_block_start", {
                type: "content_block_start",
                index: blockIdx,
                content_block: {
                  type: "tool_use",
                  id: String(tc.id ?? `toolu_${randomUUID().slice(0, 12)}`),
                  name: String(fn.name ?? "tool"),
                  input: {},
                },
              });
            }
            if (typeof fn.arguments === "string" && fn.arguments.length > 0) {
              writeSseEvent(res, "content_block_delta", {
                type: "content_block_delta",
                index: blockIdx,
                delta: { type: "input_json_delta", partial_json: fn.arguments },
              });
            }
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  closeActiveTextOrThinking();
  for (const blockIdx of toolBlocks.values()) {
    writeSseEvent(res, "content_block_stop", {
      type: "content_block_stop",
      index: blockIdx,
    });
  }

  writeSseEvent(res, "message_delta", {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
  });
  writeSseEvent(res, "message_stop", { type: "message_stop" });
}

// ---------------------------------------------------------------------------
// 3. OpenAI Chat Completions -> Anthropic Messages (Reverse Translation)
// ---------------------------------------------------------------------------

export function openAiToAnthropicRequest(openAiBody: AnyRecord, targetModel: string): AnyRecord {
  const systemParts: string[] = [];
  const outMessages: AnyRecord[] = [];
  const inMessages = Array.isArray(openAiBody.messages) ? openAiBody.messages : [];

  for (const rawMsg of inMessages) {
    if (!rawMsg || typeof rawMsg !== "object") continue;
    const msg = rawMsg as AnyRecord;
    const role = String(msg.role ?? "user");

    if (role === "system" || role === "developer") {
      if (typeof msg.content === "string" && msg.content.trim()) {
        systemParts.push(msg.content);
      }
      continue;
    }

    if (role === "tool") {
      outMessages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: String(msg.tool_call_id ?? ""),
            content:
              typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? ""),
          },
        ],
      });
      continue;
    }

    if (role === "assistant") {
      const blocks: AnyRecord[] = [];
      if (typeof msg.content === "string" && msg.content.length > 0) {
        blocks.push({ type: "text", text: msg.content });
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const rawTc of msg.tool_calls) {
          if (!rawTc || typeof rawTc !== "object") continue;
          const tc = rawTc as AnyRecord;
          const fn = (tc.function ?? {}) as AnyRecord;
          let parsedInput: Record<string, unknown> = {};
          if (typeof fn.arguments === "string" && fn.arguments.trim()) {
            try {
              parsedInput = JSON.parse(fn.arguments) as Record<string, unknown>;
            } catch {
              parsedInput = {};
            }
          }
          blocks.push({
            type: "tool_use",
            id: String(tc.id ?? `toolu_${randomUUID().slice(0, 12)}`),
            name: String(fn.name ?? "tool"),
            input: parsedInput,
          });
        }
      }
      outMessages.push({
        role: "assistant",
        content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }],
      });
      continue;
    }

    // User message
    if (typeof msg.content === "string") {
      outMessages.push({ role: "user", content: msg.content });
    } else if (Array.isArray(msg.content)) {
      const blocks: AnyRecord[] = [];
      for (const part of msg.content) {
        if (!part || typeof part !== "object") continue;
        const p = part as AnyRecord;
        if (p.type === "text" && typeof p.text === "string") {
          blocks.push({ type: "text", text: p.text });
        }
      }
      outMessages.push({ role: "user", content: blocks.length > 0 ? blocks : "" });
    }
  }

  const out: AnyRecord = {
    model: targetModel,
    max_tokens:
      typeof openAiBody.max_tokens === "number"
        ? openAiBody.max_tokens
        : typeof openAiBody.max_completion_tokens === "number"
          ? openAiBody.max_completion_tokens
          : 4096,
    messages: outMessages,
    stream: Boolean(openAiBody.stream),
  };

  if (systemParts.length > 0) {
    out.system = systemParts.join("\n\n");
  }
  if (typeof openAiBody.temperature === "number") {
    out.temperature = openAiBody.temperature;
  }
  if (typeof openAiBody.top_p === "number") {
    out.top_p = openAiBody.top_p;
  }
  if (Array.isArray(openAiBody.tools) && openAiBody.tools.length > 0) {
    out.tools = openAiBody.tools
      .filter((t): t is AnyRecord => Boolean(t && typeof t === "object"))
      .map((t) => {
        const fn = (t.function ?? t) as AnyRecord;
        const mapped: AnyRecord = {
          name: String(fn.name ?? "tool"),
          input_schema:
            fn.parameters && typeof fn.parameters === "object"
              ? fn.parameters
              : { type: "object", properties: {} },
        };
        if (typeof fn.description === "string") {
          mapped.description = fn.description;
        }
        return mapped;
      });
  }

  return out;
}

function mapAnthropicStopReasonToOpenAi(reason: unknown): string {
  if (reason === "tool_use") return "tool_calls";
  if (reason === "max_tokens") return "length";
  return "stop";
}

export function anthropicToOpenAiResponse(
  anthropicJson: AnyRecord,
  displayModel: string,
): AnyRecord {
  const blocks = Array.isArray(anthropicJson.content) ? anthropicJson.content : [];
  const texts: string[] = [];
  const toolCalls: AnyRecord[] = [];
  for (const rawBlock of blocks) {
    if (!rawBlock || typeof rawBlock !== "object") continue;
    const block = rawBlock as AnyRecord;
    if (block.type === "text" && typeof block.text === "string") {
      texts.push(block.text);
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: String(block.id ?? `call_${randomUUID().slice(0, 8)}`),
        type: "function",
        function: {
          name: String(block.name ?? "tool"),
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }
  const usage = (anthropicJson.usage ?? {}) as AnyRecord;
  const inputTokens = typeof usage.input_tokens === "number" ? usage.input_tokens : 0;
  const outputTokens = typeof usage.output_tokens === "number" ? usage.output_tokens : 0;

  return {
    id:
      typeof anthropicJson.id === "string"
        ? anthropicJson.id
        : `chatcmpl-${randomUUID().slice(0, 12)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: displayModel,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: texts.length > 0 ? texts.join("\n") : null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: mapAnthropicStopReasonToOpenAi(anthropicJson.stop_reason),
      },
    ],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
    },
  };
}

export async function pipeAnthropicSseToOpenAiSse(
  upstreamBody: ReadableStream<Uint8Array>,
  res: ServerResponse,
  displayModel: string,
): Promise<void> {
  const cmplId = `chatcmpl-${randomUUID().slice(0, 12)}`;
  const created = Math.floor(Date.now() / 1000);
  const writeChunk = (delta: AnyRecord, finishReason: string | null = null) => {
    res.write(
      `data: ${JSON.stringify({
        id: cmplId,
        object: "chat.completion.chunk",
        created,
        model: displayModel,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`,
    );
  };

  let toolIndex = -1;
  const reader = upstreamBody.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf("\n");

        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;

        let evt: AnyRecord;
        try {
          evt = JSON.parse(payload) as AnyRecord;
        } catch {
          continue;
        }

        if (
          evt.type === "content_block_start" &&
          evt.content_block &&
          typeof evt.content_block === "object"
        ) {
          const cb = evt.content_block as AnyRecord;
          if (cb.type === "tool_use") {
            toolIndex += 1;
            writeChunk({
              tool_calls: [
                {
                  index: toolIndex,
                  id: String(cb.id ?? `call_${randomUUID().slice(0, 8)}`),
                  type: "function",
                  function: { name: String(cb.name ?? "tool"), arguments: "" },
                },
              ],
            });
          }
        } else if (
          evt.type === "content_block_delta" &&
          evt.delta &&
          typeof evt.delta === "object"
        ) {
          const d = evt.delta as AnyRecord;
          if (d.type === "text_delta" && typeof d.text === "string") {
            writeChunk({ content: d.text });
          } else if (d.type === "thinking_delta" && typeof d.thinking === "string") {
            writeChunk({ reasoning_content: d.thinking });
          } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
            writeChunk({
              tool_calls: [
                {
                  index: Math.max(0, toolIndex),
                  function: { arguments: d.partial_json },
                },
              ],
            });
          }
        } else if (evt.type === "message_delta" && evt.delta && typeof evt.delta === "object") {
          const d = evt.delta as AnyRecord;
          if (d.stop_reason) {
            writeChunk({}, mapAnthropicStopReasonToOpenAi(d.stop_reason));
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  res.write("data: [DONE]\n\n");
}

// ---------------------------------------------------------------------------
// 4. OpenAI Responses API (/v1/responses) -> Chat Completions & Anthropic
//    (Enables Codex CLI wire_api="responses" to call DeepSeek / GLM / Kimi / Claude!)
// ---------------------------------------------------------------------------

function extractResponsesMessageContent(content: unknown): string | AnyRecord[] {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: AnyRecord[] = [];
  for (const rawPart of content) {
    if (typeof rawPart === "string") {
      parts.push({ type: "text", text: rawPart });
      continue;
    }
    if (!rawPart || typeof rawPart !== "object") continue;
    const part = rawPart as AnyRecord;
    const pType = String(part.type ?? "");
    if (
      (pType === "input_text" || pType === "output_text" || pType === "text") &&
      typeof part.text === "string"
    ) {
      parts.push({ type: "text", text: part.text });
    } else if (pType === "input_image" && part.image_url) {
      parts.push({
        type: "image_url",
        image_url: typeof part.image_url === "string" ? { url: part.image_url } : part.image_url,
      });
    }
  }
  if (parts.length === 0) return "";
  if (parts.every((p) => p.type === "text")) {
    return parts.map((p) => String(p.text ?? "")).join("\n");
  }
  return parts;
}

export function responsesToChatCompletionsRequest(
  responsesBody: AnyRecord,
  targetModel: string,
): AnyRecord {
  const outMessages: AnyRecord[] = [];

  if (typeof responsesBody.instructions === "string" && responsesBody.instructions.trim()) {
    outMessages.push({ role: "system", content: responsesBody.instructions });
  }

  const rawInput = responsesBody.input;
  if (typeof rawInput === "string") {
    outMessages.push({ role: "user", content: rawInput });
  } else if (Array.isArray(rawInput)) {
    for (const rawItem of rawInput) {
      if (typeof rawItem === "string") {
        outMessages.push({ role: "user", content: rawItem });
        continue;
      }
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as AnyRecord;
      const itemType = typeof item.type === "string" ? item.type : "";

      if (itemType === "function_call") {
        const callObj: AnyRecord = {
          id: String(item.call_id ?? item.id ?? `call_${randomUUID().slice(0, 8)}`),
          type: "function",
          function: {
            name: String(item.name ?? "tool"),
            arguments:
              typeof item.arguments === "string"
                ? item.arguments
                : JSON.stringify(item.arguments ?? {}),
          },
        };
        const prev = outMessages[outMessages.length - 1];
        if (prev && prev.role === "assistant") {
          const existing = Array.isArray(prev.tool_calls) ? (prev.tool_calls as AnyRecord[]) : [];
          prev.tool_calls = [...existing, callObj];
        } else {
          outMessages.push({ role: "assistant", content: null, tool_calls: [callObj] });
        }
        continue;
      }

      if (itemType === "function_call_output") {
        outMessages.push({
          role: "tool",
          tool_call_id: String(item.call_id ?? ""),
          content:
            typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? ""),
        });
        continue;
      }

      if (itemType === "reasoning" || itemType === "item_reference") {
        continue;
      }

      if (itemType === "message" || typeof item.role === "string") {
        const rawRole = String(item.role ?? "user");
        const role =
          rawRole === "developer" || rawRole === "system"
            ? "system"
            : rawRole === "assistant"
              ? "assistant"
              : "user";
        const content = extractResponsesMessageContent(item.content);
        if (content !== "" || role !== "system") {
          outMessages.push({ role, content });
        }
      }
    }
  }

  const out: AnyRecord = {
    model: targetModel,
    messages: outMessages.length > 0 ? outMessages : [{ role: "user", content: "" }],
    stream: Boolean(responsesBody.stream),
  };

  if (typeof responsesBody.max_output_tokens === "number") {
    out.max_tokens = responsesBody.max_output_tokens;
  }
  if (typeof responsesBody.temperature === "number") {
    out.temperature = responsesBody.temperature;
  }
  if (typeof responsesBody.top_p === "number") {
    out.top_p = responsesBody.top_p;
  }
  if (out.stream) {
    out.stream_options = { include_usage: true };
  }

  if (Array.isArray(responsesBody.tools) && responsesBody.tools.length > 0) {
    const mappedTools: AnyRecord[] = [];
    for (const rawTool of responsesBody.tools) {
      if (!rawTool || typeof rawTool !== "object") continue;
      const tool = rawTool as AnyRecord;
      if (tool.type === "function") {
        const fn =
          tool.function && typeof tool.function === "object" ? (tool.function as AnyRecord) : tool;
        if (typeof fn.name === "string" && fn.name.trim()) {
          mappedTools.push({
            type: "function",
            function: {
              name: fn.name,
              ...(typeof fn.description === "string" ? { description: fn.description } : {}),
              parameters:
                fn.parameters && typeof fn.parameters === "object"
                  ? fn.parameters
                  : { type: "object", properties: {} },
            },
          });
        }
      }
    }
    if (mappedTools.length > 0) {
      out.tools = mappedTools;
    }
  }

  if (typeof responsesBody.tool_choice === "string") {
    out.tool_choice = responsesBody.tool_choice;
  } else if (responsesBody.tool_choice && typeof responsesBody.tool_choice === "object") {
    const tc = responsesBody.tool_choice as AnyRecord;
    if (tc.type === "function" && typeof tc.name === "string") {
      out.tool_choice = { type: "function", function: { name: tc.name } };
    }
  }

  return out;
}

export function chatCompletionsToResponsesResponse(
  openAiJson: AnyRecord,
  displayModel: string,
): AnyRecord {
  const respId = `resp_${randomUUID().slice(0, 16)}`;
  const choices = Array.isArray(openAiJson.choices) ? openAiJson.choices : [];
  const first = (choices[0] ?? {}) as AnyRecord;
  const msg = (first.message ?? {}) as AnyRecord;
  const output: AnyRecord[] = [];

  if (typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0) {
    output.push({
      type: "reasoning",
      id: `rs_${randomUUID().slice(0, 12)}`,
      summary: [{ type: "summary_text", text: msg.reasoning_content }],
    });
  }
  if (typeof msg.content === "string" && msg.content.length > 0) {
    output.push({
      type: "message",
      id: `msg_${randomUUID().slice(0, 12)}`,
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: msg.content, annotations: [] }],
    });
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const rawTc of msg.tool_calls) {
      if (!rawTc || typeof rawTc !== "object") continue;
      const tc = rawTc as AnyRecord;
      const fn = (tc.function ?? {}) as AnyRecord;
      output.push({
        type: "function_call",
        id: `fc_${randomUUID().slice(0, 12)}`,
        call_id: String(tc.id ?? `call_${randomUUID().slice(0, 8)}`),
        name: String(fn.name ?? "tool"),
        arguments:
          typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
        status: "completed",
      });
    }
  }

  const usage = (openAiJson.usage ?? {}) as AnyRecord;
  const inputTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0;
  const outputTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0;

  return {
    id: respId,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: "completed",
    model: displayModel,
    output,
    usage: {
      input_tokens: inputTokens,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: outputTokens,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: inputTokens + outputTokens,
    },
  };
}

export function anthropicToResponsesResponse(
  anthropicJson: AnyRecord,
  displayModel: string,
): AnyRecord {
  const openAiEquivalent = anthropicToOpenAiResponse(anthropicJson, displayModel);
  return chatCompletionsToResponsesResponse(openAiEquivalent, displayModel);
}

export async function pipeChatCompletionsSseToResponsesSse(
  upstreamBody: ReadableStream<Uint8Array>,
  res: ServerResponse,
  displayModel: string,
): Promise<void> {
  const respId = `resp_${randomUUID().slice(0, 16)}`;
  const createdAt = Math.floor(Date.now() / 1000);
  const completedOutput: AnyRecord[] = [];
  let nextOutputIndex = 0;

  let reasoningState: { id: string; outputIndex: number; text: string } | null = null;
  let textState: { id: string; outputIndex: number; text: string } | null = null;
  const toolStates = new Map<
    number,
    { id: string; callId: string; name: string; arguments: string; outputIndex: number }
  >();

  let inputTokens = 0;
  let outputTokens = 0;

  writeSseEvent(res, "response.created", {
    type: "response.created",
    response: {
      id: respId,
      object: "response",
      created_at: createdAt,
      status: "in_progress",
      model: displayModel,
      output: [],
    },
  });
  writeSseEvent(res, "response.in_progress", {
    type: "response.in_progress",
    response: {
      id: respId,
      object: "response",
      created_at: createdAt,
      status: "in_progress",
      model: displayModel,
      output: [],
    },
  });

  const closeReasoning = () => {
    if (!reasoningState) return;
    writeSseEvent(res, "response.reasoning_summary_text.done", {
      type: "response.reasoning_summary_text.done",
      item_id: reasoningState.id,
      output_index: reasoningState.outputIndex,
      summary_index: 0,
      text: reasoningState.text,
    });
    const doneItem: AnyRecord = {
      type: "reasoning",
      id: reasoningState.id,
      summary: [{ type: "summary_text", text: reasoningState.text }],
    };
    writeSseEvent(res, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: reasoningState.outputIndex,
      item: doneItem,
    });
    completedOutput.push(doneItem);
    reasoningState = null;
  };

  const closeText = () => {
    if (!textState) return;
    writeSseEvent(res, "response.output_text.done", {
      type: "response.output_text.done",
      item_id: textState.id,
      output_index: textState.outputIndex,
      content_index: 0,
      text: textState.text,
    });
    writeSseEvent(res, "response.content_part.done", {
      type: "response.content_part.done",
      item_id: textState.id,
      output_index: textState.outputIndex,
      content_index: 0,
      part: { type: "output_text", text: textState.text, annotations: [] },
    });
    const doneItem: AnyRecord = {
      type: "message",
      id: textState.id,
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: textState.text, annotations: [] }],
    };
    writeSseEvent(res, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: textState.outputIndex,
      item: doneItem,
    });
    completedOutput.push(doneItem);
    textState = null;
  };

  const reader = upstreamBody.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf("\n");

        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let chunk: AnyRecord;
        try {
          chunk = JSON.parse(payload) as AnyRecord;
        } catch {
          continue;
        }

        if (chunk.usage && typeof chunk.usage === "object") {
          const u = chunk.usage as AnyRecord;
          if (typeof u.prompt_tokens === "number") inputTokens = u.prompt_tokens;
          if (typeof u.completion_tokens === "number") outputTokens = u.completion_tokens;
        }

        const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
        const choice = choices[0] as AnyRecord | undefined;
        if (!choice) continue;
        const delta = (choice.delta ?? {}) as AnyRecord;

        const reasoningPiece =
          typeof delta.reasoning_content === "string"
            ? delta.reasoning_content
            : typeof delta.reasoning === "string"
              ? delta.reasoning
              : "";
        if (reasoningPiece) {
          if (!reasoningState) {
            const outputIndex = nextOutputIndex++;
            const id = `rs_${randomUUID().slice(0, 12)}`;
            reasoningState = { id, outputIndex, text: "" };
            writeSseEvent(res, "response.output_item.added", {
              type: "response.output_item.added",
              output_index: outputIndex,
              item: { type: "reasoning", id, summary: [] },
            });
          }
          reasoningState.text += reasoningPiece;
          writeSseEvent(res, "response.reasoning_summary_text.delta", {
            type: "response.reasoning_summary_text.delta",
            item_id: reasoningState.id,
            output_index: reasoningState.outputIndex,
            summary_index: 0,
            delta: reasoningPiece,
          });
        }

        if (typeof delta.content === "string" && delta.content.length > 0) {
          closeReasoning();
          if (!textState) {
            const outputIndex = nextOutputIndex++;
            const id = `msg_${randomUUID().slice(0, 12)}`;
            textState = { id, outputIndex, text: "" };
            writeSseEvent(res, "response.output_item.added", {
              type: "response.output_item.added",
              output_index: outputIndex,
              item: { type: "message", id, role: "assistant", status: "in_progress", content: [] },
            });
            writeSseEvent(res, "response.content_part.added", {
              type: "response.content_part.added",
              item_id: id,
              output_index: outputIndex,
              content_index: 0,
              part: { type: "output_text", text: "", annotations: [] },
            });
          }
          textState.text += delta.content;
          writeSseEvent(res, "response.output_text.delta", {
            type: "response.output_text.delta",
            item_id: textState.id,
            output_index: textState.outputIndex,
            content_index: 0,
            delta: delta.content,
          });
        }

        if (Array.isArray(delta.tool_calls)) {
          closeReasoning();
          closeText();
          for (const rawTc of delta.tool_calls) {
            if (!rawTc || typeof rawTc !== "object") continue;
            const tc = rawTc as AnyRecord;
            const tcIdx = typeof tc.index === "number" ? tc.index : 0;
            const fn = (tc.function ?? {}) as AnyRecord;
            let state = toolStates.get(tcIdx);
            if (!state) {
              const outputIndex = nextOutputIndex++;
              state = {
                id: `fc_${randomUUID().slice(0, 12)}`,
                callId:
                  typeof tc.id === "string" && tc.id ? tc.id : `call_${randomUUID().slice(0, 8)}`,
                name: typeof fn.name === "string" && fn.name ? fn.name : "tool",
                arguments: "",
                outputIndex,
              };
              toolStates.set(tcIdx, state);
              writeSseEvent(res, "response.output_item.added", {
                type: "response.output_item.added",
                output_index: outputIndex,
                item: {
                  type: "function_call",
                  id: state.id,
                  call_id: state.callId,
                  name: state.name,
                  arguments: "",
                  status: "in_progress",
                },
              });
            } else {
              if (typeof tc.id === "string" && tc.id) state.callId = tc.id;
              if (typeof fn.name === "string" && fn.name) state.name = fn.name;
            }
            if (typeof fn.arguments === "string" && fn.arguments.length > 0) {
              state.arguments += fn.arguments;
              writeSseEvent(res, "response.function_call_arguments.delta", {
                type: "response.function_call_arguments.delta",
                item_id: state.id,
                output_index: state.outputIndex,
                delta: fn.arguments,
              });
            }
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  closeReasoning();
  closeText();

  for (const state of toolStates.values()) {
    writeSseEvent(res, "response.function_call_arguments.done", {
      type: "response.function_call_arguments.done",
      item_id: state.id,
      output_index: state.outputIndex,
      arguments: state.arguments,
    });
    const doneItem: AnyRecord = {
      type: "function_call",
      id: state.id,
      call_id: state.callId,
      name: state.name,
      arguments: state.arguments,
      status: "completed",
    };
    writeSseEvent(res, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: state.outputIndex,
      item: doneItem,
    });
    completedOutput.push(doneItem);
  }

  writeSseEvent(res, "response.completed", {
    type: "response.completed",
    response: {
      id: respId,
      object: "response",
      created_at: createdAt,
      status: "completed",
      model: displayModel,
      output: completedOutput,
      usage: {
        input_tokens: inputTokens,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: inputTokens + outputTokens,
      },
    },
  });
}

export async function pipeAnthropicSseToResponsesSse(
  upstreamBody: ReadableStream<Uint8Array>,
  res: ServerResponse,
  displayModel: string,
): Promise<void> {
  const respId = `resp_${randomUUID().slice(0, 16)}`;
  const createdAt = Math.floor(Date.now() / 1000);
  const completedOutput: AnyRecord[] = [];
  let nextOutputIndex = 0;

  let textState: { id: string; outputIndex: number; text: string } | null = null;
  let activeTool: {
    id: string;
    callId: string;
    name: string;
    arguments: string;
    outputIndex: number;
  } | null = null;
  let inputTokens = 0;
  let outputTokens = 0;

  writeSseEvent(res, "response.created", {
    type: "response.created",
    response: {
      id: respId,
      object: "response",
      created_at: createdAt,
      status: "in_progress",
      model: displayModel,
      output: [],
    },
  });

  const closeText = () => {
    if (!textState) return;
    writeSseEvent(res, "response.output_text.done", {
      type: "response.output_text.done",
      item_id: textState.id,
      output_index: textState.outputIndex,
      content_index: 0,
      text: textState.text,
    });
    const doneItem: AnyRecord = {
      type: "message",
      id: textState.id,
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: textState.text, annotations: [] }],
    };
    writeSseEvent(res, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: textState.outputIndex,
      item: doneItem,
    });
    completedOutput.push(doneItem);
    textState = null;
  };

  const closeTool = () => {
    if (!activeTool) return;
    writeSseEvent(res, "response.function_call_arguments.done", {
      type: "response.function_call_arguments.done",
      item_id: activeTool.id,
      output_index: activeTool.outputIndex,
      arguments: activeTool.arguments,
    });
    const doneItem: AnyRecord = {
      type: "function_call",
      id: activeTool.id,
      call_id: activeTool.callId,
      name: activeTool.name,
      arguments: activeTool.arguments,
      status: "completed",
    };
    writeSseEvent(res, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: activeTool.outputIndex,
      item: doneItem,
    });
    completedOutput.push(doneItem);
    activeTool = null;
  };

  const reader = upstreamBody.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf("\n");

        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;

        let evt: AnyRecord;
        try {
          evt = JSON.parse(payload) as AnyRecord;
        } catch {
          continue;
        }

        if (evt.type === "message_start" && evt.message && typeof evt.message === "object") {
          const u = (evt.message as AnyRecord).usage as AnyRecord | undefined;
          if (typeof u?.input_tokens === "number") inputTokens = u.input_tokens;
        } else if (evt.type === "message_delta" && evt.usage && typeof evt.usage === "object") {
          const u = evt.usage as AnyRecord;
          if (typeof u.output_tokens === "number") outputTokens = u.output_tokens;
        } else if (
          evt.type === "content_block_start" &&
          evt.content_block &&
          typeof evt.content_block === "object"
        ) {
          const cb = evt.content_block as AnyRecord;
          if (cb.type === "tool_use") {
            closeText();
            closeTool();
            const outputIndex = nextOutputIndex++;
            activeTool = {
              id: `fc_${randomUUID().slice(0, 12)}`,
              callId: String(cb.id ?? `call_${randomUUID().slice(0, 8)}`),
              name: String(cb.name ?? "tool"),
              arguments: "",
              outputIndex,
            };
            writeSseEvent(res, "response.output_item.added", {
              type: "response.output_item.added",
              output_index: outputIndex,
              item: {
                type: "function_call",
                id: activeTool.id,
                call_id: activeTool.callId,
                name: activeTool.name,
                arguments: "",
                status: "in_progress",
              },
            });
          }
        } else if (
          evt.type === "content_block_delta" &&
          evt.delta &&
          typeof evt.delta === "object"
        ) {
          const d = evt.delta as AnyRecord;
          if (d.type === "text_delta" && typeof d.text === "string") {
            if (!textState) {
              const outputIndex = nextOutputIndex++;
              const id = `msg_${randomUUID().slice(0, 12)}`;
              textState = { id, outputIndex, text: "" };
              writeSseEvent(res, "response.output_item.added", {
                type: "response.output_item.added",
                output_index: outputIndex,
                item: {
                  type: "message",
                  id,
                  role: "assistant",
                  status: "in_progress",
                  content: [],
                },
              });
            }
            textState.text += d.text;
            writeSseEvent(res, "response.output_text.delta", {
              type: "response.output_text.delta",
              item_id: textState.id,
              output_index: textState.outputIndex,
              content_index: 0,
              delta: d.text,
            });
          } else if (
            d.type === "input_json_delta" &&
            typeof d.partial_json === "string" &&
            activeTool
          ) {
            activeTool.arguments += d.partial_json;
            writeSseEvent(res, "response.function_call_arguments.delta", {
              type: "response.function_call_arguments.delta",
              item_id: activeTool.id,
              output_index: activeTool.outputIndex,
              delta: d.partial_json,
            });
          }
        } else if (evt.type === "content_block_stop") {
          closeTool();
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  closeText();
  closeTool();

  writeSseEvent(res, "response.completed", {
    type: "response.completed",
    response: {
      id: respId,
      object: "response",
      created_at: createdAt,
      status: "completed",
      model: displayModel,
      output: completedOutput,
      usage: {
        input_tokens: inputTokens,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: inputTokens + outputTokens,
      },
    },
  });
}
