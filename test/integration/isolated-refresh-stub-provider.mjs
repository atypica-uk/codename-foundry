import { createServer } from "node:http";

const valid = "fresh-token";

const server = createServer((request, response) => {
  const authorization = request.headers.authorization ?? "";
  console.log(`auth=${authorization}`);
  if (request.url === "/__health") {
    response.writeHead(200);
    response.end("ok");
    return;
  }
  const ok = authorization === `Bearer ${valid}`;
  response.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
  response.end(JSON.stringify({ ok }));
});

server.listen(8080, "0.0.0.0");
