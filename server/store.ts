import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AppSettings,
  AuditLogEntry,
  CanonicalDatasetPublic,
  CanonicalMetadata,
  CounterpartyType,
  DataDiscrepancy,
  FinancialTransaction,
  Resident,
  TransactionStatus,
  TransactionType,
  Unit,
  UnitAvailability,
} from '../shared/types.ts';
import {
  addDaysISO,
  formatCpf,
  inferCategory,
  maskCpf,
  normalizeCounterpartyLabel,
  normalizeDescriptionLabel,
  normalizeTextKey,
  validateCpf,
} from '../shared/utils.ts';

const SERVER_DIR = fs.existsSync(path.resolve(process.cwd(), 'server', 'seed'))
  ? path.resolve(process.cwd(), 'server')
  : path.resolve(import.meta.dirname || process.cwd());
const SEED_PATH = path.join(SERVER_DIR, 'seed', 'KITNET_ADM_PRO_seed_v1.json');
const REPO_DATA_DIR = path.join(SERVER_DIR, 'data');

function resolveWritableDataDir(): string {
  const customDir = process.env.KITNET_DATA_DIR?.trim();
  if (customDir) {
    return path.resolve(customDir);
  }
  if (process.env.VERCEL) {
    return path.join(os.tmpdir(), 'kitnet-adm-pro-data');
  }
  try {
    if (!fs.existsSync(REPO_DATA_DIR)) {
      fs.mkdirSync(REPO_DATA_DIR, { recursive: true });
    }
    fs.accessSync(REPO_DATA_DIR, fs.constants.W_OK);
    return REPO_DATA_DIR;
  } catch {
    return path.join(os.tmpdir(), 'kitnet-adm-pro-data');
  }
}

const DATA_DIR = resolveWritableDataDir();
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
const ACTIVE_STORE_PATH = path.join(DATA_DIR, 'KITNET_ADM_PRO_active.json');
const OFFICIAL_BACKUP_PATH = path.join(DATA_DIR, 'KITNET_ADM_PRO_BACKUP.json');
const READONLY_BUNDLED_ACTIVE_PATH = path.join(REPO_DATA_DIR, 'KITNET_ADM_PRO_active.json');

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForHash);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = canonicalizeForHash(obj[key]);
    }
    return sorted;
  }
  return value;
}

