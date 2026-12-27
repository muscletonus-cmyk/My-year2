const ALLOWED_ORIGIN = "https://muscletonus-cmyk.github.io";

function json(data, status = 200, origin = ALLOWED_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin"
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

    if (!env.MODEL_API_URL || !env.MODEL_API_KEY || !env.MODEL_NAME) {
      return json({ error: "Сервер ще не налаштований: потрібні параметри моделі." }, 503);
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

    const messages = body.messages.map((item) => {
      if (!item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string") {
        throw new Error("invalid_message");
      }
      return { role: item.role, content: item.content.slice(0, 4000) };
    });

    try {
      const upstream = await fetch(env.MODEL_API_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.MODEL_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: env.MODEL_NAME,
          messages: [
            { role: "system", content: "Ти YOTA — корисний, доброзичливий ШІ-помічник. Відповідай українською, якщо користувач не просить іншу мову. Будь чесним щодо своїх можливостей." },
            ...messages
          ],
          temperature: 0.7
        })
      });

      if (!upstream.ok) {
        return json({ error: "Сервіс моделі тимчасово не відповів. Спробуй пізніше." }, 502);
      }

      const result = await upstream.json();
      const answer = result?.choices?.[0]?.message?.content;
      if (typeof answer !== "string" || !answer.trim()) {
        return json({ error: "Модель повернула порожню відповідь." }, 502);
      }
      return json({ reply: answer.trim() });
    } catch (error) {
      if (error?.message === "invalid_message") {
        return json({ error: "Некоректне повідомлення." }, 400);
      }
      return json({ error: "Не вдалося зв'язатися з моделлю." }, 502);
    }
  }
};
