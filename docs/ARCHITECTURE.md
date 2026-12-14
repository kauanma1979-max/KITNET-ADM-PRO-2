# Arquitetura Técnica e Operação — KITNET ADM PRÓ

Este documento descreve a arquitetura consolidada, o modelo de dados canônico, o fluxo offline-first (IndexedDB + Outbox FIFO), a integração controlada com Google Drive, os controles de segurança e os procedimentos de recuperação de falhas.

---

## 1. Visão Arquitetural

- **Frontend**: React 19 + TypeScript + Vite (`src/`), estilizado com Tailwind CSS v4.
- **Backend**: Express + TypeScript (`server.ts`, `server/app.ts`, `server/store.ts`, `server/auth.ts`) rodando na porta `3000`.
- **Camada Compartilhada**: tipos canônicos e utilitários determinísticos (`shared/types.ts`, `shared/utils.ts`).
- **Armazenamento Oficial Local (Servidor)**:
  - `KITNET_ADM_PRO_active.json`: base canônica completa ativa (incluindo CPFs privados, `auditLog`, `processedIdempotencyKeys`, `snapshots`, `discrepancies`).
  - `KITNET_ADM_PRO_BACKUP.json`: arquivo oficial espelho no formato canônico `OfficialBackupJson`.
  - `snapshots/KITNET_ADM_PRO_v*.json`: snapshots versionados gerados automaticamente a cada mutação confirmada (quando `autoBackupOnMutation` está ativo) e antes de restaurações.
  - Gravações utilizam fila serializada (`serializeWrite`) e escrita atômica via arquivo temporário + `renameSync`.
- **Armazenamento Offline (Navegador)**:
  - IndexedDB (`kitnet_adm_pro_offline_v1`) com object stores para `dataset_cache`, `server_baseline` e `outbox`.

---

## 2. Modelo de Dados Canônico e Hash SHA-256

- Entidades principais: `units` (Unidades), `residents` (Moradores) e `financialTransactions` (Lançamentos Financeiros).
- A integridade é garantida por `computeCanonicalHash`:
  1. Ordena `unidades` por `idUnidade`, `moradores` por `idMorador` e `lancamentos` por `idLancamento`.
  2. Canonicaliza chaves de objetos recursivamente em ordem alfabética.
  3. Gera o digest `SHA-256` hexadecimal sobre `{ app: "KITNET_ADM_PRO", schemaVersion: 1, unidades, moradores, lancamentos }`.
- O campo `metadata.revision` (inteiro monotônico) e `metadata.lastChangeId` (`CHG-...`) identificam cada mutação confirmada e impedem regressões silenciosas.

---

## 3. Fluxo Offline-First, Outbox FIFO e Reconciliação

1. **Enfileiramento (`src/App.tsx`, `src/lib/outbox.ts`)**:
   - Toda mutação gera um `operationId` (UUID), `changeId`, `idempotencyKey`, `baseHash` atual e `sequence` monotônico (`maxExistingSeq + 1`).
   - A operação é gravada no IndexedDB (`status: 'pending'`) e aplicada otimisticamente ao cache local via `applySingleOutboxOperationToDataset` (`src/lib/outboxProjection.ts`).
2. **Processamento Estrito FIFO (`src/App.tsx` -> `syncOutboxQueue`)**:
   - Fila ordenada por `sequence`.
   - Bloqueio estrito por barreira: operações `conflict` ou `failed` impedem o avanço de operações posteriores dependentes.
   - Propagações de IDs temporários (`TMP-UNIT-...`, `TMP-RES-...`, `TMP-TX-...`) substituem automaticamente referências dependentes em operações futuras quando o servidor devolve o ID definitivo (`UNI-xxxx`, `MOR-xxxx`, `FIN-xxxx`).
3. **Ciclo Servidor + Google Drive (`src/lib/outboxDriveOrchestrator.ts`)**:
   - Fase 1 (Servidor): envia mutação autenticada com cabeçalhos `X-Idempotency-Key`, `X-Change-Id` e `X-Base-Hash`. Ao confirmar, marca `serverSynced: true` e `syncedRevision`.
   - Fase 2 (Google Drive): se houver sessão Drive válida e `registeredFileRef`, executa `syncBackupToRegisteredDriveFile`. Se o token expirar (`401`), o servidor já está atualizado e a operação permanece na fila com `driveSyncStatus: 'paused_auth'` sem reenviar a mutação ao servidor. Se faltar `registeredFileRef`, fica marcada como `reconciliation_required`.
4. **Recuperação após F5 / Queda de Aba (`src/lib/startupReconciliation.ts`)**:
   - Na inicialização, `reconcileStartupDataset` compara revisão e SHA-256 entre servidor, cache IndexedDB e fila Outbox pendente.
   - Operações presas em `syncing` são rebaixadas para `pending` na leitura do IndexedDB (`recoverInterruptedOutboxOperations`).
   - Se o cache local estiver em revisão inferior ou íntegro atrás do servidor sem pendências compatíveis, o servidor prevalece; se houver pendências válidas, o estado é projetado sobre a baseline íntegra mais recente (`applyOutboxOperationsToDataset`).

