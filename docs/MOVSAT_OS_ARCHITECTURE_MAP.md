# MovSat OS — mapa de arquitetura e auditoria inicial

> Documento vivo de entendimento do sistema. Este mapa separa comportamento observado no código de decisões que ainda precisam ser confirmadas. Não autoriza aplicar migrations, mesclar PRs ou publicar em produção.

## 1. Modelo mental do produto

O MovSat OS é um sistema operacional da MovSat, não apenas um cadastro de rastreadores. O fluxo central conecta:

1. **Identidade e acesso** — autenticação, perfil, papel e autorização.
2. **Base operacional** — associados, veículos e rastreadores.
3. **Execução de serviço** — ordens de serviço, prestadores e tarefas.
4. **Ativo e custo** — estoque, entradas, consumo, retorno e vínculo do equipamento.
5. **Receita** — financeiro, mensalidades, cobranças e inadimplência.
6. **Gestão** — dashboards, inteligência, auditoria e automações.
7. **Integrações** — Softruck V5/V2 e serviços externos.

A regra arquitetural é que uma operação relevante deve produzir efeitos coerentes nos módulos relacionados, sem duplicar regras em telas diferentes.

## 2. Mapa de módulos e dependências

| Área | Responsabilidade | Dependências críticas |
|---|---|---|
| AuthContext / AppShell | Sessão, perfil, navegação e acesso às áreas | Supabase Auth, profiles, matriz de papéis |
| Administração | Usuários, perfis e auditoria | Edge Function create-user, RPC set_user_role, profiles, atividades |
| Clientes | Cadastro e situação comercial/operacional do cliente (tabela legada `associados`) | Veículos, rastreadores, financeiro, Softruck |
| Veículos | Identidade do veículo e vínculo com associado/rastreador | Associados, rastreadores, OS |
| Rastreadores | IMEI, estado, titularidade e vínculo físico | Estoque, veículos, OS |
| Ordens de Serviço | Instalação, remoção, troca e execução | Associados, veículos, rastreadores, estoque, prestadores |
| Estoque | Saldo e movimentações de equipamentos | Rastreadores, OS, RPCs transacionais |
| Financeiro | Mensalidades, cobranças, pagamentos e atrasos | Associados, datas, recorrência |
| Tarefas / Automação | Acompanhamento e execução de rotinas | Papéis, eventos, OS, financeiro |
| Dashboards / Inteligência | Indicadores e filas de ação por papel | Consultas de todos os módulos; sem ser fonte de verdade |
| Softruck V5/V2 | Frota externa, usuários, dispositivos e telemetria | Edge Functions, paginação, normalização e importação |

## 3. Regras estruturais observadas

- A autorização não deve depender apenas de esconder botões: o banco e as funções precisam impor o mesmo limite.
- Os papéis usados no código incluem operador, supervisor, diretoria e administrador. As permissões efetivas precisam ser conferidas em conjunto com as policies/RPCs, não inferidas só pelos rótulos da interface.
- A identidade do veículo é a placa normalizada; a identidade do equipamento é o IMEI normalizado. Duplicidades precisam ser tratadas antes de importar.
- O vínculo físico de rastreador deve ser único por veículo e não pode ser transferido silenciosamente. Instalação, remoção e troca devem passar pelo fluxo operacional de OS.
- Falha de consulta à Softruck não equivale a ausência de usuário ou dispositivo. Falha deve interromper a importação; ausência confirmada pode permanecer editável.
- O estoque deve mudar por movimentação registrada, não por edição manual de saldo.
- A conclusão de OS já possui lógica transacional no banco para aplicar vínculos. Reutilizar essa lógica em vez de criar um segundo caminho.
- Datas de operação e competência precisam seguir o fuso de São Paulo; evitar misturar UTC com data local em filtros e relatórios.
- Dashboards são projeções para decisão e precisam levar o usuário ao registro que explica cada número.

## 4. Integração Softruck e PRs relacionadas

### PR #42 — consolidação atual
Branch: `fix/movsat-os-cleanup-20261230`, base `main`, draft.

Inclui centralização de datas, movimentações de estoque por RPC, tratamento fail-closed de falhas de consulta Softruck e importação de frota transacional. A migration nova ainda não foi aplicada em produção e o trabalho permanece sujeito à revisão de esquema e checks do commit atual.

### PR #32 — importação completa e vínculos externos
Propõe paginação/deduplicação mais ampla e a tabela `softruck_vehicle_links`, com múltiplos vínculos de usuário/dispositivo por veículo.

**Ponto de decisão:** essa tabela representa relações externas observadas na Softruck; não deve automaticamente virar autorização para múltiplos rastreadores fisicamente instalados no mesmo veículo. Separar histórico/associações externas de vínculo físico local. Antes de aproveitar a migration, verificar RLS, cardinalidade, sincronização com os campos legados e impacto nas funções de OS.

