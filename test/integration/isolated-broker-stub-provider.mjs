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

function chunk(model, choices) {
  return {
    id: "chatcmpl-broker-stub",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices,
  };
}

function sendText(response, model, text) {
  streamStart(response);
  writeFrame(
    response,
    chunk(model, [
      { index: 0, delta: { role: "assistant", content: text }, finish_reason: null },
    ]),
  );
  writeFrame(response, chunk(model, [{ index: 0, delta: {}, finish_reason: "stop" }]));
  response.write("data: [DONE]\n\n");
  response.end();
}

function sendToolCall(response, model) {
  streamStart(response);
  writeFrame(
    response,
    chunk(model, [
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
  writeFrame(response, chunk(model, [{ index: 0, delta: {}, finish_reason: "tool_calls" }]));
  response.write("data: [DONE]\n\n");
  response.end();
}

function hasToolResult(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some(
    (message) =>
      message &&
      (message.role === "tool" ||
        (Array.isArray(message.content) &&
          message.content.some(
            (part) => part && (part.type === "tool_result" || part.type === "function_call_output"),
          ))),
  );
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    if (request.url === "/health") {
      sendJSON(response, 200, { ok: true });
      return;
    }
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      body = {};
    }
    const model = body.model ?? "stub";
    if (hasToolResult(body.messages)) {
      sendText(response, model, "BROKER_FINAL");
      return;
    }
    sendToolCall(response, model);
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ event: "listening", port }));
});