function computeCanonicalHash(dataset: {
  units: Unit[];
  residents: PrivateResident[];
  financialTransactions: FinancialTransaction[];
}): string {
  const payload = canonicalizeForHash({
    app: 'KITNET_ADM_PRO',
    schemaVersion: 1,
    unidades: [...dataset.units].sort((a, b) => a.idUnidade.localeCompare(b.idUnidade)),
    moradores: [...dataset.residents].sort((a, b) => a.idMorador.localeCompare(b.idMorador)),
    lancamentos: [...dataset.financialTransactions].sort((a, b) =>
      a.idLancamento.localeCompare(b.idLancamento)
    ),
  });
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

interface PrivateResident extends Resident {
  cpf: string;
}

export interface OfficialBackupJson {
  app: 'KITNET_ADM_PRO';
  schemaVersion: number;
  appVersion: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  hash: string;
  data: {
    unidades: Unit[];
    moradores: PrivateResident[];
    lancamentos: FinancialTransaction[];
  };
  discrepancies: DataDiscrepancy[];
  settings: AppSettings;
  auditLog: AuditLogEntry[];
  metadata: {
    source: string;
    officialBackupFileName: string;
    storageMode: 'server_private_json';
    googleDriveStatus: string;
    lastSyncAt: string;
    lastChangeId: string;
    recordCounts: {
      unidades: number;
      moradores: number;
      lancamentos: number;
    };
  };
}

interface CanonicalDatasetPrivate {
  metadata: CanonicalMetadata;
  settings: AppSettings;
  units: Unit[];
  residents: PrivateResident[];
  financialTransactions: FinancialTransaction[];
  discrepancies: DataDiscrepancy[];
  auditLog: AuditLogEntry[];
  processedIdempotencyKeys: Record<string, { entityId: string; timestamp: string }>;
  sourceFormulas: Array<{ kind: string; sheet: string; address: string; formula: string }>;
  sourceValidations: Array<{
    sheet: string;
    range: string;
    rule: string | null;
    inCellDropDown: boolean;
    ignoreBlanks: boolean;
  }>;
  snapshots: Array<{
    id: string;
    fileName: string;
    version: number;
    createdAt: string;
    counts: { units: number; residents: number; transactions: number };
    reason: string;
  }>;
}

interface RawSeedJson {
  metadata: {
    projectName: string;
    schemaVersion: string;
    extractedAt: string;
    sourceWorkbookName: string;
    googleSpreadsheetId: string;
    googleSheetGid: string;
  };
  sourceStructure: {
    formulas: Array<{ kind: string; sheet: string; address: string; formula: string }>;
    dataValidations: Array<{
      sheet: string;
      range: string;
      rule: string | null;
      inCellDropDown: boolean;
      ignoreBlanks: boolean;
    }>;
  };
  data: {
    units: Array<{
      recordId: string;
      sourceRow: number;
      unitNumber: number;
      areaRaw: string;
      rentAmountRaw: string | number;
      rentAmountNumeric: number;
      contractStartISO: string;
      contractEndISO: string;
      remainingTermRaw: string | number | null;
      renewalReminderRaw: string | null;
      rentDueDayRaw: string;
      availability: string;
      extraColumnJ: string | null;
    }>;
    residents: Array<{
      recordId: string;
      sourceRow: number;
      name: string;
      cpf: string;
      unitLabel: string;
      googleDriveFolderUrl: string;
      startRaw: string | null;
    }>;
    financialTransactions: Array<{
      recordId: string;
      sourceRow: number;
      descriptionRaw: string;
      type: string | null;
      amount: number | null;
      extraOrFineAmount: number | null;
      dueDateISO: string;
      status: string;
      counterpartyRaw: string | null;
      startRaw: string | null;
      classificationNeedsReview: boolean;
    }>;
  };
}

let writeQueue: Promise<unknown> = Promise.resolve();

function serializeWrite<T>(task: () => Promise<T> | T): Promise<T> {
  const next = writeQueue.then(task, task);
  writeQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function ensureDirectories(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(SNAPSHOTS_DIR)) fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
}

function parseDueDay(raw: string): number {
  const match = /\d+/.exec(raw || '');
  return match ? Number(match[0]) : 10;
}

function buildInitialCanonicalDataset(): CanonicalDatasetPrivate {
  const rawContent = fs.readFileSync(SEED_PATH, 'utf-8');
  const seed = JSON.parse(rawContent) as RawSeedJson;
  const now = new Date().toISOString();

  const units: Unit[] = seed.data.units.map((u, idx) => {
    const inferredNumber = idx + 1;
    const codigoExibicao = `Kitnet ${String(inferredNumber).padStart(2, '0')}`;
    const observacoesQualidade: string[] = [];
    if (idx === 1 && u.unitNumber === 1) {
      observacoesQualidade.push(
        'Na planilha XLSX original, a coluna Nº Kitnet está preenchida como "1", embora o segundo morador pertença à Kitnet 02.'
      );
    }
    if (typeof u.rentAmountRaw === 'string') {
      observacoesQualidade.push(`Valor original armazenado como texto: "${u.rentAmountRaw}".`);
    } else {
      observacoesQualidade.push(`Valor original armazenado como número (${u.rentAmountRaw}); diverge do aluguel de R$ 420,00 registrado no Financeiro para Armando.`);
    }
    if (u.renewalReminderRaw) {
      observacoesQualidade.push(
        `Coluna "40 dia antes" preenchida manualmente como "${u.renewalReminderRaw}" (31 dias antes de ${u.contractEndISO}, divergindo da regra de 40 dias).`
      );
    }

    return {
      idUnidade: `UNI-${String(idx + 1).padStart(4, '0')}`,
      numeroKitnet: u.unitNumber,
      numeroKitnetRaw: u.unitNumber,
      codigoExibicao,
      metragem: u.areaRaw || '28 m²',
      valorAluguel: Number(u.rentAmountNumeric) || 0,
      valorAluguelRaw: u.rentAmountRaw,
      inicioContrato: u.contractStartISO,
      fimContrato: u.contractEndISO,
      tempoRestanteRaw: u.remainingTermRaw,
      dataAvisoRenovacao: addDaysISO(u.contractEndISO, -40),
      dataAvisoRenovacaoRaw: u.renewalReminderRaw,
      diaVencimento: parseDueDay(u.rentDueDayRaw),
      diaVencimentoRaw: u.rentDueDayRaw || 'Dia 10',
      disponibilidade: (u.availability === 'Disponível' ? 'Disponível' : 'Ocupada') as UnitAvailability,
      observacoes: u.extraColumnJ ? `Marcador original coluna J: ${u.extraColumnJ}` : '',
      observacoesQualidade,
      sourceRow: u.sourceRow,
      dataCriacao: now,
      dataAtualizacao: now,
      origemRegistro: 'xlsx_seed',
    };
  });

  const residents: PrivateResident[] = seed.data.residents.map((r, idx) => {
    const matchedUnit = units.find(
      (u) => normalizeTextKey(u.codigoExibicao) === normalizeTextKey(r.unitLabel)
    );
    const idUnidade = matchedUnit ? matchedUnit.idUnidade : units[idx]?.idUnidade ?? null;
    const formattedCpf = formatCpf(r.cpf);

    return {
      idMorador: `MOR-${String(idx + 1).padStart(4, '0')}`,
      nome: r.name,
      cpf: formattedCpf,
      cpfMasked: maskCpf(formattedCpf),
      cpfValid: validateCpf(formattedCpf),
      idUnidade,
      unidadeLabel: r.unitLabel,
      pastaGoogleDrive: r.googleDriveFolderUrl,
      dataInicio: r.startRaw,
      status: 'Ativo',
      observacoes:
        r.name !== normalizeCounterpartyLabel(r.name)
          ? `Grafia original preservada: "${r.name}".`
          : '',
      historicoOcupacao: idUnidade
        ? [
            {
              idUnidade,
              unidadeLabel: r.unitLabel,
              dataInicio: matchedUnit?.inicioContrato ?? null,
              dataFim: null,
              observacao: 'Vínculo extraído da aba MORADORES (XLSX).',
            },
          ]
        : [],
      sourceRow: r.sourceRow,
      dataCriacao: now,
      dataAtualizacao: now,
      origemRegistro: 'xlsx_seed',
    };
  });

  const knownSuppliers = ['CPFL', 'TOO SEGUROS', 'PORTO SEGURO', 'TAXA BOLETO EFI', 'GAS SAO BENTO'];
  const pastTenants = ['ANDERSON LEO DE SOUSA', 'SANDRO HARUO HIRAMATSU', 'GILMAR SANTANA DOS SANTOS', 'VICTOR FIGUEIREDO MARCONDES DE ALMEIDA'];

  const financialTransactions: FinancialTransaction[] = seed.data.financialTransactions.map((tx, idx) => {
    const counterpartyRaw = tx.counterpartyRaw ?? '';
    const normCounterparty = normalizeTextKey(counterpartyRaw);
    const normDesc = normalizeTextKey(tx.descriptionRaw);

    const matchedResident = residents.find(
      (res) =>
        normalizeTextKey(res.nome) === normCounterparty ||
        (normCounterparty.includes('ALEXANDRO') && normalizeTextKey(res.nome).includes('ALEXANDRO')) ||
        (normCounterparty.includes('ARMANDO') && normalizeTextKey(res.nome).includes('ARMANDO'))
    );

    let contraparteTipo: CounterpartyType = 'Não informado';
    if (!counterpartyRaw.trim()) {
      contraparteTipo = 'Não informado';
    } else if (matchedResident) {
      contraparteTipo = 'Morador';
    } else if (pastTenants.some((t) => normCounterparty.includes(t))) {
      contraparteTipo = 'Ex-Morador';
    } else if (knownSuppliers.some((s) => normCounterparty.includes(s))) {
      contraparteTipo = 'Fornecedor';
    } else if (tx.type === 'Despesa') {
      contraparteTipo = 'Fornecedor';
    } else {
      contraparteTipo = 'Ex-Morador';
    }

    let idMorador: string | null = matchedResident ? matchedResident.idMorador : null;
    let idUnidade: string | null = matchedResident ? matchedResident.idUnidade : null;

    if (!idUnidade) {
      if (normDesc.includes('KITNET 01') || normDesc.includes('KIT 01') || normDesc.includes('ALEXANDRO') || normDesc.includes('ALEXSANDRO')) {
        idUnidade = units[0]?.idUnidade ?? null;
        if (!idMorador && (normDesc.includes('ALEXANDRO') || normDesc.includes('ALEXSANDRO'))) {
          idMorador = residents[0]?.idMorador ?? null;
        }
      } else if (normDesc.includes('KITNET 02') || normDesc.includes('KIT 02') || normDesc.includes('ARMANDO')) {
        idUnidade = units[1]?.idUnidade ?? null;
        if (!idMorador && normDesc.includes('ARMANDO')) {
          idMorador = residents[1]?.idMorador ?? null;
        }
      } else if (normDesc.includes('VICTOR')) {
        idUnidade = units[1]?.idUnidade ?? null;
      }
    }

    const tipoNormalized: TransactionType | null =
      tx.type === 'Receita' || tx.type === 'Despesa' ? tx.type : null;

    return {
      idLancamento: `FIN-${String(idx + 1).padStart(4, '0')}`,
      descricao: tx.descriptionRaw,
      descricaoNormalizada: normalizeDescriptionLabel(tx.descriptionRaw),
      categoriaNormalizada: inferCategory(tx.descriptionRaw),
      tipo: tipoNormalized,
      valor: tx.amount,
      extraMulta: tx.extraOrFineAmount,
      dataVencimento: tx.dueDateISO,
      status: (tx.status === 'Aguardando pgto' ? 'Aguardando pgto' : 'Liquidado/Recebido') as TransactionStatus,
      contraparte: counterpartyRaw,
      contraparteNormalizada: normalizeCounterpartyLabel(counterpartyRaw),
      contraparteTipo,
      idMorador,
      idUnidade,
      dataInicio: tx.startRaw,
      observacao: tx.classificationNeedsReview
        ? 'Registro histórico sem TIPO e sem VALOR principal preenchidos na planilha; valor lançado apenas em EXTRA/MULTA.'
        : '',
      classificationNeedsReview: Boolean(tx.classificationNeedsReview),
      sourceRow: tx.sourceRow,
      dataCriacao: now,
      dataAtualizacao: now,
      origemRegistro: 'xlsx_seed',
    };
  });

  const discrepancies: DataDiscrepancy[] = [
    {
      id: 'DISC-001',
      sheet: 'UNIDADES',
      severity: 'alta',
      title: 'Duas unidades cadastradas com Nº Kitnet = 1',
      description:
        'As linhas 2 e 3 da aba UNIDADES apresentam Nº Kitnet = 1 (valores R$ 1.250,00 e 1400), enquanto a aba MORADORES vincula Alexandro à Kitnet 01 e Armando à Kitnet 02. Além disso, o aluguel cobrado de Armando no Financeiro é R$ 420,00.',
      affectedIds: ['UNI-0001', 'UNI-0002'],
      recommendedAction:
        'Confirmar se a unidade UNI-0002 corresponde à Kitnet 02 e validar o valor contratual vigente (R$ 1.400,00 vs R$ 420,00).',
      status: 'open',
    },
    {
      id: 'DISC-002',
      sheet: 'FINANCEIRO',
      severity: 'alta',
      title: '2 multas históricas sem TIPO e sem VALOR principal',
      description:
        'Os lançamentos FIN-0009 (Sandro, R$ 1.837,50) e FIN-0013 (Gilmar, R$ 2.300,00) possuem DESCRIÇÃO = "MULTA", TIPO vazio e VALOR vazio, com o montante apenas na coluna EXTRA/MULTA. São somados na fórmula E7 (=SUM(FINANCEIRO!D:D)) da Receita Bruta.',
      affectedIds: ['FIN-0009', 'FIN-0013'],
      recommendedAction:
        'Manter sem classificação automática no histórico ou confirmar manualmente como Receita se desejar padronizar.',
      status: 'open',
    },
    {
      id: 'DISC-003',
      sheet: 'FINANCEIRO',
      severity: 'media',
      title: 'Fornecedores e 1 campo vazio na coluna INQUILINO PAGADOR',
      description:
        'A coluna INQUILINO PAGADOR mistura moradores, ex-moradores e fornecedores (CPFL, TOO SEGUROS, Porto Seguro, Taxa boleto EFI, Gás São bento), além da linha 40 (FIN-0039, R$ 1.250,00 em 10/12/2025) sem contraparte preenchida.',
      affectedIds: ['FIN-0039'],
      recommendedAction:
        'Utilizar o modelo neutro "contraparte" (preservado no sistema) e revisar o pagador ausente em FIN-0039.',
      status: 'acknowledged',
    },
    {
      id: 'DISC-004',
      sheet: 'UNIDADES',
      severity: 'media',
      title: 'Formatos divergentes de valor de aluguel',
      description:
        'A linha 2 armazena o valor como texto formatado ("R$ 1.250,00") enquanto a linha 3 armazena como número puro (1400).',
      affectedIds: ['UNI-0001', 'UNI-0002'],
      recommendedAction:
        'Os valores brutos foram preservados em valorAluguelRaw e normalizados em campo numérico separado.',
      status: 'acknowledged',
    },
    {
      id: 'DISC-005',
      sheet: 'FINANCEIRO',
      severity: 'informativa',
      title: 'Variações de grafia em descrições e nomes',
      description:
        'Existem variações históricas como "ALUGUEL LOCAÇÃO" vs "ALUGUEL DE LOCAÇÃO", "ENERGIA KIT 01" / "ENERGIA - KITNET 01" / "ENERGIA KITNET 01", "ALEXANDRO" vs "ALEXSANDRO" e "Porto Seguro" vs "PORTO SEGURO".',
      affectedIds: [],
      recommendedAction:
        'Descrições originais preservadas integralmente; categorias normalizadas aplicadas apenas em filtros e gráficos.',
      status: 'acknowledged',
    },
    {
      id: 'DISC-006',
      sheet: 'UNIDADES',
      severity: 'media',
      title: 'Regra de "40 dia antes" vs datas manuais e Tempo Restante',
      description:
        'Na aba UNIDADES, a coluna "40 dia antes" traz textos manuais ("15 de Agosto" e "25 de Agosto") que estão 31 dias antes do fim dos contratos (15/09/2027 e 25/09/2027), e não 40 dias. Já "Tempo restante" tem fórmula em F2 (exportada como data-série de 1900) e valor fixo 9,53 em F3.',
      affectedIds: ['UNI-0001', 'UNI-0002'],
      recommendedAction:
        'O aplicativo calcula automaticamente o alerta de 40 dias antes e o prazo restante real a partir de fimContrato, mantendo os valores originais intactos.',
      status: 'open',
    },
  ];

  const initialHash = computeCanonicalHash({
    units,
    residents,
    financialTransactions,
  });

  const dataset: CanonicalDatasetPrivate = {
    metadata: {
      projectName: 'KITNET ADM PRÓ',
      schemaVersion: '1.0.0',
      jsonVersion: 1,
      jsonFileName: 'KITNET_ADM_PRO_v1.json',
      officialBackupFileName: 'KITNET_ADM_PRO_BACKUP.json',
      revision: 1,
      hash: initialHash,
      lastChangeId: 'INIT-0001',
      lastSyncAt: now,
      storageMode: 'server_private_json',
      googleDriveStatus:
        'Google Drive não habilitado pelo administrador — armazenamento oficial ativo em JSON privado no servidor + IndexedDB offline.',
      extractedAt: seed.metadata.extractedAt,
      lastUpdatedAt: now,
      sourceWorkbookName: seed.metadata.sourceWorkbookName,
      liveGoogleSheetVerified: false,
      liveGoogleSheetStatus:
        'Planilha Google Sheets mantida exclusivamente como referência histórica (gravação desativada conforme arquitetura JSON).',
      googleSpreadsheetId: seed.metadata.googleSpreadsheetId,
      googleSheetGid: seed.metadata.googleSheetGid,
    },
    settings: {
      diasAvisoRenovacao: 40,
      diaVencimentoPadrao: 10,
      alertaContratoVencendoDias: 60,
      googleSpreadsheetId: seed.metadata.googleSpreadsheetId,
      googleSheetGid: seed.metadata.googleSheetGid,
      autoBackupOnMutation: true,
    },
    units,
    residents,
    financialTransactions,
    discrepancies,
    auditLog: [
      {
        id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
        timestamp: now,
        actor: 'sistema',
        action: 'IMPORTACAO_INICIAL',
        entityType: 'system',
        entityId: 'KITNET_ADM_PRO_v1',
        summary: `Base canônica v1 gerada a partir de ${seed.metadata.sourceWorkbookName}: ${units.length} unidades, ${residents.length} moradores e ${financialTransactions.length} lançamentos financeiros.`,
      },
    ],
    processedIdempotencyKeys: {},
    sourceFormulas: seed.sourceStructure.formulas,
    sourceValidations: seed.sourceStructure.dataValidations,
    snapshots: [
      {
        id: 'SNAP-0001',
        fileName: 'KITNET_ADM_PRO_v1.json',
        version: 1,
        createdAt: now,
        counts: {
          units: units.length,
          residents: residents.length,
          transactions: financialTransactions.length,
        },
        reason: 'Carga inicial canônica após auditoria do XLSX/JSON de referência',
      },
    ],
  };

  return dataset;
}

function buildOfficialBackupJson(dataset: CanonicalDatasetPrivate): OfficialBackupJson {
  const hash =
    dataset.metadata.hash ||
    computeCanonicalHash({
      units: dataset.units,
      residents: dataset.residents,
      financialTransactions: dataset.financialTransactions,
    });
  return {
    app: 'KITNET_ADM_PRO',
    schemaVersion: 1,
    appVersion: dataset.metadata.schemaVersion || '1.0.0',
    createdAt: dataset.metadata.extractedAt || dataset.metadata.lastUpdatedAt,
    updatedAt: dataset.metadata.lastUpdatedAt,
    revision: dataset.metadata.revision || 1,
    hash,
    data: {
      unidades: dataset.units,
      moradores: dataset.residents,
      lancamentos: dataset.financialTransactions,
    },
    discrepancies: dataset.discrepancies,
    settings: dataset.settings,
    auditLog: dataset.auditLog.slice(0, 200),
    metadata: {
      source: dataset.metadata.sourceWorkbookName,
      officialBackupFileName: dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json',
      storageMode: 'server_private_json',
      googleDriveStatus:
        dataset.metadata.googleDriveStatus ||
        'Google Drive não habilitado pelo administrador — armazenamento oficial ativo em JSON privado no servidor + IndexedDB offline.',
      lastSyncAt: dataset.metadata.lastSyncAt || dataset.metadata.lastUpdatedAt,
      lastChangeId: dataset.metadata.lastChangeId || `REV-${dataset.metadata.revision || 1}`,
      recordCounts: {
        unidades: dataset.units.length,
        moradores: dataset.residents.length,
        lancamentos: dataset.financialTransactions.length,
      },
    },
  };
}

export const IDEMPOTENCY_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PROCESSED_IDEMPOTENCY_KEYS = 500;

export function pruneProcessedIdempotencyKeys(
  keys: Record<string, { entityId: string; timestamp: string }> | undefined,
  nowMs = Date.now()
): Record<string, { entityId: string; timestamp: string }> {
  if (!keys || typeof keys !== 'object') return {};

  const validEntries: Array<[string, { entityId: string; timestamp: string }, number]> = [];
  for (const [key, entry] of Object.entries(keys)) {
    if (
      !key ||
      !entry ||
      typeof entry.entityId !== 'string' ||
      typeof entry.timestamp !== 'string'
    ) {
      continue;
    }
    const parsedMs = Date.parse(entry.timestamp);
    if (!Number.isFinite(parsedMs)) continue;
    if (nowMs - parsedMs > IDEMPOTENCY_KEY_TTL_MS) continue;
    validEntries.push([key, entry, parsedMs]);
  }

  validEntries.sort((a, b) => b[2] - a[2]);
  const kept = validEntries.slice(0, MAX_PROCESSED_IDEMPOTENCY_KEYS);
  const next: Record<string, { entityId: string; timestamp: string }> = {};
  for (const [key, entry] of kept) {
    next[key] = entry;
  }
  return next;
}

function writeJsonAtomic(targetPath: string, payload: unknown): void {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

function saveDataset(
  dataset: CanonicalDatasetPrivate,
  createSnapshotReason?: string,
  changeId?: string
): void {
  ensureDirectories();
  const now = new Date().toISOString();
  dataset.processedIdempotencyKeys = pruneProcessedIdempotencyKeys(
    dataset.processedIdempotencyKeys
  );
  dataset.metadata.lastUpdatedAt = now;
  dataset.metadata.lastSyncAt = now;
  dataset.metadata.officialBackupFileName =
    dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json';
  dataset.metadata.storageMode = 'server_private_json';
  dataset.metadata.googleDriveStatus =
    dataset.metadata.googleDriveStatus ||
    'Google Drive não habilitado pelo administrador — armazenamento oficial ativo em JSON privado no servidor + IndexedDB offline.';
  dataset.metadata.hash = computeCanonicalHash({
    units: dataset.units,
    residents: dataset.residents,
    financialTransactions: dataset.financialTransactions,
  });

  if (createSnapshotReason || changeId) {
    dataset.metadata.revision = (dataset.metadata.revision || 1) + 1;
    dataset.metadata.lastChangeId =
      changeId || `CHG-${String(dataset.metadata.revision).padStart(4, '0')}`;
  }

  if (createSnapshotReason) {
    const nextVersion = dataset.metadata.jsonVersion + 1;
    const fileName = `KITNET_ADM_PRO_v${nextVersion}.json`;
    dataset.metadata.jsonVersion = nextVersion;
    dataset.metadata.jsonFileName = fileName;
    dataset.snapshots.unshift({
      id: `SNAP-${String(nextVersion).padStart(4, '0')}`,
      fileName,
      version: nextVersion,
      createdAt: now,
      counts: {
        units: dataset.units.length,
        residents: dataset.residents.length,
        transactions: dataset.financialTransactions.length,
      },
      reason: createSnapshotReason,
    });
    if (dataset.snapshots.length > 30) {
      dataset.snapshots = dataset.snapshots.slice(0, 30);
    }
    const snapPath = path.join(SNAPSHOTS_DIR, fileName);
    writeJsonAtomic(snapPath, dataset);
  }

  writeJsonAtomic(ACTIVE_STORE_PATH, dataset);
  writeJsonAtomic(OFFICIAL_BACKUP_PATH, buildOfficialBackupJson(dataset));
}

function assertBaseHashMatch(priv: CanonicalDatasetPrivate, baseHash?: string): void {
  if (baseHash && priv.metadata.hash && baseHash !== priv.metadata.hash) {
    throw new Error(
      'Conflito de revisão: os dados no servidor foram modificados após sua última leitura (hash divergente). Sincronize novamente antes de reaplicar.'
    );
  }
}

export function loadPrivateDataset(): CanonicalDatasetPrivate {
  ensureDirectories();
  if (!fs.existsSync(ACTIVE_STORE_PATH)) {
    if (
      ACTIVE_STORE_PATH !== READONLY_BUNDLED_ACTIVE_PATH &&
      fs.existsSync(READONLY_BUNDLED_ACTIVE_PATH)
    ) {
      const bundledRaw = fs.readFileSync(READONLY_BUNDLED_ACTIVE_PATH, 'utf-8');
      const bundledParsed = JSON.parse(bundledRaw) as CanonicalDatasetPrivate;
      writeJsonAtomic(ACTIVE_STORE_PATH, bundledParsed);
      writeJsonAtomic(OFFICIAL_BACKUP_PATH, buildOfficialBackupJson(bundledParsed));
      return bundledParsed;
    }
    const initial = buildInitialCanonicalDataset();
    const v1Path = path.join(SNAPSHOTS_DIR, 'KITNET_ADM_PRO_v1.json');
    writeJsonAtomic(v1Path, initial);
    writeJsonAtomic(ACTIVE_STORE_PATH, initial);
    writeJsonAtomic(OFFICIAL_BACKUP_PATH, buildOfficialBackupJson(initial));
    return initial;
  }
  const raw = fs.readFileSync(ACTIVE_STORE_PATH, 'utf-8');
  const parsed = JSON.parse(raw) as CanonicalDatasetPrivate;
  let needsMigrationSave = false;

  if (!parsed.metadata.officialBackupFileName) {
    parsed.metadata.officialBackupFileName = 'KITNET_ADM_PRO_BACKUP.json';
    needsMigrationSave = true;
  }
  if (!parsed.metadata.revision) {
    parsed.metadata.revision = parsed.metadata.jsonVersion || 1;
    needsMigrationSave = true;
  }
  if (!parsed.metadata.hash) {
    parsed.metadata.hash = computeCanonicalHash({
      units: parsed.units,
      residents: parsed.residents,
      financialTransactions: parsed.financialTransactions,
    });
    needsMigrationSave = true;
  }
  if (!parsed.metadata.lastChangeId) {
    parsed.metadata.lastChangeId = `REV-${parsed.metadata.revision}`;
    needsMigrationSave = true;
  }
  if (!parsed.metadata.lastSyncAt) {
    parsed.metadata.lastSyncAt = parsed.metadata.lastUpdatedAt;
    needsMigrationSave = true;
  }
  if (!parsed.metadata.storageMode) {
    parsed.metadata.storageMode = 'server_private_json';
    needsMigrationSave = true;
  }
  if (!parsed.metadata.googleDriveStatus) {
    parsed.metadata.googleDriveStatus =
      'Google Drive não habilitado pelo administrador — armazenamento oficial ativo em JSON privado no servidor + IndexedDB offline.';
    needsMigrationSave = true;
  }

  if (needsMigrationSave || !fs.existsSync(OFFICIAL_BACKUP_PATH)) {
    writeJsonAtomic(ACTIVE_STORE_PATH, parsed);
    writeJsonAtomic(OFFICIAL_BACKUP_PATH, buildOfficialBackupJson(parsed));
  }

  return parsed;
}

export function toPublicDataset(priv: CanonicalDatasetPrivate): CanonicalDatasetPublic {
  return {
    metadata: priv.metadata,
    settings: priv.settings,
    units: priv.units,
    residents: priv.residents.map(({ cpf: _cpf, ...rest }) => rest),
    financialTransactions: priv.financialTransactions,
    discrepancies: priv.discrepancies,
    auditLog: priv.auditLog.slice(0, 120),
    sourceFormulas: priv.sourceFormulas,
    sourceValidations: priv.sourceValidations,
    snapshots: priv.snapshots,
  };
}

export function getPublicDataset(): CanonicalDatasetPublic {
  return toPublicDataset(loadPrivateDataset());
}

export function getFullPrivateBackupJson(): { fileName: string; data: OfficialBackupJson } {
  const priv = loadPrivateDataset();
  return {
    fileName: priv.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json',
    data: buildOfficialBackupJson(priv),
  };
}

export function getResidentUnmaskedCpf(idMorador: string): { idMorador: string; cpf: string } | null {
  const priv = loadPrivateDataset();
  const res = priv.residents.find((r) => r.idMorador === idMorador);
  if (!res) return null;
  // Audit log does NOT include the CPF value!
  priv.auditLog.unshift({
    id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    actor: 'admin',
    action: 'VISUALIZACAO_CPF_AUTORIZADA',
    entityType: 'resident',
    entityId: idMorador,
    summary: `Exibição autorizada do CPF do morador ${res.nome} (CPF omitido do log).`,
  });
  saveDataset(priv);
  return { idMorador: res.idMorador, cpf: res.cpf };
}

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export async function createUnit(input: {
  numeroKitnet: number;
  codigoExibicao?: string;
  metragem: string;
  valorAluguel: number;
  inicioContrato: string;
  fimContrato: string;
  diaVencimento: number;
  disponibilidade: UnitAvailability;
  observacoes?: string;
  idempotencyKey?: string;
  changeId?: string;
  baseHash?: string;
}): Promise<{ unit: Unit; duplicate: boolean }> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    if (input.idempotencyKey && priv.processedIdempotencyKeys[input.idempotencyKey]) {
      const existingId = priv.processedIdempotencyKeys[input.idempotencyKey].entityId;
      const existing = priv.units.find((u) => u.idUnidade === existingId);
      if (existing) return { unit: existing, duplicate: true };
    }
    assertBaseHashMatch(priv, input.baseHash);

    const numeroKitnet = Number(input.numeroKitnet);
    if (!Number.isInteger(numeroKitnet) || numeroKitnet < 1) {
      throw new Error('Informe um número de unidade inteiro válido.');
    }
    const valorAluguel = Number(input.valorAluguel);
    if (!Number.isFinite(valorAluguel) || valorAluguel <= 0) {
      throw new Error('Informe um valor de aluguel válido maior que zero.');
    }
    const rawDueDay = input.diaVencimento !== undefined && input.diaVencimento !== null
      ? Number(input.diaVencimento)
      : 10;
    if (!Number.isInteger(rawDueDay) || rawDueDay < 1 || rawDueDay > 31) {
      throw new Error('Informe um dia de vencimento válido entre 1 e 31.');
    }
    if (!isValidIsoDate(input.inicioContrato) || !isValidIsoDate(input.fimContrato)) {
      throw new Error('Informe datas de início e término de contrato válidas (AAAA-MM-DD).');
    }
    if (input.fimContrato < input.inicioContrato) {
      throw new Error('A data de término do contrato deve ser igual ou posterior ao início.');
    }

    const label = input.codigoExibicao?.trim() || `Kitnet ${String(numeroKitnet).padStart(2, '0')}`;
    const duplicateLabel = priv.units.some(
      (u) => normalizeTextKey(u.codigoExibicao) === normalizeTextKey(label)
    );
    if (duplicateLabel) {
      throw new Error(`Já existe uma unidade cadastrada com a identificação "${label}".`);
    }

    const nextIdx =
      priv.units.reduce((max, u) => Math.max(max, Number(u.idUnidade.replace(/\D/g, '')) || 0), 0) + 1;
    const now = new Date().toISOString();
    const newUnit: Unit = {
      idUnidade: `UNI-${String(nextIdx).padStart(4, '0')}`,
      numeroKitnet,
      numeroKitnetRaw: numeroKitnet,
      codigoExibicao: label,
      metragem: input.metragem?.trim() || '28 m²',
      valorAluguel,
      valorAluguelRaw: valorAluguel,
      inicioContrato: input.inicioContrato,
      fimContrato: input.fimContrato,
      tempoRestanteRaw: null,
      dataAvisoRenovacao: addDaysISO(input.fimContrato, -(priv.settings.diasAvisoRenovacao || 40)),
      dataAvisoRenovacaoRaw: null,
      diaVencimento: rawDueDay,
      diaVencimentoRaw: `Dia ${rawDueDay}`,
      disponibilidade: input.disponibilidade || 'Disponível',
      observacoes: input.observacoes?.trim() || '',
      observacoesQualidade: [],
      sourceRow: null,
      dataCriacao: now,
      dataAtualizacao: now,
      origemRegistro: 'app_web',
    };

    priv.units.push(newUnit);
    if (input.idempotencyKey) {
      priv.processedIdempotencyKeys[input.idempotencyKey] = {
        entityId: newUnit.idUnidade,
        timestamp: now,
      };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'CRIAR_UNIDADE',
      entityType: 'unit',
      entityId: newUnit.idUnidade,
      summary: `Unidade ${newUnit.codigoExibicao} cadastrada (${newUnit.metragem}, venc. dia ${newUnit.diaVencimento}).`,
      idempotencyKey: input.idempotencyKey,
    });
    saveDataset(priv, `Cadastro da unidade ${newUnit.codigoExibicao}`, input.changeId);
    return { unit: newUnit, duplicate: false };
  });
}