---

## 4. Integração Google Drive e Firebase OAuth

- **Escopo**: exclusivamente `https://www.googleapis.com/auth/drive.file`.
- **Persistência de Tokens**: `inMemoryPersistence` no Firebase Auth + estado em memória no `googleDriveAuth.ts`. Nenhum token OAuth é salvo em `localStorage`, `sessionStorage` ou IndexedDB.
- **Localização e Criação (`googleDriveBackupLocator.ts`, `googleDriveBackupCreator.ts`)**:
  - Busca arquivos não excluídos na raiz com `name = 'KITNET_ADM_PRO_BACKUP.json'`.
  - Se houver 0 arquivos: entra em `not_found`, exigindo confirmação explícita para criação inicial segura (com releitura prévia anti-duplicidade e verificação SHA-256 pós-gravação).
  - Se houver 2+ arquivos: entra em `duplicates_found` e bloqueia gravações automáticas até seleção manual do administrador.
- **Sincronização Segura (`googleDriveBackupSync.ts`)**:
  - Sempre lê os metadados e o conteúdo remoto do `fileId` registrado antes de gravar.
  - Compara `appRevision` / `appHash` com `lastKnownDriveRevision` e com a revisão local.
  - Em caso de divergência remota (`remote_ahead`, `divergent`), bloqueia a sobrescrita e expõe resolução não destrutiva (`keepLocal` ou `adoptRemote` com snapshot automático prévio).
  - Após `PATCH`, executa leitura posterior (`readDriveBackupById`) e valida revisão, `changeId` e `SHA-256`.

---

## 5. Modelo de Segurança

- **Separação de Autenticação**: `ADMIN_PASSCODE` / `auth.json` (`scrypt` + comparação em tempo constante) controla a API administrativa (`/api/units`, `/api/residents`, `/api/transactions`, `/api/discrepancies`, `/api/settings`, `/api/backup/*`, `/api/residents/:id/reveal-cpf`), totalmente separado do OAuth Google Drive do navegador.
- **Sessões Administrativas**: tokens assinados com `HMAC-SHA256` válidos por 12 horas (`requireAuth`).
- **Rate Limiting**: `createAuthRateLimiter` limita tentativas falhas em `/api/auth/setup`, `/api/auth/login`, `/api/residents/:id/reveal-cpf` e confirmações de regressão em `/api/backup/restore` (10 falhas em 15 minutos por IP -> HTTP `429` com `Retry-After`).
- **Proteção de PII**: CPFs são mascarados em `GET /api/data` (`***.XXX.XXX-**`), logs de auditoria, inspeção de Outbox e erros sanitizados (`sanitizeServerError` / `sanitizeOutboxText`). A revelação do CPF completo exige senha administrativa via `POST /api/residents/:id/reveal-cpf`.
- **Validação e Integridade**: validação rigorosa de datas ISO (`YYYY-MM-DD`), valores positivos, URLs `https://`, integridade referencial de unidades/moradores, unicidade de IDs e verificação obrigatória de hash SHA-256 em backups oficiais `KITNET_ADM_PRO`.
- **Hardening HTTP**: cabeçalhos `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cache-Control: no-store` em `/api/*`, `x-powered-by` desabilitado e bloqueio explícito `403` para `/server` e `/assets/aistudio`.

---

## 6. Procedimentos de Recuperação Operacional

1. **Após F5 ou fechamento do navegador com Outbox pendente**:
   - Reabra o app; a Outbox será recuperada do IndexedDB em ordem FIFO.
   - Se solicitado, desbloqueie a sessão administrativa e/ou reconecte o Google Drive; a fila retoma automaticamente sem duplicar gravações (`idempotencyKey`).
2. **Operação marcada como `serverSynced: true` e pendente no Drive**:
   - Reconecte o Google Drive e garanta que `KITNET_ADM_PRO_BACKUP.json` esteja localizado (`registeredFileRef`).
   - Acione "Sincronizar Agora"; apenas a fase remota do Drive será concluída.
3. **Conflito no Google Drive (`remote_ahead` ou `divergent`)**:
   - Utilize o painel de Comparação Remota na aba Sincronização para decidir entre **Manter Base Local** (envia base local após leitura de conferência) ou **Adotar Base Remota** (cria snapshot de segurança local antes de restaurar a revisão do Drive).
4. **Arquivos duplicados no Google Drive (`duplicates_found`)**:
   - Selecione manualmente o `fileId` oficial no modal/painel de duplicidade e arquive/remova os arquivos excedentes no Google Drive.
5. **Restauração de emergência com regressão de revisão**:
   - Carregue o arquivo JSON validado na aba Backups; diante do bloqueio `REVISION_REGRESSION_BLOCKED`, confirme com a senha administrativa e motivo de auditoria. Um snapshot pré-restauração será salvo automaticamente antes da aplicação.
