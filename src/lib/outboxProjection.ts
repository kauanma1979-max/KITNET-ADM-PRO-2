import type {
  AppSettings,
  CanonicalDatasetPublic,
  CounterpartyType,
  FinancialTransaction,
  OutboxOperation,
  Resident,
  ResidentStatus,
  TransactionStatus,
  TransactionType,
  Unit,
  UnitAvailability,
} from '../../shared/types.ts';
import {
  addDaysISO,
  inferCategory,
  maskCpf,
  normalizeCounterpartyLabel,
  normalizeDescriptionLabel,
  validateCpf,
} from '../../shared/utils.ts';

export function createTempEntityId(
  entityType: 'unit' | 'resident' | 'transaction',
  operationId: string
): string {
  const prefix =
    entityType === 'unit' ? 'UNI' : entityType === 'resident' ? 'MOR' : 'FIN';
  const suffix = operationId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase() || 'TEMP';
  return `${prefix}-OFF-${suffix}`;
}

export function applySingleOutboxOperationToDataset(
  dataset: CanonicalDatasetPublic,
  op: OutboxOperation
): CanonicalDatasetPublic {
  const now = op.createdAt || new Date().toISOString();
  const payload = op.payload || {};

  if (op.entityType === 'unit') {
    if (op.action === 'create') {
      const targetId =
        op.serverEntityId ||
        op.tempEntityId ||
        op.entityId ||
        createTempEntityId('unit', op.operationId);

      if (dataset.units.some((u) => u.idUnidade === targetId)) {
        return dataset;
      }

      const numeroKitnet = Number(payload.numeroKitnet) || dataset.units.length + 1;
      const codigoExibicao =
        typeof payload.codigoExibicao === 'string' && payload.codigoExibicao.trim()
          ? payload.codigoExibicao.trim()
          : `Kitnet ${String(numeroKitnet).padStart(2, '0')}`;
      const fimContrato =
        typeof payload.fimContrato === 'string' ? payload.fimContrato : now.slice(0, 10);
      const diaVencimento = Number(payload.diaVencimento) || 10;

      const newUnit: Unit = {
        idUnidade: targetId,
        numeroKitnet,
        numeroKitnetRaw: numeroKitnet,
        codigoExibicao,
        metragem:
          typeof payload.metragem === 'string' && payload.metragem.trim()
            ? payload.metragem.trim()
            : '28 m²',
        valorAluguel: Number(payload.valorAluguel) || 0,
        valorAluguelRaw: Number(payload.valorAluguel) || 0,
        inicioContrato:
          typeof payload.inicioContrato === 'string' ? payload.inicioContrato : now.slice(0, 10),
        fimContrato,
        tempoRestanteRaw: null,
        dataAvisoRenovacao: addDaysISO(
          fimContrato,
          -(dataset.settings?.diasAvisoRenovacao || 40)
        ),
        dataAvisoRenovacaoRaw: null,
        diaVencimento,
        diaVencimentoRaw: `Dia ${diaVencimento}`,
        disponibilidade: (payload.disponibilidade as UnitAvailability) || 'Disponível',
        observacoes: typeof payload.observacoes === 'string' ? payload.observacoes.trim() : '',
        observacoesQualidade: [],
        sourceRow: null,
        dataCriacao: now,
        dataAtualizacao: now,
        origemRegistro: 'app_web',
      };

      return {
        ...dataset,
        units: [...dataset.units, newUnit],
      };
    }

    if (op.action === 'update' && op.entityId) {
      let updatedUnitLabel: string | null = null;
      const units = dataset.units.map((u) => {
        if (u.idUnidade !== op.entityId) return u;
        const nextFim =
          typeof payload.fimContrato === 'string' ? payload.fimContrato : u.fimContrato;
        const nextLabel =
          typeof payload.codigoExibicao === 'string'
            ? payload.codigoExibicao.trim()
            : u.codigoExibicao;
        if (nextLabel !== u.codigoExibicao) {
          updatedUnitLabel = nextLabel;
        }
        return {
          ...u,
          numeroKitnet:
            payload.numeroKitnet !== undefined ? Number(payload.numeroKitnet) : u.numeroKitnet,
          codigoExibicao: nextLabel,
          metragem:
            typeof payload.metragem === 'string' ? payload.metragem.trim() : u.metragem,
          valorAluguel:
            payload.valorAluguel !== undefined ? Number(payload.valorAluguel) : u.valorAluguel,
          inicioContrato:
            typeof payload.inicioContrato === 'string'
              ? payload.inicioContrato
              : u.inicioContrato,
          fimContrato: nextFim,
          dataAvisoRenovacao: addDaysISO(
            nextFim,
            -(dataset.settings?.diasAvisoRenovacao || 40)
          ),
          diaVencimento:
            payload.diaVencimento !== undefined ? Number(payload.diaVencimento) : u.diaVencimento,
          disponibilidade:
            (payload.disponibilidade as UnitAvailability) ?? u.disponibilidade,
          observacoes:
            typeof payload.observacoes === 'string' ? payload.observacoes.trim() : u.observacoes,
          dataAtualizacao: now,
        };
      });

      const residents = updatedUnitLabel
        ? dataset.residents.map((r) =>
            r.idUnidade === op.entityId ? { ...r, unidadeLabel: updatedUnitLabel! } : r
          )
        : dataset.residents;

      return {
        ...dataset,
        units,
        residents,
      };
    }
  }

  if (op.entityType === 'resident') {
    if (op.action === 'create') {
      const targetId =
        op.serverEntityId ||
        op.tempEntityId ||
        op.entityId ||
        createTempEntityId('resident', op.operationId);

      if (dataset.residents.some((r) => r.idMorador === targetId)) {
        return dataset;
      }

      const requestedUnitId =
        typeof payload.idUnidade === 'string' && payload.idUnidade.trim()
          ? payload.idUnidade
          : null;
      const unit = requestedUnitId
        ? dataset.units.find((u) => u.idUnidade === requestedUnitId)
        : undefined;
      const resolvedUnitId = unit ? unit.idUnidade : null;
      const unidadeLabel = unit ? unit.codigoExibicao : 'Sem unidade vinculada';
      const rawCpf = typeof payload.cpf === 'string' ? payload.cpf : '';
      const resStatus = (payload.status as ResidentStatus) || 'Ativo';
      const dataInicio =
        typeof payload.dataInicio === 'string' && payload.dataInicio
          ? payload.dataInicio
          : now.slice(0, 10);

      // Strictly never store unmasked `cpf` in public dataset or IndexedDB cache
      const newResident: Resident = {
        idMorador: targetId,
        nome: typeof payload.nome === 'string' ? payload.nome.trim() : 'Morador',
        cpfMasked: rawCpf ? maskCpf(rawCpf) : '***.***.***-**',
        cpfValid: rawCpf ? validateCpf(rawCpf) : false,
        idUnidade: resolvedUnitId,
        unidadeLabel,
        pastaGoogleDrive:
          typeof payload.pastaGoogleDrive === 'string' ? payload.pastaGoogleDrive.trim() : '',
        dataInicio,
        status: resStatus,
        observacoes: typeof payload.observacoes === 'string' ? payload.observacoes.trim() : '',
        historicoOcupacao: unit
          ? [
              {
                idUnidade: unit.idUnidade,
                unidadeLabel: unit.codigoExibicao,
                dataInicio,
                dataFim: null,
                observacao: 'Cadastro offline aguardando sincronização.',
              },
            ]
          : [],
        sourceRow: null,
        dataCriacao: now,
        dataAtualizacao: now,
        origemRegistro: 'app_web',
      };

      const units =
        unit && resStatus === 'Ativo'
          ? dataset.units.map((u) =>
              u.idUnidade === unit.idUnidade
                ? { ...u, disponibilidade: 'Ocupada' as UnitAvailability, dataAtualizacao: now }
                : u
            )
          : dataset.units;

      return {
        ...dataset,
        units,
        residents: [...dataset.residents, newResident],
      };
    }

    if (op.action === 'update' && op.entityId) {
      const residents = dataset.residents.map((r) => {
        if (r.idMorador !== op.entityId) return r;

        const nextUnitId =
          payload.idUnidade !== undefined
            ? typeof payload.idUnidade === 'string' && payload.idUnidade.trim()
              ? payload.idUnidade
              : null
            : r.idUnidade;
        const unit = nextUnitId
          ? dataset.units.find((u) => u.idUnidade === nextUnitId)
          : undefined;
        const resolvedUnitId = unit ? unit.idUnidade : null;
        const nextUnitLabel = unit
          ? unit.codigoExibicao
          : resolvedUnitId
          ? r.unidadeLabel
          : 'Sem unidade vinculada';

        const history = [...(r.historicoOcupacao || [])];
        if (resolvedUnitId && resolvedUnitId !== r.idUnidade) {
          if (history.length > 0 && !history[history.length - 1].dataFim) {
            history[history.length - 1] = {
              ...history[history.length - 1],
              dataFim: now.slice(0, 10),
            };
          }
          history.push({
            idUnidade: resolvedUnitId,
            unidadeLabel: nextUnitLabel,
            dataInicio: now.slice(0, 10),
            dataFim: null,
            observacao: 'Transferência ou atualização de unidade.',
          });
        }

        const rawCpf = typeof payload.cpf === 'string' && payload.cpf.trim() ? payload.cpf : '';
        const nextCpfMasked = rawCpf ? maskCpf(rawCpf) : r.cpfMasked;
        const nextCpfValid = rawCpf ? validateCpf(rawCpf) : r.cpfValid;

        // Ensure raw `cpf` property never exists on public cached Resident object
        const { cpf: _omittedCpf, ...safeBase } = r as Resident & { cpf?: unknown };
        void _omittedCpf;

        return {
          ...safeBase,
          nome: typeof payload.nome === 'string' ? payload.nome.trim() : r.nome,
          cpfMasked: nextCpfMasked,
          cpfValid: nextCpfValid,
          idUnidade: resolvedUnitId,
          unidadeLabel: nextUnitLabel,
          pastaGoogleDrive:
            typeof payload.pastaGoogleDrive === 'string'
              ? payload.pastaGoogleDrive.trim()
              : r.pastaGoogleDrive,
          dataInicio:
            payload.dataInicio !== undefined
              ? (payload.dataInicio as string | null)
              : r.dataInicio,
          status: (payload.status as ResidentStatus) ?? r.status,
          observacoes:
            typeof payload.observacoes === 'string' ? payload.observacoes.trim() : r.observacoes,
          historicoOcupacao: history,
          dataAtualizacao: now,
        };
      });

      return {
        ...dataset,
        residents,
      };
    }
  }

  if (op.entityType === 'transaction') {
    if (op.action === 'create') {
      const targetId =
        op.serverEntityId ||
        op.tempEntityId ||
        op.entityId ||
        createTempEntityId('transaction', op.operationId);

      if (dataset.financialTransactions.some((t) => t.idLancamento === targetId)) {
        return dataset;
      }

      const descricao =
        typeof payload.descricao === 'string' ? payload.descricao.trim() : 'Lançamento';
      const tipo = (payload.tipo as TransactionType | null) ?? null;
      const amountVal =
        payload.valor !== null && payload.valor !== undefined ? Number(payload.valor) : null;
      const extraVal =
        payload.extraMulta !== null && payload.extraMulta !== undefined
          ? Number(payload.extraMulta)
          : null;
      const residentId =
        typeof payload.idMorador === 'string' && payload.idMorador.trim()
          ? payload.idMorador
          : null;
      const resident = residentId
        ? dataset.residents.find((r) => r.idMorador === residentId)
        : undefined;
      const contraparteText =
        (typeof payload.contraparte === 'string' && payload.contraparte.trim()) ||
        resident?.nome ||
        'Não informado';
      const contraparteTipo: CounterpartyType = resident
        ? 'Morador'
        : contraparteText === 'Não informado'
        ? 'Não informado'
        : tipo === 'Despesa'
        ? 'Fornecedor'
        : 'Ex-Morador';

      const newTx: FinancialTransaction = {
        idLancamento: targetId,
        descricao,
        descricaoNormalizada: normalizeDescriptionLabel(descricao),
        categoriaNormalizada: inferCategory(descricao),
        tipo,
        valor: amountVal && amountVal > 0 ? amountVal : null,
        extraMulta: extraVal && extraVal > 0 ? extraVal : null,
        dataVencimento:
          typeof payload.dataVencimento === 'string' ? payload.dataVencimento : now.slice(0, 10),
        status: (payload.status as TransactionStatus) || 'Aguardando pgto',
        contraparte: contraparteText,
        contraparteNormalizada: normalizeCounterpartyLabel(contraparteText),
        contraparteTipo,
        idMorador: resident ? resident.idMorador : residentId,
        idUnidade:
          (typeof payload.idUnidade === 'string' && payload.idUnidade.trim()
            ? payload.idUnidade
            : null) ||
          resident?.idUnidade ||
          null,
        dataInicio: null,
        observacao: typeof payload.observacao === 'string' ? payload.observacao.trim() : '',
        classificationNeedsReview: false,
        sourceRow: null,
        dataCriacao: now,
        dataAtualizacao: now,
        origemRegistro: 'app_web',
      };

      return {
        ...dataset,
        financialTransactions: [...dataset.financialTransactions, newTx],
      };
    }

    if (op.action === 'update' && op.entityId) {
      return {
        ...dataset,
        financialTransactions: dataset.financialTransactions.map((tx) => {
          if (tx.idLancamento !== op.entityId) return tx;
          const nextDesc =
            typeof payload.descricao === 'string' ? payload.descricao.trim() : tx.descricao;
          const nextContraparte =
            typeof payload.contraparte === 'string' ? payload.contraparte.trim() : tx.contraparte;
          return {
            ...tx,
            descricao: nextDesc,
            descricaoNormalizada: normalizeDescriptionLabel(nextDesc),
            categoriaNormalizada: inferCategory(nextDesc),
            tipo:
              payload.tipo !== undefined ? (payload.tipo as TransactionType | null) : tx.tipo,
            valor: payload.valor !== undefined ? (payload.valor as number | null) : tx.valor,
            extraMulta:
              payload.extraMulta !== undefined
                ? (payload.extraMulta as number | null)
                : tx.extraMulta,
            dataVencimento:
              typeof payload.dataVencimento === 'string'
                ? payload.dataVencimento
                : tx.dataVencimento,
            status: (payload.status as TransactionStatus) ?? tx.status,
            contraparte: nextContraparte,
            contraparteNormalizada: normalizeCounterpartyLabel(nextContraparte),
            idMorador:
              payload.idMorador !== undefined
                ? (payload.idMorador as string | null)
                : tx.idMorador,
            idUnidade:
              payload.idUnidade !== undefined
                ? (payload.idUnidade as string | null)
                : tx.idUnidade,
            observacao:
              typeof payload.observacao === 'string' ? payload.observacao.trim() : tx.observacao,
            classificationNeedsReview:
              payload.classificationNeedsReview !== undefined
                ? Boolean(payload.classificationNeedsReview)
                : tx.classificationNeedsReview,
            dataAtualizacao: now,
          };
        }),
      };
    }

    if (op.action === 'delete' && op.entityId) {
      return {
        ...dataset,
        financialTransactions: dataset.financialTransactions.filter(
          (t) => t.idLancamento !== op.entityId
        ),
      };
    }
  }

  if (op.entityType === 'discrepancy' && op.action === 'resolve' && op.entityId) {
    const nextStatus =
      payload.status === 'resolved' || payload.status === 'acknowledged'
        ? payload.status
        : null;
    if (!nextStatus) return dataset;
    return {
      ...dataset,
      discrepancies: dataset.discrepancies.map((d) =>
        d.id === op.entityId
          ? {
              ...d,
              status: nextStatus,
              resolutionNote:
                typeof payload.resolutionNote === 'string' && payload.resolutionNote.trim()
                  ? payload.resolutionNote.trim()
                  : d.resolutionNote,
            }
          : d
      ),
    };
  }

  if (op.entityType === 'settings' && op.action === 'update') {
    const allowed: Partial<AppSettings> = {};
    if (typeof payload.diasAvisoRenovacao === 'number') {
      allowed.diasAvisoRenovacao = payload.diasAvisoRenovacao;
    }
    if (typeof payload.diaVencimentoPadrao === 'number') {
      allowed.diaVencimentoPadrao = payload.diaVencimentoPadrao;
    }
    if (typeof payload.alertaContratoVencendoDias === 'number') {
      allowed.alertaContratoVencendoDias = payload.alertaContratoVencendoDias;
    }
    if (typeof payload.googleSpreadsheetId === 'string') {
      allowed.googleSpreadsheetId = payload.googleSpreadsheetId;
    }
    if (typeof payload.googleSheetGid === 'string') {
      allowed.googleSheetGid = payload.googleSheetGid;
    }
    if (typeof payload.autoBackupOnMutation === 'boolean') {
      allowed.autoBackupOnMutation = payload.autoBackupOnMutation;
    }
    return {
      ...dataset,
      settings: {
        ...dataset.settings,
        ...allowed,
      },
    };
  }

  return dataset;
}

export function applyOutboxOperationsToDataset(
  baseDataset: CanonicalDatasetPublic,
  outbox: OutboxOperation[]
): CanonicalDatasetPublic {
  const unconfirmedOps = outbox
    .filter((op) => op.status !== 'synced' && !op.serverSynced)
    .sort((a, b) => a.sequence - b.sequence);

  let current = baseDataset;
  for (const op of unconfirmedOps) {
    current = applySingleOutboxOperationToDataset(current, op);
  }
  return current;
}
