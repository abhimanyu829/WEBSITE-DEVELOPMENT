export class NotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;
  readonly status = 404;

  constructor() {
    super("Not found.");
    this.name = "NotFoundError";
  }
}