export async function updateUnit(
  idUnidade: string,
  patch: Partial<{
    numeroKitnet: number;
    codigoExibicao: string;
    metragem: string;
    valorAluguel: number;
    inicioContrato: string;
    fimContrato: string;
    diaVencimento: number;
    disponibilidade: UnitAvailability;
    observacoes: string;
  }>,
  idempotencyKey?: string,
  changeId?: string,
  baseHash?: string
): Promise<Unit> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    const idx = priv.units.findIndex((u) => u.idUnidade === idUnidade);
    if (idx === -1) throw new Error('Unidade não encontrada.');

    const current = priv.units[idx];
    if (idempotencyKey && priv.processedIdempotencyKeys[idempotencyKey]) {
      return current;
    }
    assertBaseHashMatch(priv, baseHash);

    const now = new Date().toISOString();
    const nextNumber =
      patch.numeroKitnet !== undefined ? Number(patch.numeroKitnet) : current.numeroKitnet;
    if (!Number.isInteger(nextNumber) || nextNumber < 1) {
      throw new Error('Informe um número de unidade inteiro válido.');
    }
    const nextRent =
      patch.valorAluguel !== undefined ? Number(patch.valorAluguel) : current.valorAluguel;
    if (!Number.isFinite(nextRent) || nextRent <= 0) {
      throw new Error('Informe um valor de aluguel válido maior que zero.');
    }
    const nextDueDay =
      patch.diaVencimento !== undefined ? Number(patch.diaVencimento) : current.diaVencimento;
    if (!Number.isInteger(nextDueDay) || nextDueDay < 1 || nextDueDay > 31) {
      throw new Error('Informe um dia de vencimento válido entre 1 e 31.');
    }
    const nextLabel =
      patch.codigoExibicao !== undefined ? patch.codigoExibicao.trim() : current.codigoExibicao;
    if (!nextLabel) {
      throw new Error('Informe a identificação da unidade.');
    }
    const duplicateLabel = priv.units.some(
      (u) => u.idUnidade !== idUnidade && normalizeTextKey(u.codigoExibicao) === normalizeTextKey(nextLabel)
    );
    if (duplicateLabel) {
      throw new Error(`Já existe uma unidade cadastrada com a identificação "${nextLabel}".`);
    }
    const updatedInicio = patch.inicioContrato ?? current.inicioContrato;
    const updatedFim = patch.fimContrato ?? current.fimContrato;
    if (patch.inicioContrato !== undefined && !isValidIsoDate(updatedInicio)) {
      throw new Error('Data de início do contrato inválida (use AAAA-MM-DD).');
    }
    if (patch.fimContrato !== undefined && !isValidIsoDate(updatedFim)) {
      throw new Error('Data de término do contrato inválida (use AAAA-MM-DD).');
    }
    if (isValidIsoDate(updatedInicio) && isValidIsoDate(updatedFim) && updatedFim < updatedInicio) {
      throw new Error('A data de término do contrato deve ser igual ou posterior ao início.');
    }

    const updated: Unit = {
      ...current,
      numeroKitnet: nextNumber,
      codigoExibicao: nextLabel,
      metragem: patch.metragem !== undefined ? patch.metragem.trim() : current.metragem,
      valorAluguel: nextRent,
      inicioContrato: updatedInicio,
      fimContrato: updatedFim,
      dataAvisoRenovacao: addDaysISO(updatedFim, -(priv.settings.diasAvisoRenovacao || 40)),
      diaVencimento: nextDueDay,
      disponibilidade: patch.disponibilidade ?? current.disponibilidade,
      observacoes: patch.observacoes !== undefined ? patch.observacoes.trim() : current.observacoes,
      dataAtualizacao: now,
    };

    priv.units[idx] = updated;
    if (idempotencyKey) {
      priv.processedIdempotencyKeys[idempotencyKey] = { entityId: idUnidade, timestamp: now };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'ATUALIZAR_UNIDADE',
      entityType: 'unit',
      entityId: idUnidade,
      summary: `Unidade ${updated.codigoExibicao} atualizada (${updated.disponibilidade}).`,
      idempotencyKey,
    });
    saveDataset(priv, `Atualização da unidade ${updated.codigoExibicao}`, changeId);
    return updated;
  });
}

