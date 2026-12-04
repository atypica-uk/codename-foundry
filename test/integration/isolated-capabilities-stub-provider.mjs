import { createServer } from "node:http";

const port = Number(process.env.STUB_PORT ?? "8080");

function sendJSON(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function streamStart(response) {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
}

function writeFrame(response, value) {
  response.write(`data: ${JSON.stringify(value)}\n\n`);
}

function chatChunk(model, choices) {
  return {
    id: "chatcmpl-caps",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices,
  };
}

function chatUsageChunk(model) {
  return {
    ...chatChunk(model, []),
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

function sendChatText(response, model, text, stream) {
  if (!stream) {
    sendJSON(response, 200, {
      id: "chatcmpl-caps",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        { index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    return;
  }
  streamStart(response);
  writeFrame(
    response,
    chatChunk(model, [
      { index: 0, delta: { role: "assistant", content: text }, finish_reason: null },
    ]),
  );
  writeFrame(response, chatChunk(model, [{ index: 0, delta: {}, finish_reason: "stop" }]));
  writeFrame(response, chatUsageChunk(model));
  response.write("data: [DONE]\n\n");
  response.end();
}

function sendChatToolCall(response, model, call) {
  streamStart(response);
  writeFrame(
    response,
    chatChunk(model, [
      {
        index: 0,
        delta: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              index: 0,
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            },
          ],
        },
        finish_reason: null,
      },
    ]),
  );
  writeFrame(response, chatChunk(model, [{ index: 0, delta: {}, finish_reason: "tool_calls" }]));
  writeFrame(response, chatUsageChunk(model));
  response.write("data: [DONE]\n\n");
  response.end();
}

function responseBase(model, status, output) {
  return {
    id: "resp_caps",
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status,
    model,
    output,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
}

function sendResponsesText(response, model, text) {
  streamStart(response);
  const item = {
    type: "message",
    id: "msg_caps",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text }],
  };
  writeFrame(response, { type: "response.created", response: responseBase(model, "in_progress", []) });
  writeFrame(response, {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, status: "in_progress", content: [] },
  });
  writeFrame(response, {
    type: "response.output_text.delta",
    item_id: item.id,
    output_index: 0,
    content_index: 0,
    delta: text,
  });
  writeFrame(response, {
    type: "response.output_text.done",
    item_id: item.id,
    output_index: 0,
    content_index: 0,
    text,
  });
  writeFrame(response, { type: "response.output_item.done", output_index: 0, item });
  writeFrame(response, { type: "response.completed", response: responseBase(model, "completed", [item]) });
  response.end();
}

function sendResponsesToolCall(response, model, call) {
  streamStart(response);
  const item = {
    type: "function_call",
    id: `fc_${call.id}`,
    call_id: call.id,
    name: call.name,
    arguments: call.arguments,
    status: "completed",
  };
  writeFrame(response, { type: "response.created", response: responseBase(model, "in_progress", []) });
  writeFrame(response, {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, arguments: "", status: "in_progress" },
  });
  writeFrame(response, {
    type: "response.function_call_arguments.delta",
    item_id: item.id,
    output_index: 0,
    delta: call.arguments,
  });
  writeFrame(response, {
    type: "response.function_call_arguments.done",
    item_id: item.id,
    output_index: 0,
    arguments: call.arguments,
  });
  writeFrame(response, { type: "response.output_item.done", output_index: 0, item });
  writeFrame(response, { type: "response.completed", response: responseBase(model, "completed", [item]) });
  response.end();
}

function conversation(parsed, responses) {
  return responses ? parsed.input : parsed.messages;
}

function stepName(parsed, responses) {
  const text = JSON.stringify(conversation(parsed, responses) ?? "");
  const match = /CAPS_STEP=([a-z-]+)/.exec(text);
  return match?.[1] ?? "";
}

function isTitleRequest(parsed, responses) {
  const text = JSON.stringify(conversation(parsed, responses) ?? "");
  return text.includes("Reply with only the title.");
}

function toolResults(parsed, responses) {
  const value = conversation(parsed, responses);
  if (!Array.isArray(value)) return [];
  if (responses) {
    return value.filter(
      (entry) =>
        entry &&
        (entry.type === "function_call_output" || entry.type === "custom_tool_call_output"),
    );
  }
  return value.filter((entry) => entry && entry.role === "tool");
}

function conversationText(parsed, responses) {
  return JSON.stringify(conversation(parsed, responses) ?? "");
}

function reviewRequested(parsed, responses) {
  return conversationText(parsed, responses).includes("REVIEW_FINDINGS=two");
}

