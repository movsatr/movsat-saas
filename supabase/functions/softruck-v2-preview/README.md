# Validação Softruck API pública V2 (Preview)

Esta função existe somente para validar a API pública V2 sem substituir a função atualmente usada pela aplicação em produção.

- Endpoint: `softruck-v2-preview`
- Base padrão: `https://api.softruck.com/v2`
- Login: `POST /auth/login` com `public-key`, usuário e senha.
- Paginação: `page` começa em 1; `limit` máximo 100; veículos usam `count=true`.
- Associações por veículo: `/vehicles/{vehicle_id}/associations/devices` e `/associations/users`.
- Rate limit: o cliente Preview espaça as chamadas em pelo menos 1,3 s; o token de acesso é reutilizado em memória por até 270 s.

A função aceita somente GET, exige sessão Supabase válida e perfil administrador/diretoria. Não grava dados de negócio na Softruck nem importa cadastros locais. A tela apenas guarda o resultado de consulta na tabela de cache já existente.


O Preview exige as variáveis públicas `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` configuradas exclusivamente para esta branch.
