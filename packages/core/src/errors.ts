import type { WaitKitValidationIssue } from './types';

export class WaitKitTimeoutError extends Error {
  override readonly name = 'WaitKitTimeoutError';
  readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number) {
    super(message);
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Simulated network failure. It is a `TypeError` named `TypeError` with the message
 * `Failed to fetch`, like the error a browser's `fetch` rejects with, so code that detects
 * network errors by type, name, or message treats it the same. Use `instanceof
 * WaitKitNetworkError` to tell a simulated failure from a real one.
 */
export class WaitKitNetworkError extends TypeError {
  constructor() {
    super('Failed to fetch');
    this.name = 'TypeError';
  }
}

export class WaitKitConfigError extends Error {
  override readonly name = 'WaitKitConfigError';
  readonly issues: readonly WaitKitValidationIssue[];

  constructor(issues: readonly WaitKitValidationIssue[]) {
    super(
      [
        `Invalid Waitkit config (${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}):`,
        ...issues.map((issue) => `  - ${issue.path}: ${issue.message}`),
      ].join('\n'),
    );
    this.issues = issues;
  }
}
