// MG Fleet — invite / update / disable a member (owner only).
// Called from Settings → Users in the app:
//   supabase.functions.invoke('invite-member', { body: { email, role, driverId, name, active } })
//
// 1. Checks that the caller is an active owner.
// 2. Saves the member row (email, role, linked driver).
// 3. Sends the Supabase invitation email if the person has no account yet.
//
// Deploy: supabase functions deploy invite-member
// Secrets (set once): supabase secrets set APP_URL=https://your-app-url
import { createClient } from "npm:@supabase/supabase-js@2";

const APP_URL = Deno.env.get("APP_URL") ?? "https://mg-fleet.pages.dev";
// the live site and its Cloudflare preview builds (<hash>.mg-fleet.pages.dev)
const allowed = (origin: string) => /^https:\/\/([a-z0-9-]+\.)?mg-fleet\.pages\.dev$/.test(origin);
let cors: Record<string, string> = {};

const ROLES = ["admin", "owner", "accountant", "driver"] as const;
const GRANTS = ["open_close", "revenue", "loan", "remit", "expenses", "payroll", "fleet", "edit_past", "reports"];
type Role = (typeof ROLES)[number];

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin") ?? "";
  cors = {
    "Access-Control-Allow-Origin": allowed(origin) ? origin : APP_URL,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const authHeader = req.headers.get("Authorization") ?? "";

  // Who is calling? (uses the caller's own token, so RLS applies)
  const asCaller = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: who } = await asCaller.auth.getUser();
  if (!who?.user) return reply(401, { error: "سجّل الدخول أولًا" });
  const { data: role } = await asCaller.rpc("my_role");
  if (role !== "admin") return reply(403, { error: "إضافة المستخدمين للحساب الرئيسي فقط" });

  let input: { email?: string; role?: Role; driverId?: string | null; ownerId?: string | null; grants?: string[]; name?: string; active?: boolean };
  try {
    input = await req.json();
  } catch {
    return reply(400, { error: "Invalid JSON" });
  }
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply(400, { error: "الإيميل غير صحيح" });
  if (!ROLES.includes(input.role as Role)) return reply(400, { error: "الدور غير صحيح" });
  const driverId = input.role === "driver" ? String(input.driverId ?? "") : null;
  if (input.role === "driver" && !driverId) return reply(400, { error: "اختر السائق المرتبط بالحساب" });
  const ownerId = input.role === "owner" ? String(input.ownerId ?? "") : null;
  if (input.role === "owner" && !ownerId) return reply(400, { error: "اختر المالك المرتبط بالحساب" });
  const grants = input.role === "accountant" ? (input.grants ?? []).filter((g) => GRANTS.includes(g)) : [];

  // Save the member as the owner (so triggers check driver link and the last-owner rule)
  const { error: saveError } = await asCaller.from("members").upsert({
    email,
    role: input.role,
    driver_id: driverId,
    owner_id: ownerId,
    grants,
    display_name: input.name?.slice(0, 120) || null,
    active: input.active !== false,
  }, { onConflict: "email" });
  if (saveError) return reply(400, { error: saveError.message });

  if (input.active === false) {
    return reply(200, { ok: true, email, invited: false, disabled: true });
  }

  // Send the invitation only if this email has no account yet
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: member } = await admin.from("members").select("user_id").eq("email", email).single();
  if (member?.user_id) return reply(200, { ok: true, email, invited: false, existing: true });

  const { error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: `${allowed(origin) ? origin : APP_URL}/login.html`,
  });
  if (inviteError) return reply(400, { error: "تم حفظ المستخدم لكن الدعوة لم تُرسل: " + inviteError.message });
  return reply(200, { ok: true, email, invited: true });
});
