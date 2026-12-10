const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export default async () => {
  const models = (process.env.OPENROUTER_MODELS || "openai/gpt-4o-mini")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);

  const configured = Boolean(
    process.env.OPENROUTER_API_KEY &&
    process.env.SUPABASE_URL &&
    process.env.SUPABASE_ANON_KEY
  );

  return json({
    provider: "OpenRouter",
    connected: configured,
    models,
    message: configured
      ? "Bakus AI est configuré."
      : "Il manque une ou plusieurs variables d'environnement Netlify.",
  }, configured ? 200 : 503);
};
