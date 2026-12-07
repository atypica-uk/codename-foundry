import { createServer } from "node:http";

const port = Number(process.env.STUB_PORT ?? "8080");
const toolName = "docs_lookup";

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
    id: "chatcmpl-broker-stub",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices,
  };
}

function sendChatText(response, model, text, stream) {
  if (!stream) {
    sendJSON(response, 200, {
      id: "chatcmpl-broker-stub",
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

function sendChatToolCall(response, model) {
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
              id: "call_broker_stub",
              type: "function",
              function: {
                name: toolName,
                arguments: JSON.stringify({ topic: "foundry" }),
              },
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
    id: "resp_broker_stub",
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
    id: "msg_broker_stub",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text }],
  };
  writeFrame(response, {
    type: "response.created",
    response: responseBase(model, "in_progress", []),
  });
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
  writeFrame(response, {
    type: "response.completed",
    response: responseBase(model, "completed", [item]),
  });
  response.end();
}

function sendResponsesToolCall(response, model) {
  streamStart(response);
  const item = {
    type: "function_call",
    id: "fc_broker_stub",
    call_id: `call_${toolName}`,
    name: toolName,
    arguments: JSON.stringify({ topic: "foundry" }),
    status: "completed",
  };
  writeFrame(response, {
    type: "response.created",
    response: responseBase(model, "in_progress", []),
  });
  writeFrame(response, {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, arguments: "", status: "in_progress" },
  });
  writeFrame(response, {
    type: "response.function_call_arguments.delta",
    item_id: item.id,
    output_index: 0,
    delta: item.arguments,
  });
  writeFrame(response, {
    type: "response.function_call_arguments.done",
    item_id: item.id,
    output_index: 0,
    arguments: item.arguments,
  });
  writeFrame(response, { type: "response.output_item.done", output_index: 0, item });
  writeFrame(response, {
    type: "response.completed",
    response: responseBase(model, "completed", [item]),
  });
  response.end();
}

function hasToolResult(value, responses) {
  if (!Array.isArray(value)) return false;
  return value.some(
    (item) =>
      item &&
      (responses
        ? item.type === "function_call_output" || item.type === "custom_tool_call_output"
        : item.role === "tool"),
  );
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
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

    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      body = {};
    }
    const model = body.model ?? "gpt-4o";
    const tools = Array.isArray(body.tools) ? body.tools : [];

    if (request.method === "POST" && (request.url ?? "").endsWith("/chat/completions")) {
      if (tools.length === 0) {
        sendChatText(response, model, "Integration title response.", body.stream === true);
      } else if (hasToolResult(body.messages, false)) {
        sendChatText(response, model, "BROKER_FINAL", body.stream === true);
      } else {
        sendChatToolCall(response, model);
      }
      return;
    }
    if (request.method === "POST" && (request.url ?? "").endsWith("/responses")) {
      if (tools.length === 0) {
        sendResponsesText(response, model, "Integration title response.");
      } else if (hasToolResult(body.input, true)) {
        sendResponsesText(response, model, "BROKER_FINAL");
      } else {
        sendResponsesToolCall(response, model);
      }
      return;
    }
    sendJSON(response, 500, {
      error: { message: "stub provider does not implement this path" },
    });
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ event: "listening", port }));
});
