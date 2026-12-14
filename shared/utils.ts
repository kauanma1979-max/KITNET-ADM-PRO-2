export function formatBRL(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return 'R$ 0,00';
  }
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

export function formatDateBR(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function normalizeCpfDigits(cpf: string): string {
  return cpf.replace(/\D/g, '');
}

export function formatCpf(cpf: string): string {
  const digits = normalizeCpfDigits(cpf);
  if (digits.length !== 11) return cpf;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

export function maskCpf(cpf: string): string {
  const digits = normalizeCpfDigits(cpf);
  if (digits.length !== 11) {
    return '***.***.***-**';
  }
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

export function validateCpf(cpf: string): boolean {
  const digits = normalizeCpfDigits(cpf);
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  if (remainder === 10 || remainder === 11) remainder = 0;
  if (remainder !== Number(digits[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  if (remainder === 10 || remainder === 11) remainder = 0;
  return remainder === Number(digits[10]);
}

export function addDaysISO(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return isoDate;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function diffDaysISO(fromISO: string, toISO: string): number {
  const f = /^(\d{4})-(\d{2})-(\d{2})/.exec(fromISO);
  const t = /^(\d{4})-(\d{2})-(\d{2})/.exec(toISO);
  if (!f || !t) return 0;
  const d1 = Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3]));
  const d2 = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((d2 - d1) / (1000 * 60 * 60 * 24));
}

export function getTodayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export function normalizeTextKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

export function inferCategory(description: string): string {
  const norm = normalizeTextKey(description);
  if (norm.includes('ALUGUEL')) return 'Aluguel';
  if (norm.includes('LAVAGEM')) return 'Lavagem de Roupa';
  if (norm.includes('ENERGIA')) return 'Energia Elétrica';
  if (norm.includes('SEGURO FIANCA')) return 'Seguro Fiança';
  if (norm.includes('MULTA')) return 'Multa Contratual';
  if (norm.includes('TAXA BOLETO')) return 'Taxa Bancária';
  if (norm.includes('GAS')) return 'Gás';
  if (norm.includes('DIARIAS')) return 'Diárias';
  return 'Outros';
}

export function normalizeDescriptionLabel(description: string): string {
  const norm = normalizeTextKey(description);
  if (norm === 'ALUGUEL LOCACAO' || norm === 'ALUGUEL DE LOCACAO') return 'ALUGUEL DE LOCAÇÃO';
  if (norm === 'ENERGIA KIT 01' || norm === 'ENERGIA - KITNET 01' || norm === 'ENERGIA KITNET 01') {
    return 'ENERGIA KITNET 01';
  }
  if (norm === 'ENERGIA KIT 02' || norm === 'ENERGIA - KITNET 02' || norm === 'ENERGIA KITNET 02') {
    return 'ENERGIA KITNET 02';
  }
  if (norm.includes('SEGURO FIANCA') && (norm.includes('ALEXANDRO') || norm.includes('ALEXSANDRO'))) {
    return 'SEGURO FIANÇA - ALEXANDRO';
  }
  return description.trim();
}

export function normalizeCounterpartyLabel(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return 'Não informado';
  const norm = normalizeTextKey(raw);
  if (norm === 'PORTO SEGURO') return 'Porto Seguro';
  if (norm === 'TOO SEGUROS') return 'TOO Seguros';
  if (norm === 'ARMANDO SILVA SOUSA') return 'Armando Silva Sousa';
  if (norm === 'ALEXANDRO DONIZETI DOMINGOS') return 'Alexandro Donizeti Domingos';
  if (norm === 'GAS SAO BENTO') return 'Gás São Bento';
  return raw.trim();
}
