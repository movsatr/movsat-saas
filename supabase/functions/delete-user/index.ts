import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Método não permitido." }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse({ error: "Configuração do Supabase incompleta na Edge Function." }, 500);
    }

    const authorization = req.headers.get("Authorization");
    if (!authorization) return jsonResponse({ error: "Usuário não autenticado." }, 401);

    const supabaseUser = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user: caller }, error: authError } = await supabaseUser.auth.getUser();
    if (authError || !caller) return jsonResponse({ error: "Sessão inválida ou expirada." }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });

    const { data: callerProfile, error: callerProfileError } = await admin
      .from("profiles").select("id, name, role").eq("id", caller.id).maybeSingle();
    if (callerProfileError) return jsonResponse({ error: "Não foi possível validar as permissões." }, 500);
    if (callerProfile?.role !== "administrador") {
      return jsonResponse({ error: "Apenas administradores podem excluir usuários." }, 403);
    }

    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return jsonResponse({ error: "Solicitação inválida." }, 400); }
    const targetId = String(body.userId ?? "").trim();
    if (!targetId) return jsonResponse({ error: "Informe o usuário que será excluído." }, 400);
    if (targetId === caller.id) {
      return jsonResponse({ error: "O administrador não pode excluir o próprio acesso." }, 400);
    }

    const { data: target, error: targetError } = await admin
      .from("profiles").select("id, name, email, role, created_at, updated_at").eq("id", targetId).maybeSingle();
    if (targetError) return jsonResponse({ error: "Não foi possível localizar o usuário." }, 500);
    if (!target) return jsonResponse({ error: "Usuário não encontrado." }, 404);

    if (target.role === "administrador") {
      const { count, error: countError } = await admin
        .from("profiles").select("id", { count: "exact", head: true }).eq("role", "administrador");
      if (countError) return jsonResponse({ error: "Não foi possível validar a quantidade de administradores." }, 500);
      if ((count ?? 0) <= 1) {
        return jsonResponse({ error: "O último administrador ativo não pode ser excluído." }, 409);
      }
    }

    // O evento é gravado antes da exclusão para preservar a trilha mesmo
    // quando o Auth remove o perfil associado. A descrição é atualizada se falhar.
    const auditDescription = `Exclusão do acesso de ${target.name} (${target.email}) solicitada.`;
    const { data: audit, error: auditError } = await admin.from("atividades").insert({
      tipo: "usuario_exclusao_solicitada",
      descricao: auditDescription,
      modulo: "administrador",
      usuario_id: caller.id,
      usuario_name: callerProfile.name || caller.email || "Administrador",
    }).select("id").single();
    if (auditError || !audit) {
      return jsonResponse({ error: "Não foi possível registrar a auditoria. Nenhuma exclusão foi realizada." }, 500);
    }

    // Primeiro remove o perfil: o trigger do banco serializa exclusões e
    // impede a remoção concorrente do último administrador antes de tocar no Auth.
    const { error: profileDeleteError } = await admin.from("profiles").delete().eq("id", targetId);
    if (profileDeleteError) {
      await admin.from("atividades").update({
        tipo: "usuario_exclusao_falhou",
        descricao: `Falha ao excluir o perfil de acesso de ${target.name} (${target.email}, ID ${targetId}): ${profileDeleteError.message}`,
      }).eq("id", audit.id);
      return jsonResponse({ error: profileDeleteError.message.includes("last administrator")
        ? "O último administrador ativo não pode ser excluído."
        : `Não foi possível excluir o perfil de acesso: ${profileDeleteError.message}` }, 409);
    }

    const { error: deleteAuthError } = await admin.auth.admin.deleteUser(targetId);
    if (deleteAuthError) {
      // Se o Auth falhar, restaura o perfil completo para não deixar a conta
      // parcialmente excluída nem perder o acesso do usuário.
      const { error: restoreError } = await admin.from("profiles").insert({
        id: target.id,
        name: target.name,
        email: target.email,
        role: target.role,
        created_at: target.created_at,
        updated_at: target.updated_at,
      });
      await admin.from("atividades").update({
        tipo: restoreError ? "usuario_exclusao_parcial" : "usuario_exclusao_falhou",
        descricao: restoreError
          ? `Falha ao excluir Auth de ${target.name} (${target.email}, ID ${targetId}) e falha ao restaurar perfil: ${restoreError.message}`
          : `Falha ao excluir Auth de ${target.name} (${target.email}, ID ${targetId}); perfil restaurado: ${deleteAuthError.message}`,
      }).eq("id", audit.id);
      return jsonResponse({
        error: restoreError
          ? "Falha ao excluir o acesso e restaurar o perfil. É necessária conferência administrativa."
          : `Não foi possível excluir o usuário: ${deleteAuthError.message}`,
      }, 500);
    }

    const { error: auditUpdateError } = await admin.from("atividades").update({
      tipo: "usuario_excluido",
      descricao: `Usuário ${target.name} (${target.email}) excluído pelo administrador.`,
    }).eq("id", audit.id);
    if (auditUpdateError) {
      return jsonResponse({ success: true, auditWarning: "Usuário excluído; não foi possível atualizar o registro de auditoria." }, 200);
    }

    return jsonResponse({ success: true, message: "Usuário excluído com sucesso." });
  } catch (error) {
    console.error("delete-user:", error);
    return jsonResponse({ error: error instanceof Error ? error.message : "Erro interno ao excluir usuário." }, 500);
  }
});
