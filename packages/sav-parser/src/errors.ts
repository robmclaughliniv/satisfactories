import type { SaveReadErrorCode } from './types';

/**
 * The one error this package throws. Callers in other packages test `code`, not `instanceof`
 * (model's `SaveReadErrorLike`).
 */
export class SaveReadError extends Error {
  readonly code: SaveReadErrorCode;

  constructor(code: SaveReadErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SaveReadError';
    this.code = code;
  }
}

const CODES: readonly SaveReadErrorCode[] = ['not_a_save', 'unsupported_version', 'truncated', 'parse_failed'];

export function isSaveReadError(error: unknown): error is SaveReadError {
  if (!(error instanceof Error)) return false;
  const code = (error as unknown as { code?: unknown }).code;
  return typeof code === 'string' && (CODES as readonly string[]).includes(code);
}
