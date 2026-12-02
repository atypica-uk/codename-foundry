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

function sendCompletion(response, model, stream) {
  if (!stream) {
    sendJSON(response, 200, {
      id: "chatcmpl-stub",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Integration stub response." },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    return;
  }

  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const base = {
    id: "chatcmpl-stub",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
  };
  response.write(
    `data: ${JSON.stringify({
      ...base,
      choices: [
        { index: 0, delta: { role: "assistant", content: "Integration stub response." }, finish_reason: null },
      ],
    })}\n\n`,
  );
  response.write(
    `data: ${JSON.stringify({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    })}\n\n`,
  );
  response.write("data: [DONE]\n\n");
  response.end();
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    console.log(
      JSON.stringify({
        event: "request",
        method: request.method,
        url: request.url,
        headers: request.headers,
        bodyLength: body.length,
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
      let parsed = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = {};
      }
      sendCompletion(response, parsed.model ?? "gpt-4o", parsed.stream === true);
      return;
    }

    sendJSON(response, 500, { error: { message: "stub provider does not implement this path" } });
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ event: "listening", port }));
});
