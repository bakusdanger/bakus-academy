import pdfParse from "pdf-parse";
import mammoth from "mammoth";

const MAX_FILES = 4;
const MAX_FILE_BYTES = 6 * 1024 * 1024;
const encoder = new TextEncoder();

function response(message, status = 400) {
  return new Response(JSON.stringify({ detail: message }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function ndjsonStream(run) {
  return new ReadableStream({
    async start(controller) {
      const send = (value) => controller.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
      try {
        await run(send);
      } catch (error) {
        send({ error: error instanceof Error ? error.message : "Erreur inconnue du serveur IA." });
      } finally {
        controller.close();
      }
    },
  });
}

function modeInstruction(mode) {
  const instructions = {
    chat: "Réponds clairement et naturellement à la question de l'étudiant.",
    corriger: "Corrige l'exercice étape par étape. Explique les erreurs et donne la méthode, sans sauter les étapes.",
    fiche: "Transforme le contenu fourni en fiche de révision structurée avec définitions, idées essentielles et exemples.",
    qcm: "Crée un QCM à partir du contenu fourni. Donne les choix, attends ou indique les bonnes réponses avec explications.",
    resume: "Fais un résumé fidèle, organisé et facile à mémoriser du contenu fourni.",
    bfem: "Aide à préparer le BFEM avec des explications accessibles, des exemples et des exercices adaptés.",
    bac: "Aide à préparer le baccalauréat avec des explications accessibles, une méthode et des exercices adaptés."
  };
  return instructions[mode] || instructions.chat;
}

async function extractFile(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`Le fichier « ${file.name} » dépasse la limite de 6 Mo.`);
  const type = file.type || "";
  const lower = file.name.toLowerCase();

  if (type === "application/pdf" || lower.endsWith(".pdf")) {
    const parsed = await pdfParse(Buffer.from(await file.arrayBuffer()));
    return { kind: "text", name: file.name, text: parsed.text.slice(0, 50000) };
  }
  if (type.includes("wordprocessingml") || lower.endsWith(".docx")) {
    const result = await mammoth.extractRawText({ buffer: Buffer.from(await file.arrayBuffer()) });
    return { kind: "text", name: file.name, text: result.value.slice(0, 50000) };
  }
  if (type.startsWith("text/") || /\.(txt|md|csv)$/i.test(lower)) {
    return { kind: "text", name: file.name, text: (await file.text()).slice(0, 50000) };
  }
  if (type.startsWith("image/") && ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(type)) {
    const bytes = Buffer.from(await file.arrayBuffer());
    return { kind: "image", name: file.name, mime: type, data: bytes.toString("base64") };
  }
  throw new Error(`Format non pris en charge : ${file.name}. Utilise PDF, DOCX, TXT, MD, CSV, PNG, JPG ou WEBP.`);
}

export default async (request) => {
  if (request.method !== "POST") return response("Méthode non autorisée.", 405);

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_ANON_KEY;
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  if (!supabaseUrl || !supabaseKey || !openRouterKey) {
    return response("Le serveur Bakus AI n'est pas entièrement configuré. Vérifie les variables Netlify.", 503);
  }

  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) return response("Connexion requise. Reconnecte-toi à Bakus Academy.", 401);

  let userResponse;
  try {
    userResponse = await fetch(`${supabaseUrl.replace(/\/$/, "")}/auth/v1/user`, {
      headers: { apikey: supabaseKey, authorization: `Bearer ${token}` },
    });
  } catch {
    return response("Impossible de vérifier ton compte Supabase.", 502);
  }
  if (!userResponse.ok) return response("Session invalide ou expirée. Reconnecte-toi.", 401);
  const user = await userResponse.json();
  if (!user?.id) return response("Compte utilisateur non reconnu.", 401);

  let form;
  try { form = await request.formData(); }
  catch { return response("Le formulaire envoyé est invalide."); }

  const message = String(form.get("message") || "").trim();
  const mode = String(form.get("mode") || "chat");
  if (!message) return response("Écris un message avant d'envoyer.");
  if (message.length > 12000) return response("Ton message est trop long (12 000 caractères maximum).");

  const allowedModels = (process.env.OPENROUTER_MODELS || "openai/gpt-4o-mini")
    .split(",").map((model) => model.trim()).filter(Boolean);
  const requestedModel = String(form.get("model") || "");
  const model = allowedModels.includes(requestedModel) ? requestedModel : allowedModels[0];

  try {
    const files = form.getAll("files").filter((file) => file && typeof file.arrayBuffer === "function" && file.size > 0);
    if (files.length > MAX_FILES) return response("Tu peux joindre 4 fichiers maximum.");
    const extracted = await Promise.all(files.map(extractFile));
    const textAttachments = extracted
      .filter((file) => file.kind === "text")
      .map((file) => `\n\n--- Début du fichier : ${file.name} ---\n${file.text}\n--- Fin du fichier ---`)
      .join("");
    const imageParts = extracted.filter((file) => file.kind === "image").map((file) => ({
      type: "image_url",
      image_url: { url: `data:${file.mime};base64,${file.data}` },
    }));

    const content = [
      { type: "text", text: message + textAttachments },
      ...imageParts,
    ];
    const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${openRouterKey}`,
        "content-type": "application/json",
        "http-referer": process.env.SITE_URL || "https://bakus-academy.netlify.app",
        "x-title": "Bakus Academy",
      },
      body: JSON.stringify({
        model,
        stream: true,
        messages: [
          {
            role: "system",
            content: [
              "Tu es Bakus AI, un assistant pédagogique personnel.",
              "Réponds en français par défaut, avec des explications simples, progressives et exactes.",
              "Adapte le niveau à l'étudiant. N'invente jamais le contenu d'un document.",
              "Si les documents fournis ne contiennent pas la réponse, dis-le clairement.",
              modeInstruction(mode),
            ].join("\n"),
          },
          { role: "user", content },
        ],
      }),
    });

    if (!upstream.ok) {
      let detail = `OpenRouter a répondu avec le statut ${upstream.status}.`;
      try {
        const data = await upstream.json();
        detail = data?.error?.message || detail;
      } catch {}
      return response(detail, upstream.status === 401 ? 502 : 502);
    }
    if (!upstream.body) return response("OpenRouter n'a renvoyé aucun flux de réponse.", 502);

    return new Response(ndjsonStream(async (send) => {
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let chunk;
          try { chunk = JSON.parse(payload); } catch { continue; }
          const delta = chunk?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) send({ t: delta });
          else if (Array.isArray(delta)) {
            for (const part of delta) if (part?.type === "text" && part.text) send({ t: part.text });
          }
          if (chunk?.error?.message) send({ error: chunk.error.message });
        }
      }
    }), {
      status: 200,
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return response(error instanceof Error ? error.message : "Erreur lors du traitement du message.", 400);
  }
};
