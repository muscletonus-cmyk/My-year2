const ALLOWED_ORIGIN = "https://muscletonus-cmyk.github.io";
const MODEL = "@cf/google/gemma-4-26b-a4b-it";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
      "Cache-Control": "no-store"
    }
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin !== ALLOWED_ORIGIN) {
      return new Response("Forbidden", { status: 403 });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Vary": "Origin"
        }
      });
    }

    if (new URL(request.url).pathname !== "/api/chat") {
      return json({ error: "Not found" }, 404);
    }
    if (request.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }
    if (!env.AI) {
      return json({ error: "AI binding is not configured on this Worker." }, 503);
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 24000) return json({ error: "Повідомлення завелике." }, 413);
      body = JSON.parse(raw);
    } catch {
      return json({ error: "Некоректний формат запиту." }, 400);
    }

    if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 20) {
      return json({ error: "Надішли від 1 до 20 повідомлень." }, 400);
    }
    if (body.messages.some((item) =>
      !item || !["user", "assistant"].includes(item.role) ||
      typeof item.content !== "string" || item.content.length > 4000
    )) {
      return json({ error: "Некоректне повідомлення." }, 400);
    }

    const messages = [
      {
        role: "system",
        content: "Ти YOTA — корисний, доброзичливий ШІ-помічник. Відповідай українською, якщо користувач не просить іншу мову. Будь чесним щодо своїх можливостей і не вигадуй факти."
      },
      ...body.messages.map(({ role, content }) => ({ role, content }))
    ];

    try {
      const requestStartedAt = Date.now();
      const stream = await env.AI.run(MODEL, { messages, stream: true, max_tokens: 512 });
      console.log("YOTA: AI stream initialized in", Date.now() - requestStartedAt, "ms");
      let firstChunkLogged = false;
      let chunkCount = 0;
      let byteCount = 0;
      const measuredStream = stream.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          chunkCount++;
          if (chunk && typeof chunk.byteLength === "number") byteCount += chunk.byteLength;
          if (!firstChunkLogged) {
            firstChunkLogged = true;
            console.log("YOTA: first model chunk after", Date.now() - requestStartedAt, "ms");
          }
          controller.enqueue(chunk);
        },
        flush() {
          console.log("YOTA: stream completed in", Date.now() - requestStartedAt, "ms; chunks", chunkCount, "bytes", byteCount);
        }
      }));
      return new Response(measuredStream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          "Vary": "Origin"
        }
      });
    } catch {
      return json({ error: "Не вдалося отримати відповідь від моделі. Перевір налаштування Workers AI та ліміти." }, 502);
    }
  }
};