export async function createResident(input: {
  nome: string;
  cpf: string;
  idUnidade: string | null;
  pastaGoogleDrive?: string;
  dataInicio?: string | null;
  status?: 'Ativo' | 'Inativo' | 'Histórico';
  observacoes?: string;
  idempotencyKey?: string;
  changeId?: string;
  baseHash?: string;
}): Promise<{ resident: Resident; duplicate: boolean }> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    if (input.idempotencyKey && priv.processedIdempotencyKeys[input.idempotencyKey]) {
      const existingId = priv.processedIdempotencyKeys[input.idempotencyKey].entityId;
      const existing = priv.residents.find((r) => r.idMorador === existingId);
      if (existing) {
        const { cpf: _cpf, ...pub } = existing;
        return { resident: pub, duplicate: true };
      }
    }
    assertBaseHashMatch(priv, input.baseHash);

    if (!input.nome || !input.nome.trim()) {
      throw new Error('Informe o nome do morador.');
    }
    const driveUrl = input.pastaGoogleDrive?.trim() || '';
    if (driveUrl && !driveUrl.startsWith('https://')) {
      throw new Error('Informe um link HTTPS válido para a pasta do Google Drive.');
    }
    if (!validateCpf(input.cpf)) {
      throw new Error('CPF inválido. Verifique os dígitos informados.');
    }

    const formattedCpf = formatCpf(input.cpf);
    const duplicateCpf = priv.residents.some((r) => formatCpf(r.cpf) === formattedCpf);
    if (duplicateCpf) {
      throw new Error('Já existe um morador cadastrado com este CPF.');
    }

    const unit = input.idUnidade ? priv.units.find((u) => u.idUnidade === input.idUnidade) : undefined;
    if (input.idUnidade && !unit) {
      throw new Error('Unidade vinculada não encontrada.');
    }
    const unidadeLabel = unit ? unit.codigoExibicao : 'Sem unidade vinculada';

    const nextIdx =
      priv.residents.reduce((max, r) => Math.max(max, Number(r.idMorador.replace(/\D/g, '')) || 0), 0) + 1;
    const now = new Date().toISOString();

    const newRes: PrivateResident = {
      idMorador: `MOR-${String(nextIdx).padStart(4, '0')}`,
      nome: input.nome.trim(),
      cpf: formattedCpf,
      cpfMasked: maskCpf(formattedCpf),
      cpfValid: true,
      idUnidade: unit ? unit.idUnidade : null,
      unidadeLabel,
      pastaGoogleDrive: driveUrl,
      dataInicio: input.dataInicio || now.slice(0, 10),
      status: input.status || 'Ativo',
      observacoes: input.observacoes?.trim() || '',
      historicoOcupacao: unit
        ? [
            {
              idUnidade: unit.idUnidade,
              unidadeLabel: unit.codigoExibicao,
              dataInicio: input.dataInicio || now.slice(0, 10),
              dataFim: null,
              observacao: 'Cadastro inicial pelo aplicativo.',
            },
          ]
        : [],
      sourceRow: null,
      dataCriacao: now,
      dataAtualizacao: now,
      origemRegistro: 'app_web',
    };

    if (unit && newRes.status === 'Ativo') {
      unit.disponibilidade = 'Ocupada';
      unit.dataAtualizacao = now;
    }

    priv.residents.push(newRes);
    if (input.idempotencyKey) {
      priv.processedIdempotencyKeys[input.idempotencyKey] = {
        entityId: newRes.idMorador,
        timestamp: now,
      };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'CRIAR_MORADOR',
      entityType: 'resident',
      entityId: newRes.idMorador,
      summary: `Morador ${newRes.nome} cadastrado (${unidadeLabel}).`,
      idempotencyKey: input.idempotencyKey,
    });
    saveDataset(priv, `Cadastro do morador ${newRes.nome}`, input.changeId);
    const { cpf: _cpf, ...pub } = newRes;
    return { resident: pub, duplicate: false };
  });
}

