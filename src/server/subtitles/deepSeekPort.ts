export interface DeepSeekMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface DeepSeekCompleteOptions {
  timeoutMs: number;
  signal: AbortSignal;
}

export interface DeepSeekPort {
  complete(messages: readonly DeepSeekMessage[], options: DeepSeekCompleteOptions): Promise<string>;
}

export class DeepSeekPortFailure extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'DeepSeekPortFailure';
    this.retryable = retryable;
  }
}
