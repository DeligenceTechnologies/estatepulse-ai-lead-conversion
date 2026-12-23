import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SESSION = { accessToken: 't', apiKey: 'k', appId: '42', mimeType: 'application/vnd.google-apps.form' };

/** Google's script and picker, as much of them as RealtyVA uses. */
function fakeGoogle() {
  const calls: Record<string, unknown> = {};
  const instance = { setVisible: vi.fn(), dispose: vi.fn() };
  let callback: (r: unknown) => void = () => {};
  const chain = (name: string, target: object) => (value: unknown) => {
    calls[name] = value;
    return target;
  };
  class DocsView {
    setMimeTypes = chain('mimeType', this);
    setMode = chain('mode', this);
    setIncludeFolders = chain('folders', this);
    setEnableDrives = chain('drives', this);
  }
  class PickerBuilder {
    setOAuthToken = chain('token', this);
    setDeveloperKey = chain('key', this);
    setAppId = chain('appId', this);
    setOrigin = chain('origin', this);
    setTitle = chain('title', this);
    setLocale = chain('locale', this);
    enableFeature = chain('feature', this);
    addView = chain('view', this);
    setCallback = (cb: typeof callback) => {
      callback = cb;
      return this;
    };
    build = () => instance;
  }
  const picker = { DocsView, PickerBuilder, DocsViewMode: { LIST: 'list' }, Feature: { SUPPORT_DRIVES: 'sd' }, Action: { PICKED: 'picked', CANCEL: 'cancel' } };
  return { calls, instance, picker, answer: (r: unknown) => callback(r) };
}

describe('pickGoogleFile', () => {
  let google: ReturnType<typeof fakeGoogle>;
  let win: Record<string, unknown>;
  let scripts: { onload?: () => void; onerror?: () => void; remove: () => void }[];
  let mod: typeof import('./googlePicker');

  const scriptLoads = () => {
    win.gapi = { load: (_: string, o: { callback: () => void }) => { win.google = { picker: google.picker }; o.callback(); } };
    scripts[scripts.length - 1].onload!();
  };

  beforeEach(async () => {
    google = fakeGoogle();
    scripts = [];
    win = { setTimeout: () => 1, clearTimeout: () => {}, location: { origin: 'https://realtyva.ai' } };
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', { createElement: () => ({ remove: vi.fn() }), head: { appendChild: (s: never) => scripts.push(s) } });
    vi.resetModules();
    mod = await import('./googlePicker');
  });
  afterEach(() => vi.unstubAllGlobals());

  const open = async (signal?: AbortSignal) => {
    const result = mod.pickGoogleFile(SESSION, 'Choose', signal);
    scriptLoads();
    await vi.waitFor(() => expect(google.instance.setVisible).toHaveBeenCalledWith(true));
    return result.then((value) => ({ value }), (error: Error) => ({ error }));
  };

  it('returns the chosen file and closes; the project number is set, or the file would not be shared', async () => {
    const result = open();
    await vi.waitFor(() => expect(google.instance.setVisible).toHaveBeenCalled());
    google.answer({ action: 'loaded' });
    google.answer({ action: 'picked', docs: [{ id: 'f1', name: 'Leads' }] });
    expect(await result).toEqual({ value: { id: 'f1', name: 'Leads' } });
    expect(google.calls).toMatchObject({ token: 't', key: 'k', appId: '42', mimeType: SESSION.mimeType, origin: 'https://realtyva.ai' });
    expect(google.instance.dispose).toHaveBeenCalledOnce();
  });

  it('is null when closed, or when the screen behind it goes away', async () => {
    const cancelled = open();
    await vi.waitFor(() => expect(google.instance.setVisible).toHaveBeenCalled());
    google.answer({ action: 'cancel' });
    expect(await cancelled).toEqual({ value: null });

    google.instance.setVisible.mockClear();
    const leaving = new AbortController();
    const left = mod.pickGoogleFile(SESSION, 'Choose', leaving.signal);
    await vi.waitFor(() => expect(google.instance.setVisible).toHaveBeenCalledWith(true));
    leaving.abort();
    expect(await left).toBeNull();
    expect(scripts).toHaveLength(1);
  });

  it('explains a blocked script, and the next click tries again', async () => {
    const first = mod.pickGoogleFile(SESSION, 'Choose');
    scripts[0].onerror!();
    await expect(first).rejects.toThrow('could not be loaded');
    const second = open();
    await vi.waitFor(() => expect(google.instance.setVisible).toHaveBeenCalled());
    google.answer({ action: 'picked', docs: [{ id: 'f2', name: 'B' }] });
    expect(await second).toEqual({ value: { id: 'f2', name: 'B' } });
    expect(scripts).toHaveLength(2);
  });
});
