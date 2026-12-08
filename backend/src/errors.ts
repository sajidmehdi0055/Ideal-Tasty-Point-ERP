export class AppError extends Error {
  /** `details` are extra top-level response fields (e.g. `locked_until`); never put secrets here. */
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
