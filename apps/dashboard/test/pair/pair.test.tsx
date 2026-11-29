import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PairForm } from '../../src/screens/pair';
import {
  CONFIRMATION_CODE_MESSAGE,
  DEVICE_NAME_MESSAGE,
  PAIR_EXPIRED_MESSAGE,
  PAIR_GENERIC_MESSAGE,
  PAIR_INVALID_MESSAGE,
  PAIR_NETWORK_MESSAGE,
  PAIR_RATE_LIMITED_MESSAGE,
  PAIR_USED_MESSAGE,
  submitPairing,
  takePairingSecret,
  validatePairingForm,
} from '../../src/screens/pair/logic';
import { isPairingPath, shouldStartStream } from '../../src/app/router';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => { data.clear(); },
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

function stubBrowser(): Storage {
  const storage = memoryStorage();
  vi.stubGlobal('window', { localStorage: storage });
  return storage;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const noop = (): void => undefined;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('pairing fragment secret', () => {
  it('reads the secret from the hash and immediately clears it from the address bar', () => {
    const replaceState = vi.fn();
    const secret = takePairingSecret('#s3cr3t-from-qr', { replaceState });
    expect(secret).toBe('s3cr3t-from-qr');
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/pair');
  });

  it('returns null without touching history when the page has no fragment', () => {
    const replaceState = vi.fn();
    expect(takePairingSecret('', { replaceState })).toBeNull();
    expect(takePairingSecret('#', { replaceState })).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('pairing form validation', () => {
  it('accepts a 1-64 character name and exactly six digits', () => {
    expect(validatePairingForm({ deviceName: 'Tablet', confirmationCode: '123456' })).toBeNull();
    expect(validatePairingForm({ deviceName: 'x'.repeat(64), confirmationCode: '000000' })).toBeNull();
  });

  it('rejects an empty or overlong device name', () => {
    expect(validatePairingForm({ deviceName: '   ', confirmationCode: '123456' })).toBe(DEVICE_NAME_MESSAGE);
    expect(validatePairingForm({ deviceName: 'x'.repeat(65), confirmationCode: '123456' })).toBe(DEVICE_NAME_MESSAGE);
  });

  it('rejects anything that is not six digits', () => {
    expect(validatePairingForm({ deviceName: 'Tablet', confirmationCode: '12345' })).toBe(CONFIRMATION_CODE_MESSAGE);
    expect(validatePairingForm({ deviceName: 'Tablet', confirmationCode: '12345a' })).toBe(CONFIRMATION_CODE_MESSAGE);
  });
});

describe('pairing submission', () => {
  it('sends the fragment secret as code and the six digits as confirmationCode', async () => {
    stubBrowser();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(
      { deviceId: 'dev-1', deviceToken: 'token-value' },
      200,
    ));
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitPairing({ secret: 'fragment-secret', confirmationCode: '654321', deviceName: ' Kitchen tablet ' });

    expect(result.deviceToken).toBe('token-value');
    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe('/api/v1/pair/complete');
    expect(call?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      code: 'fragment-secret',
      confirmationCode: '654321',
      deviceName: 'Kitchen tablet',
    });
    expect(String(call?.[0])).not.toContain('fragment-secret');
  });

  it('stores the device token only under aidash.token', async () => {
    const storage = stubBrowser();
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(
      { deviceId: 'dev-1', deviceToken: 'token-value' },
      200,
    )));

    await submitPairing({ secret: 'fragment-secret', confirmationCode: '654321', deviceName: 'Tablet' });

    expect(storage.length).toBe(1);
    expect(storage.getItem('aidash.token')).toBe('token-value');
    expect(storage.key(0)).toBe('aidash.token');
  });
});

describe('pairing error messages', () => {
  async function submitAndExpect(status: number, code: string, message: string): Promise<void> {
    stubBrowser();
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ code, message: 'host detail' }, status)));
    await expect(submitPairing({ secret: 'fragment-secret', confirmationCode: '654321', deviceName: 'Tablet' }))
      .rejects.toThrow(message);
  }

  it('maps 400 to an invalid code or link', async () => {
    await submitAndExpect(400, 'invalid_invitation', PAIR_INVALID_MESSAGE);
  });

  it('maps 409 invitation_used to an already used link', async () => {
    await submitAndExpect(409, 'invitation_used', PAIR_USED_MESSAGE);
  });

  it('maps 410 to an expired link', async () => {
    await submitAndExpect(410, 'invitation_expired', PAIR_EXPIRED_MESSAGE);
  });

  it('maps 429 to rate limiting', async () => {
    await submitAndExpect(429, 'rate_limited', PAIR_RATE_LIMITED_MESSAGE);
  });

  it('maps other host failures to a generic retry message', async () => {
    await submitAndExpect(409, 'device_limit', PAIR_GENERIC_MESSAGE);
    await submitAndExpect(500, 'pairing_failed', PAIR_GENERIC_MESSAGE);
  });

  it('maps network failures to the same-Wi-Fi message', async () => {
    stubBrowser();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(submitPairing({ secret: 'fragment-secret', confirmationCode: '654321', deviceName: 'Tablet' }))
      .rejects.toThrow(PAIR_NETWORK_MESSAGE);
  });
});

describe('pairing route', () => {
  it('renders outside the shell and never opens the stream', () => {
    expect(isPairingPath('/pair')).toBe(true);
    expect(isPairingPath('/overview')).toBe(false);
    expect(shouldStartStream('/pair')).toBe(false);
    expect(shouldStartStream('/overview')).toBe(true);
  });

  it('renders the code fields and the host instruction', () => {
    const html = renderToStaticMarkup(<PairForm secret="fragment-secret" onPaired={noop} />);
    expect(html).toContain('Pair this tablet with AI Dashboard');
    expect(html).toContain('Enter the 6-digit code shown on the host PC');
    expect(html).toContain('value="Tablet"');
    expect(html).toContain('inputmode="numeric"');
    expect(html).toContain('autocomplete="one-time-code"');
    expect(html).toContain('pattern="\\d{6}"');
    expect(html).toContain('Pair');
    expect(html).not.toContain('fragment-secret');
  });
});
