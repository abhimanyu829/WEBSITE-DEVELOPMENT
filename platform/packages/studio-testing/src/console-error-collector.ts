export interface ConsoleErrorSummary {
  errors: string[];
  count: number;
  hasErrors: boolean;
}

export function collectConsoleErrors(input: { providedErrors?: string[]; html?: string } = {}): ConsoleErrorSummary {
  const errors = Array.isArray(input.providedErrors) ? input.providedErrors.map(String).filter(Boolean) : [];
  const html = input.html ?? "";
  // Flag obvious uncaught top-level throws inside inline scripts.
  for (const script of html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = script[1] ?? "";
    if (/\bthrow\s+new\s+Error\s*\(/.test(body) && !/function\s|=>\s*\{|addEventListener/.test(body)) {
      errors.push("Inline script contains an uncaught top-level throw statement.");
    }
  }
  return { errors, count: errors.length, hasErrors: errors.length > 0 };
}

export function createConsoleErrorCollector(): { push(error: string): void; list(): string[]; count(): number } {
  const errors: string[] = [];
  return {
    push(error: string) {
      errors.push(String(error));
    },
    list() {
      return [...errors];
    },
    count() {
      return errors.length;
    },
  };
}
