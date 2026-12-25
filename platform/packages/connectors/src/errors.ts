import { AppError } from "@getlayers/shared";

export class ConnectorError extends AppError {
  constructor(
    code: "CONNECTOR_NOT_CONFIGURED" | "CONNECTOR_AUTH_REQUIRED" | "PROVIDER_ERROR" | "VALIDATION_ERROR" | "RATE_LIMITED",
    message: string,
    status = 502,
    details?: unknown,
  ) {
    super(code, message, status, details);
    this.name = "ConnectorError";
  }
}
