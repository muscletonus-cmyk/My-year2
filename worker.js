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

    const pathname = new URL(request.url).pathname;

    // Fail closed: do not call any AI model until zero-cost billing is verified.
    const AI_BILLING_DISABLED = true;
    if (AI_BILLING_DISABLED && (pathname === "/api/chat" || pathname === "/api/image")) {
      return json({ error: "AI generation is paused to prevent any possible model charges. No AI model was called." }, 503);
    }

    if (pathname === "/api/image") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (!env.AI) return json({ error: "AI binding is not configured on this Worker." }, 503);

      let imageBody;
      try {
        const raw = await request.text();
        if (raw.length > 5000) return json({ error: "Опис зображення завеликий." }, 413);
        imageBody = JSON.parse(raw);
      } catch {
        return json({ error: "Некоректний формат запиту." }, 400);
      }

      const prompt = typeof imageBody.prompt === "string" ? imageBody.prompt.trim() : "";
      if (!prompt || prompt.length > 1500) {
        return json({ error: "Напиши опис зображення до 1500 символів." }, 400);
      }

      try {
        const startedAt = Date.now();
        let imagePrompt = prompt;
        let promptEnhanced = false;

        // Convert the user's request into a precise image prompt without inventing subjects.
        try {
          const promptResult = await env.AI.run(MODEL, {
            messages: [
              {
                role: "system",
                content: "You rewrite image requests for a text-to-image model. Return ONLY one concise, detailed English image prompt, with no explanation or quotes. Preserve the user's exact intended subject, setting, season, weather, composition, and style. Do not add people, animals, buildings, roads, vehicles, sports, balls, logos, text, or other objects unless the user explicitly requested them. Do not replace the main subject with a common association. If the request is broad, depict the literal broad subject clearly rather than guessing a specific event or activity. For a request meaning 'sports ground/playground', depict an empty outdoor public exercise/sports area with visible fixed sports equipment and a clear ground surface; it is NOT a football pitch or match unless football is explicitly requested. If a pull-up bar (турнік) is requested or implied, show one straight horizontal bar securely connecting TWO vertical upright posts, one at each end, both firmly anchored to the ground; never show a one-legged or floating bar. If parallel bars (бруси) are requested or implied, they are a MANDATORY separate piece of equipment and must be prominently visible in the foreground, not omitted and not confused with the pull-up bar. Show a recognizable gymnastics dip station: exactly TWO long, straight, horizontal metal rails running side by side, parallel to each other, at identical height, with a narrow realistic shoulder-width gap between them; each rail has its own clearly visible sturdy support legs anchored to the ground. The two rails must be close together and clearly readable as a pair from the camera angle. Do not show only one rail, do not turn them into a ladder, fence, bench, or pull-up bar, and do not hide them behind other objects. Keep each piece of equipment physically buildable, correctly connected, symmetrical, and clearly separated from other equipment. Treat every explicitly named object as REQUIRED and render every required object visibly in the image; never silently omit or replace a requested object. For multiple requested objects, show all of them in the same scene with clear spacing and unobstructed visibility. Make the requested subject dominate the frame. Include only details that support the user's request."
              },
              { role: "user", content: prompt }
            ],
            stream: false,
            max_tokens: 320,
            chat_template_kwargs: { enable_thinking: false }
          });
          const promptContent = promptResult?.response ?? promptResult?.choices?.[0]?.message?.content;
          const candidate = typeof promptContent === "string" ? promptContent :
            (Array.isArray(promptContent) ? promptContent
              .filter(part => part && part.type === "text" && typeof part.text === "string")
              .map(part => part.text).join(" ") : "");
          if (candidate.trim()) {
            imagePrompt = candidate.trim().replace(/^\x60{3}[^\n]*\n?|\x60{3}$/g, "").trim();
            promptEnhanced = imagePrompt.length > 0;
          }
        } catch (promptError) {
          console.warn("YOTA: prompt enhancement unavailable; using original prompt", promptError?.message || String(promptError));
        }

        // Reinforce explicitly requested equipment after rewriting, so it cannot be dropped.
        const requiredEquipment = [];
        if (/турнік|турника|турніку|pull[- ]?up bar/i.test(prompt)) {
          requiredEquipment.push("REQUIRED VISIBLE OBJECT: one complete outdoor pull-up bar, consisting of exactly two sturdy vertical metal posts firmly anchored in the ground and one straight horizontal crossbar connecting the tops of the two posts. Both posts and the full crossbar must be visible. Never show a one-support bar.");
        }
        if (/брус|parallel bars|dip bars/i.test(prompt)) {
          requiredEquipment.push("REQUIRED VISIBLE OBJECT — HIGH PRIORITY: a clearly recognizable, separate outdoor gymnastics dip station (бруси). It MUST appear in the image, prominently in the foreground, fully visible and unobstructed. It consists of exactly TWO long straight horizontal metal rails side by side, parallel, at exactly the same height, with a narrow shoulder-width gap. Show the support legs beneath BOTH rails, firmly attached to the ground. The two rails must be visually distinct and easy to count. This is NOT the pull-up bar. Do not omit it, do not replace it with any other equipment, and do not show just one rail.");
        }
        if (requiredEquipment.length) {
          imagePrompt += " IMPORTANT REQUIRED EQUIPMENT — include every item below clearly; do not omit, merge, substitute, or hide any item: " + requiredEquipment.join(" ");
        }

        // Do not replace the user's scene with a blank background plate.
        // Ask FLUX to render the complete requested scene and equipment itself.
        const wantsSportsEquipment = /турнік|турника|турніку|pull[- ]?up bar|брус|parallel bars|dip bars|спортивн\\w* майданчик\\w*|спортмайданчик|exercise area|outdoor gym/i.test(prompt);
        if (wantsSportsEquipment) {
          imagePrompt = "Create the COMPLETE photorealistic scene described by the user. " +
            "If an outdoor sports ground or exercise area is requested, show a real outdoor calisthenics park in winter, not a football field. " +
            "Include clearly visible, full-size, physically realistic galvanized steel exercise equipment integrated naturally into the snow-covered ground. " +
            "A pull-up bar is one horizontal straight steel crossbar connecting the tops of exactly two vertical steel posts, both posts visible and anchored in the ground. " +
            "Parallel dip bars are a SEPARATE apparatus: exactly two long straight horizontal steel rails side by side, parallel, at equal height and shoulder-width apart, each rail supported by sturdy legs, with all legs visible. " +
            "Keep the pull-up bar and dip bars separate, correctly proportioned, structurally plausible, and unobstructed. " +
            "Render all requested equipment as realistic three-dimensional metal objects with perspective, natural winter lighting, contact shadows, and snow around their bases. " +
            "Do not draw, sketch, outline, or use cartoon/illustration style. Do not add benches unless requested. " +
            "User's original request: " + prompt;
        }

        const generated = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", {
          prompt: imagePrompt,
          steps: 8
        });
        const image = typeof generated?.image === "string" ? generated.image : "";
        console.log("YOTA: image generation in", Date.now() - startedAt, "ms; prompt enhanced", promptEnhanced, "; image length", image.length);
        if (!image) return json({ error: "Модель зображень не повернула файл." }, 502);
        const mimeType = image.startsWith("/9j/") ? "image/jpeg" :
          (image.startsWith("iVBOR") ? "image/png" : "image/jpeg");
        return json({ image, mimeType, promptEnhanced });
      } catch (error) {
        console.error("YOTA: image generation failed", error?.name || "Error", error?.message || String(error));
        return json({ error: "Не вдалося створити зображення.", diagnostic: error?.message || String(error) }, 502);
      }
    }

    if (pathname !== "/api/chat") {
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
      const result = await env.AI.run(MODEL, {
        messages,
        stream: false,
        max_tokens: 2048,
        chat_template_kwargs: { enable_thinking: false }
      });
      const messageContent = result?.choices?.[0]?.message?.content;
      const answer = typeof result?.response === "string" ? result.response :
        (typeof messageContent === "string" ? messageContent :
          (Array.isArray(messageContent) ? messageContent
            .filter(part => part && part.type === "text" && typeof part.text === "string")
            .map(part => part.text).join("\\n") : ""));
      console.log("YOTA: non-stream response in", Date.now() - requestStartedAt, "ms; text length", answer.length);
      if (!answer.trim()) {
        const resultKeys = result && typeof result === "object" ? Object.keys(result) : [];
        console.log("YOTA: empty model text; result type", typeof result, "keys", resultKeys.join(","));
        return json({ error: "Модель повернула відповідь без розпізнаного тексту.", diagnostic: { resultType: typeof result, resultKeys } }, 502);
      }
      return json({ response: answer });

    } catch (error) {
      console.error("YOTA: AI request failed", error?.name || "Error", error?.message || String(error));
      return json({ error: "Помилка під час звернення до моделі.", diagnostic: error?.message || String(error) }, 502);
    }
  }
};
