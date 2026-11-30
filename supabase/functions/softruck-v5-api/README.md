# Integração Softruck API v2 (somente leitura)

A Edge Function `softruck-v5-api` usa a autenticação oficial da API v2:

1. `POST /v2/auth/login` com o cabeçalho `public-key` e as credenciais no corpo JSON.
2. Usa o `token` retornado como `Authorization: Bearer ...` nas consultas.
3. Consulta veículos, dispositivos, usuários e associações de veículos com dispositivos/usuários.

## Secrets do Supabase

- `SOFTRUCK_API_USERNAME`
- `SOFTRUCK_PASSWORD`
- `SOFTRUCK_API_PUBLIC_KEY` (ou `SOFTRUCK_API_TOKEN` como compatibilidade para a public-key)
- `SOFTRUCK_API_BASE_URL` (opcional; padrão `https://api.softruck.com/v2`)

As credenciais ficam somente no Supabase. Não colocar tokens ou senhas em variáveis `VITE_*`, no GitHub ou nos logs.

## Segurança e escopo

- Consultas GET somente leitura.
- Exige sessão Supabase válida e perfil `administrador` ou `diretoria`.
- Não cria, edita ou exclui cadastros locais e não envia comandos à Softruck.
- Os vínculos de dispositivos e usuários são obtidos pelas rotas oficiais de associação por veículo.
