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
  if (!member?.active) return reply({ error: "Your access to this business is not active." }, 403);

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

  if (input.action === "complete-invite") {
    const fullName = typeof input.full_name === "string" ? input.full_name.trim() : "";
    if (fullName.length < 2 || fullName.length > 100) {
      return reply({ error: "Enter a name between 2 and 100 characters." }, 400);
    }
    const { error } = await admin.from("team_members")
      .update({ full_name: fullName })
      .eq("owner_id", member.owner_id)
      .eq("user_id", user.id);
    if (error) return reply({ error: error.message }, 500);
    return reply({ ok: true });
  }

  if (!["owner", "manager"].includes(member.role)) {
    return reply({ error: "Only an active owner or manager can manage the team." }, 403);
  }

  if (input.action === "invite") {
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const role = input.role;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter a valid email address." }, 400);
    if (role !== "staff" && role !== "manager") return reply({ error: "Choose staff or manager." }, 400);

    const siteUrl = Deno.env.get("APP_SITE_URL");
    if (!siteUrl) return reply({ error: "Set the APP_SITE_URL function secret to your deployed app URL." }, 500);
    let redirectTo: URL;
    try {
      redirectTo = new URL(siteUrl);
      if (redirectTo.protocol !== "https:" && !(redirectTo.protocol === "http:" && redirectTo.hostname === "localhost")) {
        throw new Error("Use HTTPS.");
      }
    } catch {
      return reply({ error: "APP_SITE_URL must be a valid HTTPS app URL." }, 500);
    }
    redirectTo.searchParams.set("invite", "1");

    const { data: existing, error: lookupError } = await admin.from("team_members")
      .select("user_id, owner_id, active")
      .eq("email", email)
      .maybeSingle();
    if (lookupError) return reply({ error: lookupError.message }, 500);
    if (existing) {
      if (existing.active) return reply({ error: "That person is already on a team." }, 409);
      if (existing.owner_id !== member.owner_id) {
        return reply({ error: "That account belongs to another business." }, 409);
      }

      const { error: emailError } = await caller.auth.resetPasswordForEmail(email, {
        redirectTo: redirectTo.toString(),
      });
      if (emailError) return reply({ error: emailError.message }, 400);

      const { error: unbanError } = await admin.auth.admin.updateUserById(existing.user_id, {
        ban_duration: "none",
      });
      if (unbanError) return reply({ error: `Setup email sent, but login access could not be restored: ${unbanError.message}` }, 500);

      const { error: restoreError } = await admin.from("team_members")
        .update({ active: true, role })
        .eq("owner_id", member.owner_id)
        .eq("user_id", existing.user_id);
      if (restoreError) return reply({ error: `Setup email sent, but team access could not be restored: ${restoreError.message}` }, 500);
      return reply({ ok: true, reinvited: true });
    }

    const { data: invitation, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo: redirectTo.toString(),
    });
    if (inviteError) return reply({ error: inviteError.message }, 400);
    if (!invitation.user) return reply({ error: "Supabase did not return the invited account." }, 502);

    const { error: insertError } = await admin.from("team_members").insert({
      owner_id: member.owner_id,
      user_id: invitation.user.id,
      email,
      role,
    });
    if (insertError) return reply({ error: `Invitation was sent, but team access could not be saved: ${insertError.message}` }, 500);
    return reply({ ok: true });
  }

  const targetId = typeof input.user_id === "string" ? input.user_id : "";
  if (!targetId || targetId === user.id) return reply({ error: "Choose another team member." }, 400);

  const { data: target, error: targetError } = await admin.from("team_members")
    .select("user_id, role, active")
    .eq("owner_id", member.owner_id)
    .eq("user_id", targetId)
    .maybeSingle();
  if (targetError) return reply({ error: targetError.message }, 500);
  if (!target || target.role === "owner") return reply({ error: "That team member cannot be changed." }, 404);

  if (input.action === "set-role") {
    if (!target.active) return reply({ error: "Send a new setup email to restore this person's access." }, 409);
    if (input.role !== "manager" && input.role !== "staff") return reply({ error: "Choose staff or manager." }, 400);
    const { error } = await admin.from("team_members")
      .update({ role: input.role })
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
    const { error: banError } = await admin.auth.admin.updateUserById(targetId, {
      ban_duration: "876000h",
    });
    if (banError) return reply({ error: `Access was removed, but login could not be disabled: ${banError.message}` }, 500);
    return reply({ ok: true });
  }

  return reply({ error: "Unknown team action." }, 400);
});