export async function updateResident(
  idMorador: string,
  patch: Partial<{
    nome: string;
    cpf: string;
    idUnidade: string | null;
    pastaGoogleDrive: string;
    dataInicio: string | null;
    status: 'Ativo' | 'Inativo' | 'Histórico';
    observacoes: string;
  }>,
  idempotencyKey?: string,
  changeId?: string,
  baseHash?: string
): Promise<Resident> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    const idx = priv.residents.findIndex((r) => r.idMorador === idMorador);
    if (idx === -1) throw new Error('Morador não encontrado.');

    const current = priv.residents[idx];
    if (idempotencyKey && priv.processedIdempotencyKeys[idempotencyKey]) {
      const { cpf: _cpf, ...pub } = current;
      return pub;
    }
    assertBaseHashMatch(priv, baseHash);

    const now = new Date().toISOString();
    let cpfValue = current.cpf;
    let cpfValid = current.cpfValid;
    let cpfMasked = current.cpfMasked;

    if (patch.cpf && patch.cpf.trim()) {
      if (!validateCpf(patch.cpf)) {
        throw new Error('CPF inválido. Verifique os dígitos informados.');
      }
      const formatted = formatCpf(patch.cpf);
      const duplicateCpf = priv.residents.some(
        (r) => r.idMorador !== idMorador && formatCpf(r.cpf) === formatted
      );
      if (duplicateCpf) {
        throw new Error('Outro morador já possui este CPF.');
      }
      cpfValue = formatted;
      cpfMasked = maskCpf(formatted);
      cpfValid = true;
    }

    if (patch.nome !== undefined && !patch.nome.trim()) {
      throw new Error('Informe o nome do morador.');
    }
    if (patch.pastaGoogleDrive !== undefined) {
      const trimmedDrive = patch.pastaGoogleDrive.trim();
      if (trimmedDrive && !trimmedDrive.startsWith('https://')) {
        throw new Error('Informe um link HTTPS válido para a pasta do Google Drive.');
      }
    }

    const nextUnitId = patch.idUnidade !== undefined ? patch.idUnidade : current.idUnidade;
    const unit = nextUnitId ? priv.units.find((u) => u.idUnidade === nextUnitId) : undefined;
    if (nextUnitId && !unit) {
      throw new Error('Unidade vinculada não encontrada.');
    }
    const nextUnitLabel = unit ? unit.codigoExibicao : 'Sem unidade vinculada';

    const history = [...current.historicoOcupacao];
    if (nextUnitId && nextUnitId !== current.idUnidade) {
      if (history.length > 0 && !history[history.length - 1].dataFim) {
        history[history.length - 1] = {
          ...history[history.length - 1],
          dataFim: now.slice(0, 10),
        };
      }
      history.push({
        idUnidade: nextUnitId,
        unidadeLabel: nextUnitLabel,
        dataInicio: now.slice(0, 10),
        dataFim: null,
        observacao: 'Transferência ou atualização de unidade.',
      });
    }

    const updated: PrivateResident = {
      ...current,
      nome: patch.nome !== undefined ? patch.nome.trim() : current.nome,
      cpf: cpfValue,
      cpfMasked,
      cpfValid,
      idUnidade: nextUnitId,
      unidadeLabel: nextUnitLabel,
      pastaGoogleDrive:
        patch.pastaGoogleDrive !== undefined ? patch.pastaGoogleDrive.trim() : current.pastaGoogleDrive,
      dataInicio: patch.dataInicio !== undefined ? patch.dataInicio : current.dataInicio,
      status: patch.status ?? current.status,
      observacoes: patch.observacoes !== undefined ? patch.observacoes.trim() : current.observacoes,
      historicoOcupacao: history,
      dataAtualizacao: now,
    };

    priv.residents[idx] = updated;
    if (idempotencyKey) {
      priv.processedIdempotencyKeys[idempotencyKey] = { entityId: idMorador, timestamp: now };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'ATUALIZAR_MORADOR',
      entityType: 'resident',
      entityId: idMorador,
      summary: `Cadastro de ${updated.nome} atualizado (${updated.unidadeLabel}, ${updated.status}).`,
      idempotencyKey,
    });
    saveDataset(priv, `Atualização do morador ${updated.nome}`, changeId);
    const { cpf: _cpf, ...pub } = updated;
    return pub;
  });
}

