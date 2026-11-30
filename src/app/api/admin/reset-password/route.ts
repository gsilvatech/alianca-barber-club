import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } },
);

const BARBER_ROLES = ["barber", "barbers"];
const CLIENT_ROLES = ["client", "cliente"];

async function canBarberManageClient(barberUserId: string, clientId: string) {
  const { data: barber, error: barberError } = await supabaseAdmin
    .from("barbers")
    .select("id")
    .eq("user_id", barberUserId)
    .maybeSingle();

  if (barberError || !barber) return false;

  const [{ data: plan }, { data: appointment }] = await Promise.all([
    supabaseAdmin
      .from("client_plans")
      .select("id")
      .eq("barber_id", barber.id)
      .eq("client_id", clientId)
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from("appointments")
      .select("id")
      .eq("barber_id", barber.id)
      .eq("client_id", clientId)
      .limit(1)
      .maybeSingle(),
  ]);

  return Boolean(plan || appointment);
}

export async function POST(request: Request) {
  try {
    const { userId, actionType } = await request.json();

    if (
      typeof userId !== "string" ||
      !["whatsapp_link", "temporary_password"].includes(actionType)
    ) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }

    const supabase = await createServerSupabaseClient();
    const {
      data: { user: requestingUser },
    } = await supabase.auth.getUser();

    if (!requestingUser) {
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    }

    const { data: requesterProfile, error: requesterError } =
      await supabaseAdmin
        .from("profiles")
        .select("role")
        .eq("id", requestingUser.id)
        .single();

    if (
      requesterError ||
      !requesterProfile ||
      (requesterProfile.role !== "admin" &&
        !BARBER_ROLES.includes(requesterProfile.role))
    ) {
      return NextResponse.json({ error: "Acesso negado" }, { status: 403 });
    }

    if (BARBER_ROLES.includes(requesterProfile.role)) {
      const { data: clientProfile, error: clientError } = await supabaseAdmin
        .from("profiles")
        .select("role")
        .eq("id", userId)
        .single();

      if (clientError || !CLIENT_ROLES.includes(clientProfile?.role ?? "")) {
        return NextResponse.json(
          { error: "Cliente não encontrado" },
          { status: 404 },
        );
      }

      if (!(await canBarberManageClient(requestingUser.id, userId))) {
        return NextResponse.json(
          { error: "Você só pode redefinir a senha dos seus clientes." },
          { status: 403 },
        );
      }
    }

    // EXTRAI A ORIGEM (Pega http://localhost:3000 ou https://aliancabarberclub.com.br automaticamente)
    const origin = new URL(request.url).origin;

    const { data: userAuth, error: userError } =
      await supabaseAdmin.auth.admin.getUserById(userId);

    if (userError || !userAuth?.user?.email) {
      return NextResponse.json(
        { error: "Usuário ou e-mail não encontrado no sistema." },
        { status: 404 },
      );
    }

    const userEmail = userAuth.user.email;

    if (actionType === "whatsapp_link") {
      const { data, error } = await supabaseAdmin.auth.admin.generateLink({
        type: "recovery",
        email: userEmail,
        options: { redirectTo: `${origin}/atualizar-senha` },
      });

      if (error)
        return NextResponse.json({ error: error.message }, { status: 400 });

      return NextResponse.json({ link: data.properties.action_link });
    }
    
    // 3. Forçar Senha Provisória
    if (actionType === "temporary_password") {
      const temporaryPassword = `Tmp-${randomBytes(12).toString("base64url")}`;
      const { error: authError } =
        await supabaseAdmin.auth.admin.updateUserById(userId, {
          password: temporaryPassword,
        });

      if (authError)
        return NextResponse.json({ error: authError.message }, { status: 400 });

      // Atualiza a tabela pública de perfis marcando que ele DEVE mudar a senha ao entrar
      await supabaseAdmin
        .from("profiles")
        .update({ require_password_change: true })
        .eq("id", userId);

      return NextResponse.json({
        success: true,
        temporaryPassword,
      });
    }

    return NextResponse.json({ error: "Ação inválida" }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
