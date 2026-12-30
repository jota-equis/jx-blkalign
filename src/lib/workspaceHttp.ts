import { clearCachedWorkspaceToken, WorkspaceAuthExpiredError } from './googleDriveAuth';

/**
 * Shared Google Workspace API error normalizer (DRY across Drive, Sheets, and Tasks).
 * Clears in-memory OAuth token on HTTP 401 or scope-insufficiency HTTP 403.
 */
export async function throwGoogleWorkspaceApiError(
  res: Response,
  serviceName: string,
  context: string
): Promise<never> {
  let detail = '';
  try {
    const json = await res.json();
    detail = json?.error?.message || JSON.stringify(json);
  } catch {
    detail = await res.text().catch(() => '');
  }

  if (res.status === 401) {
    clearCachedWorkspaceToken();
    throw new WorkspaceAuthExpiredError(
      `La sesión de ${serviceName} ha expirado. Vuelve a iniciar sesión con Google.`
    );
  }

  if (res.status === 403) {
    const lower = detail.toLowerCase();
    if (
      lower.includes('insufficient') ||
      lower.includes('scope') ||
      lower.includes('permission') ||
      lower.includes('forbidden')
    ) {
      clearCachedWorkspaceToken();
      throw new WorkspaceAuthExpiredError(
        `Tu sesión actual no tiene permisos suficientes para ${serviceName}. Vuelve a conectar con Google para autorizarlos.`
      );
    }
  }

  throw new Error(`${context} (${res.status}): ${detail || res.statusText}`);
}
