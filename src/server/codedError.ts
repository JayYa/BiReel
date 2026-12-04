import type { ApiErrorCode } from '../shared/apiErrors.js';

export type CodedApiErrorCode = Exclude<ApiErrorCode, 'YT_DLP_FAILURE'>;

export abstract class CodedError<C extends CodedApiErrorCode = CodedApiErrorCode> extends Error {
  readonly code: C;

  constructor(code: C, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export function isCodedError(err: unknown): err is CodedError {
  return err instanceof CodedError;
}
