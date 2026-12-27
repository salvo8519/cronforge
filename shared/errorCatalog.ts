export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_CRON'
  | 'UNAUTHORIZED'
  | 'INVALID_CREDENTIALS'
  | 'SESSION_EXPIRED'
  | 'CSRF_VALIDATION_FAILED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'ROUTE_NOT_FOUND'
  | 'CONFLICT'
  | 'CONCURRENCY_CONFLICT'
  | 'RATE_LIMIT_EXCEEDED'
  | 'SSRF_BLOCKED'
  | 'SANDBOX_POLICY_VIOLATION'
  | 'PAYLOAD_TOO_LARGE'
  | 'SERVICE_UNAVAILABLE'
  | 'DATABASE_UNAVAILABLE'
  | 'EXTERNAL_DEPENDENCY_ERROR'
  | 'INTERNAL_ERROR';

export interface ErrorCatalogEntry {
  status: number;
  en: string;
  it: string;
}

export const ERROR_CATALOG: Record<ErrorCode, ErrorCatalogEntry> = {
  VALIDATION_ERROR: {
    status: 400,
    en: 'Request validation failed. Check the highlighted fields and try again.',
    it: 'Validazione della richiesta fallita. Controlla i campi evidenziati e riprova.',
  },
  INVALID_CRON: {
    status: 400,
    en: 'The cron expression syntax is invalid.',
    it: 'La sintassi della espressione cron non e valida.',
  },
  UNAUTHORIZED: {
    status: 401,
    en: 'Authentication is required to access this resource.',
    it: 'Autenticazione richiesta per accedere a questa risorsa.',
  },
  INVALID_CREDENTIALS: {
    status: 401,
    en: 'Invalid email or password.',
    it: 'Email o password non validi.',
  },
  SESSION_EXPIRED: {
    status: 401,
    en: 'Your session has expired. Please sign in again.',
    it: 'La sessione e scaduta. Effettua di nuovo accesso.',
  },
  CSRF_VALIDATION_FAILED: {
    status: 403,
    en: 'Invalid or missing CSRF protection token.',
    it: 'Token di protezione CSRF mancante o non valido.',
  },
  FORBIDDEN: {
    status: 403,
    en: 'You do not have permission to perform this action.',
    it: 'Non hai i permessi necessari per eseguire questa azione.',
  },
  NOT_FOUND: {
    status: 404,
    en: 'The requested resource was not found.',
    it: 'La risorsa richiesta non e stata trovata.',
  },
  ROUTE_NOT_FOUND: {
    status: 404,
    en: 'API endpoint not found.',
    it: 'Endpoint API non trovato.',
  },
  CONFLICT: {
    status: 409,
    en: 'The operation conflicts with the current state of the resource.',
    it: 'Operazione in conflitto con lo stato attuale della risorsa.',
  },
  CONCURRENCY_CONFLICT: {
    status: 409,
    en: 'This job is already running and its concurrency policy forbids overlapping runs.',
    it: 'Il job e gia in esecuzione e la policy di concorrenza vieta esecuzioni sovrapposte.',
  },
  RATE_LIMIT_EXCEEDED: {
    status: 429,
    en: 'Too many requests. Please wait before retrying.',
    it: 'Troppe richieste. Attendi prima di riprovare.',
  },
  SSRF_BLOCKED: {
    status: 400,
    en: 'Outbound URL target is blocked by SSRF security policy.',
    it: 'URL di destinazione bloccato dalla policy di sicurezza SSRF.',
  },
  SANDBOX_POLICY_VIOLATION: {
    status: 400,
    en: 'Requested execution configuration violates sandbox security policy.',
    it: 'La configurazione di esecuzione viola la policy di sicurezza della sandbox.',
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    en: 'Payload exceeds the maximum allowed size.',
    it: 'Il payload supera la dimensione massima consentita.',
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    en: 'Service is temporarily unavailable.',
    it: 'Servizio temporaneamente non disponibile.',
  },
  DATABASE_UNAVAILABLE: {
    status: 503,
    en: 'Database connection is currently unavailable.',
    it: 'Connessione al database attualmente non disponibile.',
  },
  EXTERNAL_DEPENDENCY_ERROR: {
    status: 502,
    en: 'An external service returned an error.',
    it: 'Un servizio esterno ha restituito un errore.',
  },
  INTERNAL_ERROR: {
    status: 500,
    en: 'An unexpected internal error occurred.',
    it: 'Si e verificato un errore interno imprevisto.',
  },
};

export function resolveCatalogMessage(code: string, lang: 'en' | 'it', fallback?: string): string {
  const entry = ERROR_CATALOG[code as ErrorCode];
  if (entry) return entry[lang];
  return fallback ?? ERROR_CATALOG.INTERNAL_ERROR[lang];
}