export async function createTransaction(input: {
  descricao: string;
  tipo: TransactionType;
  valor: number | null;
  extraMulta?: number | null;
  dataVencimento: string;
  status: TransactionStatus;
  contraparte: string;
  idMorador?: string | null;
  idUnidade?: string | null;
  observacao?: string;
  idempotencyKey?: string;
  changeId?: string;
  baseHash?: string;
}): Promise<{ transaction: FinancialTransaction; duplicate: boolean }> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    if (input.idempotencyKey && priv.processedIdempotencyKeys[input.idempotencyKey]) {
      const existingId = priv.processedIdempotencyKeys[input.idempotencyKey].entityId;
      const existing = priv.financialTransactions.find((t) => t.idLancamento === existingId);
      if (existing) return { transaction: existing, duplicate: true };
    }
    assertBaseHashMatch(priv, input.baseHash);

    if (!input.descricao || !input.descricao.trim()) {
      throw new Error('Informe a descrição do lançamento financeiro.');
    }

    if (input.tipo !== 'Receita' && input.tipo !== 'Despesa') {
      throw new Error('Novos lançamentos exigem natureza financeira definida (Receita ou Despesa).');
    }

    if (!isValidIsoDate(input.dataVencimento)) {
      throw new Error('Informe uma data de vencimento válida (AAAA-MM-DD).');
    }

    const amountVal = input.valor !== null && input.valor !== undefined ? Number(input.valor) : 0;
    const extraVal =
      input.extraMulta !== null && input.extraMulta !== undefined ? Number(input.extraMulta) : null;

    if (!Number.isFinite(amountVal) || amountVal < 0 || (extraVal !== null && (!Number.isFinite(extraVal) || extraVal < 0))) {
      throw new Error('Valores financeiros devem ser números positivos válidos.');
    }
    if (amountVal <= 0 && (!extraVal || extraVal <= 0)) {
      throw new Error('Informe um valor principal ou valor de extra/multa maior que zero.');
    }

    const resident = input.idMorador
      ? priv.residents.find((r) => r.idMorador === input.idMorador)
      : undefined;
    if (input.idMorador && !resident) {
      throw new Error('Morador vinculado ao lançamento não encontrado.');
    }
    const unit = input.idUnidade ? priv.units.find((u) => u.idUnidade === input.idUnidade) : undefined;
    if (input.idUnidade && !unit) {
      throw new Error('Unidade vinculada ao lançamento não encontrada.');
    }
    const contraparteText = input.contraparte?.trim() || resident?.nome || 'Não informado';
    const contraparteTipo: CounterpartyType = resident
      ? 'Morador'
      : contraparteText === 'Não informado'
      ? 'Não informado'
      : input.tipo === 'Despesa'
      ? 'Fornecedor'
      : 'Ex-Morador';

    const nextIdx =
      priv.financialTransactions.reduce(
        (max, t) => Math.max(max, Number(t.idLancamento.replace(/\D/g, '')) || 0),
        0
      ) + 1;
    const now = new Date().toISOString();

    const newTx: FinancialTransaction = {
      idLancamento: `FIN-${String(nextIdx).padStart(4, '0')}`,
      descricao: input.descricao.trim(),
      descricaoNormalizada: normalizeDescriptionLabel(input.descricao),
      categoriaNormalizada: inferCategory(input.descricao),
      tipo: input.tipo,
      valor: amountVal > 0 ? amountVal : null,
      extraMulta: extraVal && extraVal > 0 ? extraVal : null,
      dataVencimento: input.dataVencimento,
      status: input.status,
      contraparte: contraparteText,
      contraparteNormalizada: normalizeCounterpartyLabel(contraparteText),
      contraparteTipo,
      idMorador: resident ? resident.idMorador : input.idMorador || null,
      idUnidade: input.idUnidade || resident?.idUnidade || null,
      dataInicio: null,
      observacao: input.observacao?.trim() || '',
      classificationNeedsReview: false,
      sourceRow: null,
      dataCriacao: now,
      dataAtualizacao: now,
      origemRegistro: 'app_web',
    };

    priv.financialTransactions.push(newTx);
    if (input.idempotencyKey) {
      priv.processedIdempotencyKeys[input.idempotencyKey] = {
        entityId: newTx.idLancamento,
        timestamp: now,
      };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'CRIAR_LANCAMENTO',
      entityType: 'transaction',
      entityId: newTx.idLancamento,
      summary: `${newTx.tipo}: ${newTx.descricao} (${newTx.status}) — ${newTx.contraparte}.`,
      idempotencyKey: input.idempotencyKey,
    });
    saveDataset(priv, `Lançamento ${newTx.idLancamento} (${newTx.descricao})`, input.changeId);
    return { transaction: newTx, duplicate: false };
  });
}

