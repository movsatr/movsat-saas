# MovSat OS

Sistema operacional da MovSat para gestão da operação de rastreamento veicular.

## Stack

- **Frontend:** Vite + React 18 + TypeScript + Tailwind CSS
- **Backend:** Supabase (Postgres, Auth, RLS e Edge Functions)
- **Ícones:** lucide-react
- **Deploy:** Vercel

## Módulos

Dashboard, Associados, Rastreadores, Veículos, Ordens de Serviço, Prestadores, Estoque, Financeiro, Base Técnica, Inteligência, Automação, Tarefas e Administração.

## Perfis e permissões

Operador, Supervisor, Diretoria e Administrador. A interface controla a navegação e a disponibilidade das ações; o Supabase/RLS aplica a autorização efetiva no banco. A matriz de permissões deve permanecer alinhada entre frontend, políticas RLS e funções RPC.

## Integração Softruck V5

A integração é executada pela Edge Function `softruck-v5-api`. O navegador envia uma sessão Supabase válida; a função valida o usuário e permite a consulta somente aos perfis `diretoria` e `administrador`.

O backend consulta a rota V5 de veículos com paginação e contagem. Usuários e dispositivos são consultados separadamente pelos endpoints de associação de cada veículo:

- `/vehicles`
- `/vehicles/{vehicle_id}/associations/users`
- `/vehicles/{vehicle_id}/associations/devices`

A consulta de usuários solicita os dados necessários ao vínculo e ordena as associações por data de criação decrescente. A importação deve considerar o vínculo ativo mais recente, não reutilizar IMEI já vinculado a outra placa e bloquear a operação quando a consulta da frota estiver incompleta ou inconsistente.

As credenciais `SOFTRUCK_API_USERNAME` e `SOFTRUCK_PASSWORD` permanecem exclusivamente nos Secrets do Supabase. Nunca configurar credenciais em variáveis `VITE_*`, commits ou logs.

A tela **Associados** mantém a consulta da frota em uma seção compacta no final da página. A consulta pode ser armazenada em `softruck_fleet_cache`; consultar a frota não deve alterar os dados locais. A gravação ocorre somente quando um usuário autorizado aciona a importação e as validações prévias são aprovadas.

## Regras operacionais importantes

- A placa normalizada deve identificar um único veículo.
- Um IMEI não pode ficar vinculado a mais de uma placa.
- A conclusão de uma OS de instalação ou remoção deve manter os vínculos de veículo e rastreador consistentes.
- Movimentações de estoque devem ser registradas por operação auditável, com controle de idempotência.
- Não executar migrations em produção sem validar previamente o estado do banco e a compatibilidade com os dados existentes.

## Validação

Antes de publicar, executar:

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

A aprovação de build e testes não substitui a validação funcional de autenticação, permissões, Associados, Softruck V5, OS, Estoque e Financeiro no ambiente de preview.
