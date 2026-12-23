/**
 * Google's file picker (https://developers.google.com/workspace/drive/picker). RealtyVA asks only for the
 * drive.file permission, so the file a person picks here is the only kind it can open: picking IS the grant.
 *
 * Google's script is loaded the first time someone chooses a file, never with the page. The access token comes
 * from the server for this one opening, is limited to drive.file, and is kept nowhere.
 */

/** POST /integrations/connections/:id/google-picker */
export interface GooglePickerSession {
  accessToken: string;
  apiKey: string;
  appId: string;
  mimeType: string;
}

export interface PickedFile {
  id: string;
  name: string;
}

interface PickerResponse {
  action: string;
  docs?: { id?: string; name?: string }[];
}

interface DocsView {
  setMimeTypes(types: string): DocsView;
  setMode(mode: unknown): DocsView;
  setIncludeFolders(on: boolean): DocsView;
  setEnableDrives(on: boolean): DocsView;
}

interface PickerInstance {
  setVisible(on: boolean): void;
  dispose(): void;
}

interface PickerBuilder {
  setOAuthToken(token: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setOrigin(origin: string): PickerBuilder;
  setTitle(title: string): PickerBuilder;
  setLocale(locale: string): PickerBuilder;
  enableFeature(feature: unknown): PickerBuilder;
  addView(view: DocsView): PickerBuilder;
  setCallback(cb: (response: PickerResponse) => void): PickerBuilder;
  build(): PickerInstance;
}

interface PickerApi {
  PickerBuilder: new () => PickerBuilder;
  DocsView: new () => DocsView;
  DocsViewMode: { LIST: unknown };
  Feature: { SUPPORT_DRIVES: unknown };
  Action: { PICKED: string; CANCEL: string };
}

interface GoogleWindow {
  gapi?: { load(name: string, options: { callback: () => void; onerror: () => void; timeout: number; ontimeout: () => void }): void };
  google?: { picker?: PickerApi };
}

const SCRIPT_URL = 'https://apis.google.com/js/api.js';
const LOAD_TIMEOUT_MS = 15_000;

/** Google's picker could not be loaded or shown. The message is for the person. */
export class GooglePickerError extends Error {}

const blocked = () =>
  new GooglePickerError('Google’s file picker could not be loaded. Check your connection, turn off any ad or script blocker for this page, then try again.');

const googleWindow = () => window as unknown as GoogleWindow;

let loading: Promise<PickerApi> | null = null;

function loadScript(): Promise<void> {
  if (googleWindow().gapi) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      window.clearTimeout(timer);
      script.remove();
      reject(blocked());
    };
    const timer = window.setTimeout(fail, LOAD_TIMEOUT_MS);
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      window.clearTimeout(timer);
      resolve();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
}

/** Loads the picker once. A failed load is forgotten, so the next click tries again. */
export function loadGooglePicker(): Promise<PickerApi> {
  loading ??= loadScript()
    .then(
      () =>
        new Promise<PickerApi>((resolve, reject) => {
          const { gapi } = googleWindow();
          if (!gapi) return reject(blocked());
          gapi.load('picker', {
            callback: () => {
              const picker = googleWindow().google?.picker;
              if (picker) resolve(picker);
              else reject(blocked());
            },
            onerror: () => reject(blocked()),
            timeout: LOAD_TIMEOUT_MS,
            ontimeout: () => reject(blocked()),
          });
        }),
    )
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

/** Shows the picker. Resolves with the chosen file, or null when it was closed without one (or `signal` aborted). */
export async function pickGoogleFile(session: GooglePickerSession, title: string, signal?: AbortSignal): Promise<PickedFile | null> {
  const api = await loadGooglePicker();
  if (signal?.aborted) return null;
  return new Promise((resolve, reject) => {
    let picker: PickerInstance | null = null;
    const finish = (settle: () => void) => {
      signal?.removeEventListener('abort', onAbort);
      picker?.setVisible(false);
      picker?.dispose();
      picker = null;
      settle();
    };
    const onAbort = () => finish(() => resolve(null));

    // Everything the account can open, newest first; then the shared drives, which Google lists separately.
    const files = new api.DocsView().setMimeTypes(session.mimeType).setMode(api.DocsViewMode.LIST);
    const drives = new api.DocsView().setMimeTypes(session.mimeType).setMode(api.DocsViewMode.LIST).setIncludeFolders(true).setEnableDrives(true);

    picker = new api.PickerBuilder()
      .setOAuthToken(session.accessToken)
      .setDeveloperKey(session.apiKey)
      // Without the project number the picked file is not shared with RealtyVA.
      .setAppId(session.appId)
      .setOrigin(window.location.origin)
      .setTitle(title)
      .setLocale('en')
      .enableFeature(api.Feature.SUPPORT_DRIVES)
      .addView(files)
      .addView(drives)
      .setCallback((response) => {
        if (response.action === api.Action.PICKED) {
          const doc = response.docs?.[0];
          finish(() => (doc?.id ? resolve({ id: doc.id, name: doc.name ?? '' }) : reject(new GooglePickerError('Google did not say which file was chosen. Try again.'))));
        } else if (response.action === api.Action.CANCEL) {
          finish(() => resolve(null));
        } else if (response.action === 'error') {
          finish(() => reject(new GooglePickerError('Google’s file picker ran into a problem. Try again.')));
        }
      })
      .build();
    signal?.addEventListener('abort', onAbort);
    picker.setVisible(true);
  });
}
