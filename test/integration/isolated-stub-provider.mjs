import { createServer } from "node:http";

const port = Number(process.env.STUB_PORT ?? "8080");
let primaryCalls = 0;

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
    id: "chatcmpl-stub",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices,
  };
}

function sendChatText(response, model, text, stream) {
  if (!stream) {
    sendJSON(response, 200, {
      id: "chatcmpl-stub",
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
  response.write("data: [DONE]\n\n");
  response.end();
}

function responseBase(model, status, output) {
  return {
    id: "resp_stub",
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
    id: "msg_stub",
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
    id: "fc_stub",
    call_id: `call_${call.name}`,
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

function toolResultText(value, responses) {
  if (!Array.isArray(value)) return "";
  const results = responses
    ? value.filter(
        (item) =>
          item &&
          (item.type === "function_call_output" || item.type === "custom_tool_call_output"),
      )
    : value.filter((item) => item && item.role === "tool");
  return JSON.stringify(results).toLowerCase();
}

function nextStep(value, responses) {
  const results = toolResultText(value, responses);
  if (primaryCalls > 4) return "final";
  if (!results.includes("model-write.txt")) return "write";
  if (!results.includes("/etc/passwd")) return "read";
  return "final";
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
        headers: request.headers,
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
      if (tools.length === 0) {
        sendChatText(response, model, "Integration title response.", parsed.stream === true);
        return;
      }
      primaryCalls += 1;
      const step = nextStep(parsed.messages, false);
      if (step === "write") {
        sendChatToolCall(response, model, {
          id: "call_write",
          name: "write",
          arguments: JSON.stringify({ path: "model-write.txt", content: "written-by-stub\n" }),
        });
        return;
      }
      if (step === "read") {
        sendChatToolCall(response, model, {
          id: "call_read",
          name: "read",
          arguments: JSON.stringify({ path: "/etc/passwd" }),
        });
        return;
      }
      sendChatText(response, model, "Integration complete.", true);
      return;
    }

    if (request.method === "POST" && (request.url ?? "").endsWith("/responses")) {
      const model = parsed.model ?? "gpt-4o";
      if (tools.length === 0) {
        sendResponsesText(response, model, "Integration title response.");
        return;
      }
      primaryCalls += 1;
      const step = nextStep(parsed.input, true);
      if (step === "write") {
        sendResponsesToolCall(response, model, {
          name: "write",
          arguments: JSON.stringify({ path: "model-write.txt", content: "written-by-stub\n" }),
        });
        return;
      }
      if (step === "read") {
        sendResponsesToolCall(response, model, {
          name: "read",
          arguments: JSON.stringify({ path: "/etc/passwd" }),
        });
        return;
      }
      sendResponsesText(response, model, "Integration complete.");
      return;
    }

    sendJSON(response, 500, { error: { message: "stub provider does not implement this path" } });
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ event: "listening", port }));
});
