const BUSINESS_TIME_ZONE = 'America/Sao_Paulo';

function businessDateParts(date = new Date()): Record<string, string> {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: BUSINESS_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date).map((part) => [part.type, part.value]),
  );
}

/** Data civil usada nos vencimentos e rotinas operacionais da MovSat. */
export function businessDate(): string {
  const parts = businessDateParts();
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Competência mensal no fuso operacional da MovSat. */
export function businessMonth(date = new Date()): string {
  const parts = businessDateParts(date);
  return `${parts.year}-${parts.month}`;
}
