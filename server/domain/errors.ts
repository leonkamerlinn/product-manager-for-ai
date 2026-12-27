export type ErrorCode = 'not_found' | 'invalid_state' | 'invalid_input' | 'conflict';

export class DomainError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'DomainError';
  }
}
