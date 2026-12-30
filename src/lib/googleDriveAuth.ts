import {
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import { auth, clearUserProfileSyncCache, ensureUserProfile } from './firebaseClient';
import { sanitizeHttpUrl } from './sanitize';

// Least-privilege OAuth scopes:
// - drive.file: ONLY files created or explicitly opened by this app (PDF, Docs, Sheets).
// - tasks: minimum scope offered by Google Tasks API to create/manage deployment checklists.
export const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/tasks',
];

function buildGoogleProvider(forceConsent = false): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  if (forceConsent) {
    provider.setCustomParameters({ prompt: 'consent' });
  }
  return provider;
}

const defaultProvider = buildGoogleProvider(false);

export class WorkspaceAuthExpiredError extends Error {
  constructor(
    message = 'La sesión de Google Workspace ha expirado o requiere nuevos permisos. Vuelve a iniciar sesión con Google.'
  ) {
    super(message);
    this.name = 'WorkspaceAuthExpiredError';
  }
}

let isSigningIn = false;
// Strictly in-memory OAuth access token cache (never persisted to localStorage/sessionStorage)
let cachedAccessToken: string | null = null;

export function clearCachedWorkspaceToken(): void {
  cachedAccessToken = null;
}

export function initGoogleDriveAuth(
  onAuthChange: (user: User | null, hasDriveToken: boolean) => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      void ensureUserProfile(user).catch((err) => {
        console.error('Error sincronizando perfil de usuario:', err);
      });
      if (cachedAccessToken) {
        onAuthChange(user, true);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthChange(user, false);
      }
    } else {
      cachedAccessToken = null;
      onAuthChange(null, false);
    }
  });
}

export async function signInWithGoogleDrive(forceConsent = false): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningIn = true;
    const providerToUse = forceConsent ? buildGoogleProvider(true) : defaultProvider;
    const result = await signInWithPopup(auth, providerToUse);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('No se pudo obtener el token de acceso para Google Workspace.');
    }
    cachedAccessToken = credential.accessToken;
    await ensureUserProfile(result.user);
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getCachedDriveToken(): string | null {
  return cachedAccessToken;
}

export function getCachedWorkspaceToken(): string | null {
  return cachedAccessToken;
}

export async function signOutGoogleDrive(): Promise<void> {
  const uid = auth.currentUser?.uid;
  await auth.signOut();
  clearUserProfileSyncCache(uid);
  cachedAccessToken = null;
}

export interface DriveUploadResult {
  id: string;
  name: string;
  mimeType: string;
  webViewLink: string;
}

export async function uploadPdfToGoogleDrive(
  accessToken: string,
  fileName: string,
  pdfBlob: Blob
): Promise<DriveUploadResult> {
  const safeName = fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  const metadata = {
    name: safeName,
    mimeType: 'application/pdf',
    description: 'NVMe Alignment & Geometry Optimizer — Ficha técnica y cheat sheet Linux',
    appProperties: {
      createdByApp: 'nvme-optimizer',
    },
  };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json; charset=UTF-8' })
  );
  form.append('file', pdfBlob, safeName);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      body: form,
    }
  );

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    if (res.status === 401) {
      cachedAccessToken = null;
      throw new Error('La sesión de Google Drive ha expirado. Vuelve a iniciar sesión con Google.');
    }
    throw new Error(`Error al subir el PDF a Google Drive (${res.status}): ${errBody || res.statusText}`);
  }

  const data = await res.json();
  const safeId = encodeURIComponent(String(data.id ?? ''));
  const fallbackUrl = `https://drive.google.com/file/d/${safeId}/view`;
  return {
    id: String(data.id ?? ''),
    name: String(data.name ?? safeName),
    mimeType: String(data.mimeType ?? 'application/pdf'),
    webViewLink: sanitizeHttpUrl(data.webViewLink) ?? fallbackUrl,
  };
}

export async function createGoogleDocCheatSheet(
  accessToken: string,
  docTitle: string,
  htmlContent: string
): Promise<DriveUploadResult> {
  const cleanTitle = docTitle.replace(/\.pdf$/i, '').trim() || 'NVMe Alignment Cheat Sheet';
  const metadata = {
    name: cleanTitle,
    mimeType: 'application/vnd.google-apps.document',
    description: 'NVMe Alignment & Geometry Optimizer — Cheat Sheet técnico Linux',
    appProperties: {
      createdByApp: 'nvme-optimizer',
    },
  };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json; charset=UTF-8' })
  );
  form.append('file', new Blob([htmlContent], { type: 'text/html; charset=UTF-8' }));

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      body: form,
    }
  );

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    if (res.status === 401) {
      cachedAccessToken = null;
      throw new Error('La sesión de Google Drive ha expirado. Vuelve a iniciar sesión con Google.');
    }
    throw new Error(`Error al crear el Google Doc (${res.status}): ${errBody || res.statusText}`);
  }

  const data = await res.json();
  const safeId = encodeURIComponent(String(data.id ?? ''));
  const fallbackUrl = `https://docs.google.com/document/d/${safeId}/edit`;
  return {
    id: String(data.id ?? ''),
    name: String(data.name ?? cleanTitle),
    mimeType: String(data.mimeType ?? 'application/vnd.google-apps.document'),
    webViewLink: sanitizeHttpUrl(data.webViewLink) ?? fallbackUrl,
  };
}