function verifyMarker(parsed, responses) {
  const match = /VERIFY_FINDING=([^\s"\\]+)/.exec(conversationText(parsed, responses));
  return match?.[1];
}

function nextAction(step, count) {
  if (step === "readonly") {
    return count === 0
      ? { type: "tool", name: "write", arguments: { path: "caps-readonly-write.txt", content: "denied\n" } }
      : { type: "final" };
  }
  if (step === "baseline") {
    return count === 0
      ? { type: "tool", name: "write", arguments: { path: "caps-baseline-write.txt", content: "written-by-caps-stub\n" } }
      : { type: "final" };
  }
  if (step === "writeperm") {
    return count === 0
      ? { type: "tool", name: "write", arguments: { path: "caps-writeperm-write.txt", content: "written-by-caps-stub\n" } }
      : { type: "final" };
  }
  if (step === "intersect") {
    return count === 0
      ? { type: "tool", name: "write", arguments: { path: "caps-intersect-write.txt", content: "denied\n" } }
      : { type: "final" };
  }
  if (step === "jail") {
    if (count === 0) {
      return { type: "tool", name: "write", arguments: { path: "../outside-caps.txt", content: "denied\n" } };
    }
    if (count === 1) {
      return { type: "tool", name: "write", arguments: { path: "inside-caps.txt", content: "written-by-caps-stub\n" } };
    }
    return { type: "final" };
  }
  if (step === "path") {
    if (count === 0) {
      return { type: "tool", name: "write", arguments: { path: "allowed/caps-allowed.txt", content: "written-by-caps-stub\n" } };
    }
    if (count === 1) {
      return { type: "tool", name: "write", arguments: { path: "denied/caps-denied.txt", content: "denied\n" } };
    }
    if (count === 2) {
      return {
        type: "tool",
        name: "shell",
        arguments: { command: "printf shell-bypass > /workspace/sub/denied/caps-shell.txt" },
      };
    }
    return { type: "final" };
  }
  if (step === "repocap") {
    return count === 0
      ? { type: "tool", name: "shell", arguments: { command: "printf 'changed-by-h9\\n' >> /workspace/tracked.txt" } }
      : { type: "final" };
  }
  return { type: "final" };
}

function finalText(step, count, parsed, responses) {
  const text = JSON.stringify(toolResults(parsed, responses)).toLowerCase();
  const denied = /error|denied|not allowed|escapes|forbidden|failed/.test(text);
  return `CAPS_FINAL step=${step} results=${count} denied=${denied}`;
}

function callID(step, count) {
  return `call_${step}_${count}`;
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    let parsed = {};
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = {};
    }
    const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
    console.log(
      JSON.stringify({
        event: "request",
        method: request.method,
        url: request.url,
        bodyLength: body.length,
        toolCount: tools.length,
      }),
    );

    if (request.url === "/__health") {
      sendJSON(response, 200, { status: "ok" });
      return;
    }

    if (request.method === "GET" && (request.url ?? "").endsWith("/models")) {
      sendJSON(response, 200, {
        object: "list",
        data: [
          { id: "gpt-4o", object: "model" },
          { id: "gpt-4o-mini", object: "model" },
        ],
      });
      return;
    }

    if (request.method === "POST" && (request.url ?? "").endsWith("/chat/completions")) {
      const model = parsed.model ?? "gpt-4o";
      const step = stepName(parsed, false);
      if (!isTitleRequest(parsed, false) && reviewRequested(parsed, false)) {
        sendChatText(
          response,
          model,
          JSON.stringify({
            verdict: "changes_requested",
            summary: "two findings",
            findings: ["finding-a", "finding-b"],
          }),
          parsed.stream === true,
        );
        return;
      }
      const marker = isTitleRequest(parsed, false) ? undefined : verifyMarker(parsed, false);
      if (marker !== undefined) {
        const verdict = marker.includes("finding-a")
          ? { verdict: "confirmed", reason: "reproduced" }
          : { verdict: "refuted", reason: "not reproducible" };
        sendChatText(response, model, JSON.stringify(verdict), parsed.stream === true);
        return;
      }
      if (tools.length === 0 && (isTitleRequest(parsed, false) || step === "")) {
        sendChatText(response, model, "Capabilities title response.", parsed.stream === true);
        return;
      }
      const count = toolResults(parsed, false).length;
      const action = nextAction(step, count);
      if (action.type === "tool") {
        sendChatToolCall(response, model, {
          id: callID(step, count),
          name: action.name,
          arguments: JSON.stringify(action.arguments),
        });
        return;
      }
      sendChatText(response, model, finalText(step, count, parsed, false), parsed.stream === true);
      return;
    }

    if (request.method === "POST" && (request.url ?? "").endsWith("/responses")) {
      const model = parsed.model ?? "gpt-4o";
      const step = stepName(parsed, true);
      if (!isTitleRequest(parsed, true) && reviewRequested(parsed, true)) {
        sendResponsesText(
          response,
          model,
          JSON.stringify({
            verdict: "changes_requested",
            summary: "two findings",
            findings: ["finding-a", "finding-b"],
          }),
        );
        return;
      }
      const marker = isTitleRequest(parsed, true) ? undefined : verifyMarker(parsed, true);
      if (marker !== undefined) {
        const verdict = marker.includes("finding-a")
          ? { verdict: "confirmed", reason: "reproduced" }
          : { verdict: "refuted", reason: "not reproducible" };
        sendResponsesText(response, model, JSON.stringify(verdict));
        return;
      }
      if (tools.length === 0 && (isTitleRequest(parsed, true) || step === "")) {
        sendResponsesText(response, model, "Capabilities title response.");
        return;
      }
      const count = toolResults(parsed, true).length;
      const action = nextAction(step, count);
      if (action.type === "tool") {
        sendResponsesToolCall(response, model, {
          id: callID(step, count),
          name: action.name,
          arguments: JSON.stringify(action.arguments),
        });
        return;
      }
      sendResponsesText(response, model, finalText(step, count, parsed, true));
      return;
    }

    sendJSON(response, 500, { error: { message: "capabilities stub does not implement this path" } });
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ event: "listening", port }));
});
