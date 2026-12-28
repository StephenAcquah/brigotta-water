import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return reply({ error: "Use POST." }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return reply({ error: "Team service is not configured." }, 500);

  const authorization = request.headers.get("Authorization");
  if (!authorization) return reply({ error: "Sign in first." }, 401);

  const caller = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) return reply({ error: "Your session has expired. Sign in again." }, 401);

  const { data: member, error: memberError } = await admin.from("team_members")
    .select("owner_id, role, active")
    .eq("user_id", user.id)
    .maybeSingle();
  if (memberError) return reply({ error: memberError.message }, 500);
  if (!member?.active || !["owner", "manager"].includes(member.role)) {
    return reply({ error: "Only an active owner or manager can manage the team." }, 403);
  }

  let rawInput: unknown;
  try {
    rawInput = await request.json();
  } catch {
    return reply({ error: "Request body must be valid JSON." }, 400);
  }
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return reply({ error: "Request body must be a JSON object." }, 400);
  }
  const input = rawInput as Record<string, unknown>;

  if (input.action === "invite") {
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const role = input.role;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter a valid email address." }, 400);
    if (role !== "staff" && role !== "manager") return reply({ error: "Choose staff or manager." }, 400);

    const { data: existing, error: lookupError } = await admin.from("team_members")
      .select("user_id, active")
      .eq("email", email)
      .maybeSingle();
    if (lookupError) return reply({ error: lookupError.message }, 500);
    if (existing) {
      return reply({ error: existing.active ? "That person is already on a team." : "That account was removed; restore it from the team list." }, 409);
    }

    const { data: invitation, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email);
    if (inviteError) return reply({ error: inviteError.message }, 400);
    if (!invitation.user) return reply({ error: "Supabase did not return the invited account." }, 502);

    const { error: insertError } = await admin.from("team_members").insert({
      owner_id: member.owner_id,
      user_id: invitation.user.id,
      email,
      role,
    });
    if (insertError) return reply({ error: `Invitation was sent, but team access could not be saved: ${insertError.message}` }, 500);
    return reply({ ok: true });c
  }

  const targetId = typeof input.user_id === "string" ? input.user_id : "";
  if (!targetId || targetId === user.id) return reply({ error: "Choose another team member." }, 400);

  const { data: target, error: targetError } = await admin.from("team_members")
    .select("user_id, role")
    .eq("owner_id", member.owner_id)
    .eq("user_id", targetId)
    .maybeSingle();
  if (targetError) return reply({ error: targetError.message }, 500);
  if (!target || target.role === "owner") return reply({ error: "That team member cannot be changed." }, 404);

  if (input.action === "set-role") {
    if (input.role !== "manager" && input.role !== "staff") return reply({ error: "Choose staff or manager." }, 400);
    const { error } = await admin.from("team_members")
      .update({ role: input.role, active: true })
      .eq("owner_id", member.owner_id)
      .eq("user_id", targetId);
    if (error) return reply({ error: error.message }, 500);
    return reply({ ok: true });
  }

  if (input.action === "remove") {
    const { error } = await admin.from("team_members")
      .update({ active: false })
      .eq("owner_id", member.owner_id)
      .eq("user_id", targetId);
    if (error) return reply({ error: error.message }, 500);
    return reply({ ok: true });
  }

  return reply({ error: "Unknown team action." }, 400);
});