### PR #34 — paginação V5
Contém correção focada em usar o `count` real, percorrer páginas e interromper diante de repetição ou total incompleto. O comportamento é relevante e precisa ser comparado com a implementação atual da PR #42 para evitar perder a proteção contra importação parcial.

### PR #35 — validação V2 isolada
Cria uma Edge Function V2 separada, sem substituir a rota V5 de produção. É uma trilha de validação, não evidência suficiente para trocar a integração ativa. Manter isolada até haver comparação autenticada e documentada dos dados retornados.

**Diretriz:** não mesclar PRs inteiras por conveniência. Extrair commits/trechos úteis após comparar o comportamento com a base da #42; preservar a V5 ativa até a V2 ser comprovada.

## 5. Achados iniciais confirmados no código

### Administração
- A tela atual lista usuários, cria usuários por `create-user`, altera papéis por `set_user_role` e consulta auditoria.
- Não foi encontrado, nessa tela, fluxo administrativo de redefinição de senha, bloqueio/desativação de acesso ou recuperação assistida.
- A criação e a troca de papel precisam manter consistência entre Auth, `profiles` e auditoria. Falha ao gravar auditoria depois da alteração não deve fazer a interface apresentar a operação como totalmente auditada.

### Inteligência e indicadores
- `src/lib/insights.ts` calcula métricas com aproximações baseadas no estado atual de associados e financeiro.
- Crescimento é inferido comparando MRR atual com associados criados antes de uma data; isso não reconstrói o MRR histórico real.
- Churn é aproximado pela quantidade de associados inadimplentes, que não é a mesma coisa que cancelamento/perda de clientes.
- CAC é calculado como receita recebida dividida pelo total de clientes, sem dados de aquisição/custo comercial.
- LTV usa uma taxa de churn em percentual como divisor sem converter a unidade para proporção; além disso, inadimplência não é uma medida adequada de churn.
- Esses números não devem ser apresentados como métricas financeiras confiáveis sem redefinir fonte, período e fórmula. Até lá, rotular como estimativa ou retirar do painel executivo.

### Confirmações e exclusões
- Existe componente reutilizável `ConfirmDialog`; a presença do componente não garante que todos os fluxos de excluir/cancelar o utilizem.
- Fazer inventário por módulo das ações destrutivas e padronizar confirmação, motivo quando necessário, feedback e trilha de auditoria.
- Não substituir confirmação nativa ou modal existente sem ler o fluxo completo e suas consequências.

## 6. Plano de auditoria, na ordem

1. **Fundação e segurança:** AuthContext, matriz de permissões, RLS, RPCs, Edge Functions e gestão de sessão.
2. **Integridade operacional:** Associados, Veículos, Rastreadores e OS; cardinalidade, transições, exclusão, cancelamento e histórico.
3. **Estoque:** movimentos, idempotência, custo do equipamento e efeitos de OS.
4. **Financeiro:** ciclo de cobrança, recorrência, baixa, atraso, cancelamento, competência e conciliação.
5. **Administração:** criação, redefinição de senha, ativação/desativação, troca de perfil, prevenção de auto-bloqueio e auditoria.
6. **Tarefas e automação:** gatilhos, permissões, duplicidade, retentativas e falhas.
7. **Dashboards:** fórmula por fórmula, origem, período, filtros e ação ao clicar.
8. **Integrações e PRs:** comparar contratos V5/V2, paginação, importação completa, deduplicação e compatibilidade.
9. **Experiência:** modais, estados vazios, erros, carregamento, responsividade e consistência visual.

## 7. Critérios para considerar o sistema pronto

- Cada regra crítica tem uma única fonte de verdade.
- O banco impede estados inválidos mesmo quando a interface falha.
- Operações compostas são atômicas ou têm compensação explícita.
- Nenhuma importação parcial é apresentada como completa.
- Ações destrutivas têm confirmação e feedback inequívocos.
- Indicadores têm fórmula, período e origem explicáveis.
- Administração consegue gerir o ciclo de vida de acesso sem compartilhar senhas nem depender de intervenção manual no painel Supabase.
- PRs sobrepostas foram consolidadas sem perder comportamento útil.
- Checks e migrations foram avaliados no ambiente correto; produção só muda depois de validação controlada.

## 8. Limites desta versão

Este documento é o primeiro mapa de arquitetura e auditoria, não uma certificação de que cada linha do repositório foi revisada. O próximo ciclo deve aprofundar as regras e funções de cada módulo, confirmar o esquema real e registrar os achados com arquivo/função/migration antes de alterar código.


## 9. Auditoria da fundação — autenticação, autorização e Administração

