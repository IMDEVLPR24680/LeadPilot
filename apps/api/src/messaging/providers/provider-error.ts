/** A provider call failed. `retryable` decides between a queue retry and a final failure. */
export class ProviderError extends Error {
  readonly retryable: boolean;
  readonly code?: string;
  constructor(message: string, opts: { retryable: boolean; code?: string }) {
    super(message);
    this.name = 'ProviderError';
    this.retryable = opts.retryable;
    this.code = opts.code;
  }
}
