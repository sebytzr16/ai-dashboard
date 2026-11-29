import type { PairCompleteRequest, PairCompleteResponse } from '@aidash/contracts';
import { ApiRequestError, TOKEN_STORAGE_KEY, completePairing } from '../../net/api';

export const PAIR_INVALID_MESSAGE = 'Code or link is not valid';
export const PAIR_USED_MESSAGE = 'This pairing link was already used. Start pairing again on the host PC';
export const PAIR_EXPIRED_MESSAGE = 'This pairing link expired. Start pairing again on the host PC';
export const PAIR_RATE_LIMITED_MESSAGE = 'Too many attempts, wait a minute';
export const PAIR_NETWORK_MESSAGE = 'Cannot reach the host; check you are on the same Wi-Fi';
export const PAIR_GENERIC_MESSAGE = 'Pairing could not be completed; try again';
export const DEVICE_NAME_MESSAGE = 'Device name must be 1-64 characters';
export const CONFIRMATION_CODE_MESSAGE = 'Enter the 6-digit code shown on the host PC';
export const TOKEN_STORAGE_FAILED_MESSAGE = 'Paired, but this browser could not save the device token. Allow site storage and pair again.';
export const TOKEN_STORAGE_FAILED_AFTER_REDEEM_MESSAGE =
  'Paired, but this browser could not save the device token. Start pairing again on the host PC; ' +
  'you can revoke the unused device entry in Settings on the host.';
export const PAIR_RESTART_MESSAGE = 'Start pairing again on the host PC';

/** A failure after which the one-time invitation cannot be retried in this tab. */
export class PairingRestartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairingRestartError';
  }
}

export function isPairingRestartError(error: unknown): error is PairingRestartError {
  return error instanceof PairingRestartError;
}

interface HistoryLike {
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

/**
 * Reads the one-time secret from the URL fragment and immediately replaces the
 * history entry so the credential is never kept in the address bar or history.
 */
export function takePairingSecret(hash: string, history: HistoryLike, replacePath = '/pair'): string | null {
  const secret = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!secret) return null;
  history.replaceState(null, '', replacePath);
  return secret;
}

/** Maps host pairing failures to the short, non-technical tablet copy. */
export function pairErrorMessage(error: unknown): string {
  if (!(error instanceof ApiRequestError)) return PAIR_NETWORK_MESSAGE;
  if (error.status === 400) return PAIR_INVALID_MESSAGE;
  if (error.status === 409) {
    return error.code === 'invitation_used' ? PAIR_USED_MESSAGE : PAIR_GENERIC_MESSAGE;
  }
  if (error.status === 410) return PAIR_EXPIRED_MESSAGE;
  if (error.status === 429) return PAIR_RATE_LIMITED_MESSAGE;
  return PAIR_GENERIC_MESSAGE;
}

export interface PairingFormValues {
  deviceName: string;
  confirmationCode: string;
}

/** Returns the first validation message, or null when the form may be submitted. */
export function validatePairingForm({ deviceName, confirmationCode }: PairingFormValues): string | null {
  const name = deviceName.trim();
  if (name.length < 1 || name.length > 64) return DEVICE_NAME_MESSAGE;
  if (!/^\d{6}$/.test(confirmationCode.trim())) return CONFIRMATION_CODE_MESSAGE;
  return null;
}

function saveDeviceToken(token: string): void {
  window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
}

const STORAGE_PROBE_KEY = `${TOKEN_STORAGE_KEY}.probe`;

/**
 * Proves the browser storage layer accepts writes before the one-time invitation
 * is redeemed, so a storage failure cannot consume the invitation mid-flow.
 */
export function canWriteDeviceTokenStorage(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(STORAGE_PROBE_KEY, '1');
    window.localStorage.removeItem(STORAGE_PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** 409 invitation_used and 410 leave the invitation unusable, so retrying is pointless. */
function requiresFreshInvitation(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  return error.status === 410 || (error.status === 409 && error.code === 'invitation_used');
}

export interface PairingSubmission {
  /** Fragment credential; the contract calls this field `code`. */
  secret: string;
  confirmationCode: string;
  deviceName: string;
}

/**
 * Exchanges the fragment secret plus the on-screen confirmation code for a device
 * token. The token is written only to TOKEN_STORAGE_KEY and never logged. Storage
 * is probed first so an unwritable browser never redeems the invitation.
 */
export async function submitPairing(input: PairingSubmission): Promise<PairCompleteResponse> {
  if (!canWriteDeviceTokenStorage()) throw new Error(TOKEN_STORAGE_FAILED_MESSAGE);
  const request: PairCompleteRequest = {
    code: input.secret,
    confirmationCode: input.confirmationCode.trim(),
    deviceName: input.deviceName.trim(),
  };
  const result = await completePairing(request).catch((error: unknown) => {
    const message = pairErrorMessage(error);
    if (requiresFreshInvitation(error)) throw new PairingRestartError(message);
    throw new Error(message);
  });
  try {
    saveDeviceToken(result.deviceToken);
  } catch {
    throw new PairingRestartError(TOKEN_STORAGE_FAILED_AFTER_REDEEM_MESSAGE);
  }
  return result;
}
