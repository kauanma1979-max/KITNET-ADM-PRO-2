export type RecordOrigin = 'xlsx_seed' | 'app_web' | 'json_restore';

export type UnitAvailability = 'Ocupada' | 'Disponível' | 'Manutenção';

export interface Unit {
  idUnidade: string;
  numeroKitnet: number;
  numeroKitnetRaw: number | string;
  codigoExibicao: string;
  metragem: string;
  valorAluguel: number;
  valorAluguelRaw: string | number;
  inicioContrato: string;
  fimContrato: string;
  tempoRestanteRaw: string | number | null;
  dataAvisoRenovacao: string;
  dataAvisoRenovacaoRaw: string | null;
  diaVencimento: number;
  diaVencimentoRaw: string;
  disponibilidade: UnitAvailability;
  observacoes: string;
  observacoesQualidade: string[];
  sourceRow: number | null;
  dataCriacao: string;
  dataAtualizacao: string;
  origemRegistro: RecordOrigin;
}

export interface ResidentOccupancyRecord {
  idUnidade: string;
  unidadeLabel: string;
  dataInicio: string | null;
  dataFim: string | null;
  observacao?: string;
}

export type ResidentStatus = 'Ativo' | 'Inativo' | 'Histórico';

export interface Resident {
  idMorador: string;
  nome: string;
  cpfMasked: string;
  cpfValid: boolean;
  idUnidade: string | null;
  unidadeLabel: string;
  pastaGoogleDrive: string;
  dataInicio: string | null;
  status: ResidentStatus;
  observacoes: string;
  historicoOcupacao: ResidentOccupancyRecord[];
  sourceRow: number | null;
  dataCriacao: string;
  dataAtualizacao: string;
  origemRegistro: RecordOrigin;
}

export type TransactionType = 'Receita' | 'Despesa';
export type TransactionStatus = 'Aguardando pgto' | 'Liquidado/Recebido';
export type CounterpartyType = 'Morador' | 'Ex-Morador' | 'Fornecedor' | 'Não informado';

export interface FinancialTransaction {
  idLancamento: string;
  descricao: string;
  descricaoNormalizada: string;
  categoriaNormalizada: string;
  tipo: TransactionType | null;
  valor: number | null;
  extraMulta: number | null;
  dataVencimento: string;
  status: TransactionStatus;
  contraparte: string;
  contraparteNormalizada: string;
  contraparteTipo: CounterpartyType;
  idMorador: string | null;
  idUnidade: string | null;
  dataInicio: string | null;
  observacao: string;
  classificationNeedsReview: boolean;
  sourceRow: number | null;
  dataCriacao: string;
  dataAtualizacao: string;
  origemRegistro: RecordOrigin;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  entityType: 'unit' | 'resident' | 'transaction' | 'system' | 'backup';
  entityId: string;
  summary: string;
  idempotencyKey?: string;
}

export interface DataDiscrepancy {
  id: string;
  sheet: 'DASHBOARD' | 'UNIDADES' | 'MORADORES' | 'FINANCEIRO';
  severity: 'alta' | 'media' | 'informativa';
  title: string;
  description: string;
  affectedIds: string[];
  recommendedAction: string;
  status: 'open' | 'acknowledged' | 'resolved';
  resolutionNote?: string;
}

export interface CanonicalMetadata {
  projectName: string;
  schemaVersion: string;
  jsonVersion: number;
  jsonFileName: string;
  officialBackupFileName: string;
  revision: number;
  hash: string;
  lastChangeId: string;
  lastSyncAt: string;
  storageMode: 'server_private_json';
  googleDriveStatus: string;
  extractedAt: string;
  lastUpdatedAt: string;
  sourceWorkbookName: string;
  liveGoogleSheetVerified: boolean;
  liveGoogleSheetStatus: string;
  googleSpreadsheetId: string;
  googleSheetGid: string;
}

export interface AppSettings {
  diasAvisoRenovacao: number;
  diaVencimentoPadrao: number;
  alertaContratoVencendoDias: number;
  googleSpreadsheetId: string;
  googleSheetGid: string;
  autoBackupOnMutation: boolean;
}

export interface CanonicalDatasetPublic {
  metadata: CanonicalMetadata;
  settings: AppSettings;
  units: Unit[];
  residents: Resident[];
  financialTransactions: FinancialTransaction[];
  discrepancies: DataDiscrepancy[];
  auditLog: AuditLogEntry[];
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

export interface OutboxOperation {
  operationId: string;
  changeId: string;
  localVersion: number;
  sequence: number;
  idempotencyKey: string;
  operationType: 'create' | 'update' | 'delete' | 'resolve';
  entityType: 'unit' | 'resident' | 'transaction' | 'discrepancy' | 'settings';
  action: 'create' | 'update' | 'delete' | 'resolve';
  entityId?: string;
  payload: Record<string, unknown>;
  createdAt: string;
  baseHash?: string;
  resultHash?: string;
  serverSynced?: boolean;
  tempEntityId?: string;
  serverEntityId?: string;
  driveSyncStatus?:
    | 'not_applicable'
    | 'pending'
    | 'paused_auth'
    | 'reconciliation_required'
    | 'conflict'
    | 'verified';
  driveFileId?: string;
  driveRevision?: number;
  driveHash?: string;
  status: 'pending' | 'syncing' | 'synced' | 'conflict' | 'failed';
  retryCount: number;
  nextRetryAt: number;
  lastError?: string;
}