export async function updateTransaction(
  idLancamento: string,
  patch: Partial<{
    descricao: string;
    tipo: TransactionType | null;
    valor: number | null;
    extraMulta: number | null;
    dataVencimento: string;
    status: TransactionStatus;
    contraparte: string;
    idMorador: string | null;
    idUnidade: string | null;
    observacao: string;
    classificationNeedsReview: boolean;
  }>,
  idempotencyKey?: string,
  changeId?: string,
  baseHash?: string
): Promise<FinancialTransaction> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    const idx = priv.financialTransactions.findIndex((t) => t.idLancamento === idLancamento);
    if (idx === -1) throw new Error('Lançamento financeiro não encontrado.');

    const current = priv.financialTransactions[idx];
    if (idempotencyKey && priv.processedIdempotencyKeys[idempotencyKey]) {
      return current;
    }
    assertBaseHashMatch(priv, baseHash);

    const now = new Date().toISOString();
    const nextDesc = patch.descricao !== undefined ? patch.descricao.trim() : current.descricao;
    if (!nextDesc) {
      throw new Error('Informe a descrição do lançamento financeiro.');
    }
    if (patch.dataVencimento !== undefined && !isValidIsoDate(patch.dataVencimento)) {
      throw new Error('Informe uma data de vencimento válida (AAAA-MM-DD).');
    }
    const nextValor = patch.valor !== undefined ? patch.valor : current.valor;
    const nextExtra = patch.extraMulta !== undefined ? patch.extraMulta : current.extraMulta;
    if (
      (nextValor !== null && (!Number.isFinite(Number(nextValor)) || Number(nextValor) < 0)) ||
      (nextExtra !== null && (!Number.isFinite(Number(nextExtra)) || Number(nextExtra) < 0))
    ) {
      throw new Error('Valores financeiros devem ser números positivos válidos.');
    }
    const nextMoradorId = patch.idMorador !== undefined ? patch.idMorador : current.idMorador;
    if (nextMoradorId && !priv.residents.some((r) => r.idMorador === nextMoradorId)) {
      throw new Error('Morador vinculado ao lançamento não encontrado.');
    }
    const nextUnidadeId = patch.idUnidade !== undefined ? patch.idUnidade : current.idUnidade;
    if (nextUnidadeId && !priv.units.some((u) => u.idUnidade === nextUnidadeId)) {
      throw new Error('Unidade vinculada ao lançamento não encontrada.');
    }

    const nextContraparte =
      patch.contraparte !== undefined ? patch.contraparte.trim() : current.contraparte;

    const updated: FinancialTransaction = {
      ...current,
      descricao: nextDesc,
      descricaoNormalizada: normalizeDescriptionLabel(nextDesc),
      categoriaNormalizada: inferCategory(nextDesc),
      tipo: patch.tipo !== undefined ? patch.tipo : current.tipo,
      valor: nextValor !== null ? Number(nextValor) : null,
      extraMulta: nextExtra !== null ? Number(nextExtra) : null,
      dataVencimento: patch.dataVencimento ?? current.dataVencimento,
      status: patch.status ?? current.status,
      contraparte: nextContraparte,
      contraparteNormalizada: normalizeCounterpartyLabel(nextContraparte),
      idMorador: nextMoradorId,
      idUnidade: nextUnidadeId,
      observacao: patch.observacao !== undefined ? patch.observacao.trim() : current.observacao,
      classificationNeedsReview:
        patch.classificationNeedsReview !== undefined
          ? patch.classificationNeedsReview
          : current.classificationNeedsReview,
      dataAtualizacao: now,
    };

    priv.financialTransactions[idx] = updated;
    if (idempotencyKey) {
      priv.processedIdempotencyKeys[idempotencyKey] = { entityId: idLancamento, timestamp: now };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'ATUALIZAR_LANCAMENTO',
      entityType: 'transaction',
      entityId: idLancamento,
      summary: `Lançamento ${idLancamento} atualizado (${updated.descricao} — ${updated.status}).`,
      idempotencyKey,
    });
    saveDataset(priv, `Atualização do lançamento ${idLancamento}`, changeId);
    return updated;
  });
}

export async function deleteTransaction(
  idLancamento: string,
  idempotencyKey?: string,
  changeId?: string,
  baseHash?: string
): Promise<void> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    if (idempotencyKey && priv.processedIdempotencyKeys[idempotencyKey]) {
      return;
    }
    assertBaseHashMatch(priv, baseHash);
    const idx = priv.financialTransactions.findIndex((t) => t.idLancamento === idLancamento);
    if (idx === -1) throw new Error('Lançamento não encontrado.');
    const [removed] = priv.financialTransactions.splice(idx, 1);
    const now = new Date().toISOString();
    if (idempotencyKey) {
      priv.processedIdempotencyKeys[idempotencyKey] = { entityId: idLancamento, timestamp: now };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'EXCLUIR_LANCAMENTO',
      entityType: 'transaction',
      entityId: idLancamento,
      summary: `Exclusão confirmada do lançamento ${idLancamento} (${removed.descricao}).`,
      idempotencyKey,
    });
    saveDataset(priv, `Exclusão confirmada de ${idLancamento}`, changeId);
  });
}

export async function resolveDiscrepancy(
  id: string,
  status: 'acknowledged' | 'resolved',
  resolutionNote?: string,
  changeId?: string,
  idempotencyKey?: string,
  baseHash?: string
): Promise<DataDiscrepancy> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    const disc = priv.discrepancies.find((d) => d.id === id);
    if (!disc) throw new Error('Divergência não encontrada.');
    if (idempotencyKey && priv.processedIdempotencyKeys[idempotencyKey]) {
      return disc;
    }
    assertBaseHashMatch(priv, baseHash);
    if (status !== 'acknowledged' && status !== 'resolved') {
      throw new Error('Status de divergência inválido.');
    }

    disc.status = status;
    if (resolutionNote) disc.resolutionNote = resolutionNote.trim();
    const now = new Date().toISOString();
    if (idempotencyKey) {
      priv.processedIdempotencyKeys[idempotencyKey] = { entityId: id, timestamp: now };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'AUDITORIA_DIVERGENCIA',
      entityType: 'system',
      entityId: id,
      summary: `Divergência ${id} marcada como "${status}".`,
      idempotencyKey,
    });
    saveDataset(priv, undefined, changeId || `DISC-${id}`);
    return disc;
  });
}

export async function updateSettings(
  patch: Partial<AppSettings>,
  changeId?: string,
  idempotencyKey?: string,
  baseHash?: string
): Promise<AppSettings> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    if (idempotencyKey && priv.processedIdempotencyKeys[idempotencyKey]) {
      return priv.settings;
    }
    assertBaseHashMatch(priv, baseHash);

    const sanitizedPatch: Partial<AppSettings> = {};
    if (typeof patch.diasAvisoRenovacao === 'number' && Number.isFinite(patch.diasAvisoRenovacao)) {
      sanitizedPatch.diasAvisoRenovacao = patch.diasAvisoRenovacao;
    }
    if (typeof patch.diaVencimentoPadrao === 'number' && Number.isFinite(patch.diaVencimentoPadrao)) {
      sanitizedPatch.diaVencimentoPadrao = patch.diaVencimentoPadrao;
    }
    if (
      typeof patch.alertaContratoVencendoDias === 'number' &&
      Number.isFinite(patch.alertaContratoVencendoDias)
    ) {
      sanitizedPatch.alertaContratoVencendoDias = patch.alertaContratoVencendoDias;
    }
    if (typeof patch.googleSpreadsheetId === 'string') {
      sanitizedPatch.googleSpreadsheetId = patch.googleSpreadsheetId;
    }
    if (typeof patch.googleSheetGid === 'string') {
      sanitizedPatch.googleSheetGid = patch.googleSheetGid;
    }
    if (typeof patch.autoBackupOnMutation === 'boolean') {
      sanitizedPatch.autoBackupOnMutation = patch.autoBackupOnMutation;
    }

    priv.settings = {
      ...priv.settings,
      ...sanitizedPatch,
    };
    const now = new Date().toISOString();
    if (idempotencyKey) {
      priv.processedIdempotencyKeys[idempotencyKey] = { entityId: 'SETTINGS', timestamp: now };
    }
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'ATUALIZAR_CONFIGURACOES',
      entityType: 'system',
      entityId: 'SETTINGS',
      summary: 'Configurações administrativas atualizadas.',
      idempotencyKey,
    });
    saveDataset(priv, undefined, changeId || 'SET-UPDATE');
    return priv.settings;
  });
}

export async function createManualSnapshot(reason: string): Promise<CanonicalDatasetPublic> {
  return serializeWrite(() => {
    const priv = loadPrivateDataset();
    const now = new Date().toISOString();
    priv.auditLog.unshift({
      id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      actor: 'admin',
      action: 'SNAPSHOT_MANUAL',
      entityType: 'backup',
      entityId: `v${priv.metadata.jsonVersion + 1}`,
      summary: `Snapshot manual criado: ${reason}`,
    });
    saveDataset(priv, reason || 'Backup manual solicitado pelo administrador', `SNAP-${priv.metadata.jsonVersion + 1}`);
    return toPublicDataset(priv);
  });
}

export class RevisionRegressionError extends Error {
  readonly code = 'REVISION_REGRESSION_BLOCKED';
  readonly currentRevision: number;
  readonly incomingRevision: number | null;
  readonly currentTransactionCount: number;
  readonly incomingTransactionCount: number;

  constructor(params: {
    currentRevision: number;
    incomingRevision: number | null;
    currentTransactionCount: number;
    incomingTransactionCount: number;
    message: string;
  }) {
    super(params.message);
    this.name = 'RevisionRegressionError';
    this.currentRevision = params.currentRevision;
    this.incomingRevision = params.incomingRevision;
    this.currentTransactionCount = params.currentTransactionCount;
    this.incomingTransactionCount = params.incomingTransactionCount;
  }
}

export interface RestoreBackupOptions {
  confirmRegression?: boolean;
  adminConfirmed?: boolean;
  regressionReason?: string;
}

