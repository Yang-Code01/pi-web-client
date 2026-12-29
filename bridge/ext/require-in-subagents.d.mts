export interface SessionKeys {
  getSessionId(): string | undefined;
  getSessionFile(): string | undefined;
}
export function requireInSubagents(sessionManager: SessionKeys, id: string, extensionPath: string): Promise<() => void>;
