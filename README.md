# KITNET ADM PRÓ

Sistema de gestão financeira, contratual e operacional de kitnets com persistência canônica em JSON versionado, verificação por hash SHA-256, operação offline-first via IndexedDB + Outbox FIFO e sincronização controlada com arquivo único oficial no Google Drive (`KITNET_ADM_PRO_BACKUP.json`).

---

## Visão Geral dos Módulos

- **Dashboard**: indicadores consolidados (Receita Bruta, Extras/Multas, Despesas Liquidadas, Resultado Líquido), ocupação, fluxo financeiro mensal, contas a vencer com liquidação rápida, alertas de vencimento/renovação (40 dias) e 6 gráficos analíticos.
- **Unidades e Contratos**: cadastro, edição, controle de disponibilidade (`Ocupada`, `Disponível`, `Manutenção`), datas de contrato e aviso automático de renovação.
- **Moradores**: vínculo com unidades, histórico de ocupação, validação de CPF, mascaramento automático na camada pública (`***.XXX.XXX-**`) e revelação pontual sob autenticação administrativa.
- **Lançamentos Financeiros**: receitas, despesas, extras/multas, contas a vencer, filtros e edição segura com fila Outbox.
- **Relatórios Gerenciais**: recortes por geral, mês, ano, unidade, morador, receitas, despesas, multas e pendências, com exportação para Excel (`.xls`) e impressão em PDF.
- **Configurações**: prazos contratuais, snapshots automáticos, status da base oficial JSON e alternância de tema claro/escuro.
- **Sincronização, Auditoria e Backups**: status de autenticação administrativa e OAuth Google Drive, fila Outbox FIFO, diagnóstico de divergências históricas, snapshots locais, exportação e restauração JSON com proteção contra regressão.

---

## Pré-requisitos e Instalação

- Node.js 20+ (ou Bun para auditoria de pacotes)

```bash
npm install
```

### Variáveis de Ambiente (`.env` / Secrets)

Consulte `.env.example`:

- `ADMIN_PASSCODE` *(opcional)*: senha administrativa do servidor. Se não estiver definida, o aplicativo exibe um fluxo de configuração inicial segura (`POST /api/auth/setup`) gravando hash `scrypt` + salt em `auth.json`.
- `SESSION_SECRET` *(opcional)*: segredo HMAC-SHA256 dos tokens de sessão administrativa (duração de 12h). Quando ausente, uma chave aleatória é gerada em memória a cada inicialização.
- `KITNET_DATA_DIR` *(opcional)*: diretório alternativo para armazenamento de `KITNET_ADM_PRO_active.json`, `KITNET_ADM_PRO_BACKUP.json`, `snapshots/` e `auth.json`.
- `APP_URL`: URL pública do aplicativo (usada em callbacks e referência de ambiente).

---

## Execução e Verificação

```bash
# Servidor de desenvolvimento (Express + Vite middlewares na porta 3000)
npm run dev

# Verificação de tipos TypeScript
npm run lint

# Build de produção do frontend
npm run build

# Execução em produção
npm run start
```

---

## Integração Google Drive e Firebase OAuth

- A autenticação Google utiliza Firebase Auth apenas como provedor de popup OAuth (`inMemoryPersistence`) com escopo restrito **`https://www.googleapis.com/auth/drive.file`**, mantendo o access token exclusivamente em memória (`src/lib/googleDriveAuth.ts`).
- A planilha Google Sheets original é mantida apenas como **referência histórica**; nenhuma gravação é feita nela.
- O backup oficial remoto utiliza exclusivamente o arquivo único **`KITNET_ADM_PRO_BACKUP.json`** na raiz do Google Drive do administrador, com:
  - busca prévia (`not_found`, `located_single`, `duplicates_found`),
  - criação inicial controlada sem sobrescrita silenciosa,
  - atualização sempre no mesmo `fileId` via multipart `PATCH`,
  - verificação otimista de concorrência (`appRevision` / `appHash`) e leitura posterior pós-gravação com conferência SHA-256.

---

## Integridade Canônica e Backup / Restauração

- Todos os backups oficiais e snapshots carregam `revision`, `lastChangeId` e `hash` SHA-256 canônico calculado sobre unidades, moradores e lançamentos ordenados deterministicamente.
- Restaurações via JSON passam por validação estrutural, conferência obrigatória de SHA-256 para arquivos oficiais `KITNET_ADM_PRO` e proteção contra regressão de revisão (`REVISION_REGRESSION_BLOCKED`, HTTP 409), exigindo snapshot prévio automático e confirmação explícita com senha administrativa para regressões excepcionais.
- Consulte [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) e [`docs/AI_RULES.md`](./docs/AI_RULES.md) para detalhes técnicos completos e procedimentos de recuperação.
