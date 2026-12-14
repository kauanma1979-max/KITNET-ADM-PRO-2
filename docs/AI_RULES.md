# Regras Permanentes do Projeto — KITNET ADM PRÓ

Este documento define as diretrizes permanentes de engenharia, dados, segurança e operação do aplicativo **KITNET ADM PRÓ**. Nenhuma alteração futura no repositório deve violar estas regras sem autorização explícita do responsável pelo projeto.

---

## 1. Preservação Integral de Funcionalidades e Regras de Negócio

- Preservar integralmente os sete módulos do sistema: **Dashboard**, **Unidades e Contratos**, **Moradores**, **Lançamentos Financeiros**, **Relatórios Gerenciais**, **Configurações** e **Sincronização / Auditoria / Backups**.
- Manter intactas todas as fórmulas financeiras (`Receita Bruta = D7`, `Extras e Multas = E7`, `Despesas = F7`, `Resultado Líquido = G7`), reconstrução de contas a vencer, fluxo mensal, regra de aviso de renovação com 40 dias de antecedência e validação de CPF.
- Não remover, simplificar ou substituir fluxos existentes por dados simulados (*mock*).

## 2. Banco Oficial: `KITNET_ADM_PRO_BACKUP.json` no Google Drive

- A arquitetura oficial de armazenamento adota o arquivo JSON único **`KITNET_ADM_PRO_BACKUP.json`** no Google Drive como fonte oficial (com camada JSON canônica versionada, hash SHA-256, revisões e snapshots de segurança no servidor).
- Manter compatibilidade integral do formato canônico de exportação e restauração (`KITNET_ADM_PRO_BACKUP.json`).

## 3. Google Sheets Apenas como Referência Histórica

- A planilha Google Sheets original é **exclusivamente referência histórica** dos dados importados, estrutura e regras de negócio extraídas.
- **É proibido** gravar, inserir linhas, atualizar células, excluir registros ou condicionar a abertura e operação do aplicativo à disponibilidade da Google Sheets API.

## 4. Autenticação, Segurança, Sincronização, IndexedDB e Outbox

- Preservar a proteção de dados pessoais (mascaramento de CPF na camada pública `***.XXX.XXX-**` e exigência de `ADMIN_PASSCODE` no servidor para revelação completa via `/api/residents/:id/reveal-cpf`), além do bloqueio de exposição direta de diretórios internos (`/server`, `/assets/aistudio`).
- Preservar o armazenamento offline local em **IndexedDB**, a fila persistente **Outbox** com idempotência, controle de revisão/hash (`baseHash`, `changeId`), resolução de conflitos e geração de *snapshots*.

## 5. Proteção de Dados Históricos e Relacionamentos

- Não alterar, apagar ou sobrescrever os dados históricos preservados (**2 unidades**, **2 moradores**, **152 lançamentos financeiros**, **6 divergências de auditoria** e vínculos entre moradores e unidades) sem autorização expressa.
- Manter grafias e registros originais preservados, aplicando normalizações apenas de forma não destrutiva em filtros, categorias e gráficos.

## 6. Alterações Mínimas e Testes Obrigatórios

- Realizar alterações cirúrgicas e mínimas estritamente necessárias ao objetivo solicitado, sem refatorações não solicitadas em módulos funcionais.
- Executar verificação de tipagem (`npm run lint` / `tsc --noEmit`), build (`npm run build`) e testes funcionais não-destrutivos antes de considerar qualquer alteração concluída.

## 7. Proibição de Publicação sem Autorização

- **Nunca publicar, implantar ou executar deploy** em ambientes externos ou de produção sem autorização explícita do usuário.