### O que está implementado
- `AuthContext` obtém a sessão Supabase, carrega o registro em `profiles`, acompanha `onAuthStateChange` e oferece login, atualização de senha e logout.
- `get_user_role()` é uma função `SECURITY DEFINER` usada pelas policies RLS. A migration 026 restaura `EXECUTE` para `authenticated`, necessário para as policies; a execução anônima permanece revogada.
- `PAGE_ACCESS` centraliza a proteção visual das páginas. Isso não substitui RLS nem autorização nas Edge Functions.
- `set_user_role(uuid,text)` restringe a alteração de papéis a administradores e valida os quatro papéis aceitos.
- A Edge Function `create-user` valida o token com `auth.getUser()`, consulta o perfil do solicitante usando cliente administrativo e exige papel `administrador` antes de criar usuário. A chave service role permanece no servidor.

### Achado corrigido nesta etapa
A tela `Administrador` gravava a alteração de perfil via `set_user_role` e depois tentava inserir o evento diretamente em `atividades`. A migration 020 revoga a policy de INSERT para impedir que clientes forjem notificações e atividades. Como o frontend ignorava o erro do INSERT, podia exibir sucesso sem trilha de auditoria.

Correção implementada na PR #42:
- A migration `20261230190000_audit_admin_role_changes.sql` redefine `set_user_role` para atualizar o perfil e inserir a atividade dentro da mesma transação.
- A função falha de forma fechada para papel ausente/inválido, usuário-alvo inexistente e tentativa de o administrador alterar o próprio papel.
- A tela deixa de tentar inserir diretamente em `atividades` e informa que a mudança foi auditada somente após a RPC retornar sucesso.
- As permissões de execução continuam restritas a `authenticated`; a função verifica o papel do chamador no banco.

### Pontos que ainda exigem aprofundamento
1. **Concorrência de inicialização:** `initializeAuth()` e `onAuthStateChange` podem carregar o perfil em paralelo. Precisamos verificar se uma resposta antiga pode sobrescrever o estado de uma sessão mais recente e se o timeout de oito segundos é cancelado quando a consulta termina.
2. **Falha versus ausência de perfil:** `loadProfile` retorna `null` tanto para erro/timeout quanto para perfil realmente inexistente. A interface precisa distinguir falha temporária de identidade sem perfil, sem conceder acesso em nenhum dos casos.
3. **Gestão do ciclo de vida:** criação, alteração de papel e exclusão de acesso estão implementadas na PR #42 por Edge Function/RPC com validação server-side. Redefinição de senha, desativação/reativação e revogação administrativa de sessões continuam pendentes. Nunca expor service role nem manipular senha de outro usuário no cliente.
4. **Último administrador:** a PR #42 bloqueia exclusão do último administrador na Edge Function e rebaixamento do último administrador na RPC `set_user_role`. A regra precisa ser validada em ambiente controlado, inclusive sob concorrência.
5. **CORS da Edge Function:** `create-user` usa origem curinga. Avaliar allowlist dos domínios oficiais e previews necessários, sem quebrar o fluxo de autenticação.
6. **Auditoria de criação e exclusão:** `create-user` reverte o perfil e a conta Auth recém-criados quando a auditoria falha. `delete-user` registra a solicitação antes da exclusão e atualiza o evento com sucesso/falha; validar o comportamento operacional e a reconciliação de falhas parciais.
7. **Matriz de permissões:** comparar cada ação real da UI com policy/RPC correspondente. A matriz visual não é prova de autorização no banco.

### Observação de segurança
A migration 018 recriou INSERT em `atividades` e `notifications`; a migration 020 removeu essas policies novamente. O estado final deve permanecer sem INSERT direto pelo cliente. Escritas de auditoria devem passar por funções confiáveis e estreitas, como a RPC de alteração de papel.

## 10. Ciclo de vida do associado — implementação em validação

A situação comercial/operacional do associado é separada de inadimplência e situação do equipamento:

- `status`: `ativo` ou `inativo`; novos cadastros começam ativos.
- A lista de Clientes permite alterar a situação por um controle compacto, sem confundir inativação com exclusão.
- Cliente inativo não pode receber novas ordens de serviço nem novos lançamentos financeiros.
- Mensalidades recorrentes são geradas apenas para clientes ativos.
- `cobranca_desde` registra o início do ciclo vigente. Ao reativar, a data é reiniciada no fuso de São Paulo para não cobrar retroativamente meses em que o associado esteve inativo.
- Registros financeiros já existentes permanecem disponíveis para consulta, edição e baixa após a inativação.

A implementação está na migration `20261230200000_associado_lifecycle_status.sql`. Ela ainda não foi aplicada ao banco de produção; os fluxos de interface e banco só podem ser considerados validados após aplicação em ambiente controlado e testes autenticados.