export async function restoreFromJsonBackup(
  payload: unknown,
  options?: RestoreBackupOptions
): Promise<CanonicalDatasetPublic> {
  return serializeWrite(() => {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Arquivo JSON inválido.');
    }

    const rawObj = payload as Record<string, unknown>;
    let unitsRaw: Unit[] | undefined;
    let residentsRaw: PrivateResident[] | undefined;
    let txRaw: FinancialTransaction[] | undefined;
    let discrepanciesRaw: DataDiscrepancy[] | undefined;
    let settingsRaw: AppSettings | undefined;
    let expectedHash: string | undefined;
    let incomingRevision: number | null = null;

    if (rawObj.data && typeof rawObj.data === 'object') {
      const dataObj = rawObj.data as {
        unidades?: Unit[];
        moradores?: PrivateResident[];
        lancamentos?: FinancialTransaction[];
      };
      unitsRaw = dataObj.unidades;
      residentsRaw = dataObj.moradores;
      txRaw = dataObj.lancamentos;
      discrepanciesRaw = Array.isArray(rawObj.discrepancies)
        ? (rawObj.discrepancies as DataDiscrepancy[])
        : undefined;
      settingsRaw =
        rawObj.settings && typeof rawObj.settings === 'object'
          ? (rawObj.settings as AppSettings)
          : undefined;
      expectedHash = typeof rawObj.hash === 'string' ? rawObj.hash : undefined;
      incomingRevision =
        typeof rawObj.revision === 'number' && Number.isInteger(rawObj.revision)
          ? rawObj.revision
          : null;
    } else {
      const legacy = rawObj as Partial<CanonicalDatasetPrivate>;
      unitsRaw = legacy.units;
      residentsRaw = legacy.residents;
      txRaw = legacy.financialTransactions;
      discrepanciesRaw = legacy.discrepancies;
      settingsRaw = legacy.settings;
      expectedHash =
        typeof legacy.metadata?.hash === 'string' ? legacy.metadata.hash : undefined;
      incomingRevision =
        typeof legacy.metadata?.revision === 'number' &&
        Number.isInteger(legacy.metadata.revision)
          ? legacy.metadata.revision
          : null;
    }

    if (!Array.isArray(unitsRaw) || !Array.isArray(residentsRaw) || !Array.isArray(txRaw)) {
      throw new Error(
        'Estrutura incompatível: informe data.unidades/moradores/lancamentos (KITNET_ADM_PRO_BACKUP.json) ou units/residents/financialTransactions.'
      );
    }

    const seenUnitIds = new Set<string>();
    for (const u of unitsRaw) {
      if (!u || typeof u !== 'object' || typeof u.idUnidade !== 'string' || !u.idUnidade.trim()) {
        throw new Error('Estrutura de unidade inválida no arquivo de backup.');
      }
      if (seenUnitIds.has(u.idUnidade)) {
        throw new Error(`ID de unidade duplicado no backup: ${u.idUnidade}.`);
      }
      if (typeof u.valorAluguel !== 'number' || !Number.isFinite(u.valorAluguel)) {
        throw new Error(`Valor de aluguel inválido na unidade ${u.idUnidade}.`);
      }
      seenUnitIds.add(u.idUnidade);
    }

    const seenResidentIds = new Set<string>();
    for (const r of residentsRaw) {
      if (
        !r ||
        typeof r !== 'object' ||
        typeof r.idMorador !== 'string' ||
        !r.idMorador.trim() ||
        typeof r.nome !== 'string' ||
        !r.nome.trim()
      ) {
        throw new Error('Estrutura de morador inválida no arquivo de backup.');
      }
      if (seenResidentIds.has(r.idMorador)) {
        throw new Error(`ID de morador duplicado no backup: ${r.idMorador}.`);
      }
      seenResidentIds.add(r.idMorador);
    }

    const seenTxIds = new Set<string>();
    for (const t of txRaw) {
      if (
        !t ||
        typeof t !== 'object' ||
        typeof t.idLancamento !== 'string' ||
        !t.idLancamento.trim() ||
        typeof t.descricao !== 'string' ||
        !t.descricao.trim()
      ) {
        throw new Error('Estrutura de lançamento financeiro inválida no arquivo de backup.');
      }
      if (seenTxIds.has(t.idLancamento)) {
        throw new Error(`ID de lançamento duplicado no backup: ${t.idLancamento}.`);
      }
      seenTxIds.add(t.idLancamento);
    }

    if (rawObj.app === 'KITNET_ADM_PRO' && (!expectedHash || !/^[a-f0-9]{64}$/i.test(expectedHash))) {
      throw new Error(
        'Integridade comprometida: backup oficial sem assinatura SHA-256 válida.'
      );
    }

    const normalizedUnits = unitsRaw.map((u) => ({
      ...u,
      origemRegistro: u.origemRegistro || ('json_restore' as const),
    }));
    const normalizedResidents: PrivateResident[] = residentsRaw.map((r) => {
      const rawCpf = r.cpf || '';
      return {
        ...r,
        cpf: rawCpf,
        cpfMasked: rawCpf ? maskCpf(rawCpf) : r.cpfMasked,
        cpfValid: rawCpf ? validateCpf(rawCpf) : r.cpfValid,
        origemRegistro: r.origemRegistro || ('json_restore' as const),
      };
    });
    const normalizedTx = txRaw.map((t) => ({
      ...t,
      origemRegistro: t.origemRegistro || ('json_restore' as const),
    }));

    if (expectedHash) {
      const actualHash = computeCanonicalHash({
        units: unitsRaw,
        residents: residentsRaw,
        financialTransactions: txRaw,
      });
      if (actualHash !== expectedHash) {
        throw new Error(
          'Integridade comprometida: o hash SHA-256 do arquivo de backup não corresponde aos registros internos.'
        );
      }
    }

    const current = loadPrivateDataset();
    const currentRevision = current.metadata.revision || 1;
    const isRevisionLower = incomingRevision === null || incomingRevision < currentRevision;
    const isSameRevisionShrink =
      incomingRevision === currentRevision &&
      normalizedTx.length < current.financialTransactions.length;

    if (isRevisionLower || isSameRevisionShrink) {
      if (!options?.confirmRegression || !options?.adminConfirmed) {
        throw new RevisionRegressionError({
          currentRevision,
          incomingRevision,
          currentTransactionCount: current.financialTransactions.length,
          incomingTransactionCount: normalizedTx.length,
          message:
            incomingRevision === null
              ? `Restauração bloqueada: o arquivo não possui número de revisão canônica verificável (base ativa está em Rev. #${currentRevision}). Confirme explicitamente com senha administrativa para prosseguir com snapshot prévio.`
              : isSameRevisionShrink
              ? `Restauração bloqueada: o arquivo da Rev. #${incomingRevision} possui menos lançamentos (${normalizedTx.length}) do que a base ativa (${current.financialTransactions.length}). Confirme explicitamente com senha administrativa para prosseguir.`
              : `Restauração bloqueada por proteção contra regressão: o arquivo está em Rev. #${incomingRevision} (inferior à revisão ativa Rev. #${currentRevision}). Confirme explicitamente com senha administrativa para restaurar após snapshot prévio.`,
        });
      }
    }

    const isExceptionalRegression = isRevisionLower || isSameRevisionShrink;
    saveDataset(
      current,
      isExceptionalRegression
        ? 'Snapshot de segurança automático pré-restauração (regressão autorizada)'
        : 'Snapshot de segurança automático pré-restauração',
      'PRE-RESTORE'
    );

    const now = new Date().toISOString();
    const safeReason = options?.regressionReason?.trim()
      ? options.regressionReason.trim().slice(0, 140)
      : 'Procedimento excepcional autorizado pelo administrador';
    const restored: CanonicalDatasetPrivate = {
      ...current,
      settings: settingsRaw ? { ...current.settings, ...settingsRaw } : current.settings,
      units: normalizedUnits,
      residents: normalizedResidents,
      financialTransactions: normalizedTx,
      discrepancies: discrepanciesRaw || current.discrepancies,
      auditLog: [
        {
          id: `AUD-${crypto.randomUUID().slice(0, 8)}`,
          timestamp: now,
          actor: 'admin',
          action: isExceptionalRegression
            ? 'RESTAURACAO_EXCEPCIONAL_REGRESSAO'
            : 'RESTAURACAO_JSON',
          entityType: 'backup',
          entityId: `v${current.metadata.jsonVersion + 1}`,
          summary: isExceptionalRegression
            ? `Restauração excepcional autorizada (origem Rev. #${
                incomingRevision ?? 'legada'
              } sobre Rev. #${currentRevision}) — ${normalizedUnits.length}U, ${normalizedResidents.length}M, ${normalizedTx.length}F. Motivo: ${safeReason}.`
            : `Restauração executada via JSON (${normalizedUnits.length} unidades, ${normalizedResidents.length} moradores, ${normalizedTx.length} lançamentos).`,
        },
        ...current.auditLog,
      ],
      snapshots: current.snapshots,
    };

    saveDataset(
      restored,
      isExceptionalRegression
        ? 'Restauração excepcional com regressão confirmada pelo administrador'
        : 'Restauração confirmada a partir de backup JSON',
      isExceptionalRegression ? 'RESTORE-REGRESSION-CONFIRMED' : 'RESTORE-JSON'
    );
    return toPublicDataset(restored);
  });
}
