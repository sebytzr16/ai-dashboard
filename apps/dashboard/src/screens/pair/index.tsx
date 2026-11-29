import { KeyRound, Link2, ShieldCheck, Tablet } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { EmptyState, Panel, Skeleton } from '../../components/ui';
import { ApiRequestError } from '../../net/api';
import {
  PAIR_FRESH_QR_MESSAGE, PAIR_RESTART_MESSAGE, isInvitationRejection, isPairingRestartError,
  submitPairing, validatePairingForm, watchPairingLinks,
} from './logic';
import './pair.css';

type Phase = 'loading' | 'missing' | 'form' | 'paired' | 'restart';
const COOLDOWN_MS = 60_000;

interface PairFormProps {
  /** Fragment secret kept in memory for the current invitation. */
  secret: string;
  signal?: AbortSignal;
  /** True while another invitation's request is already in flight. */
  blocked?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onPaired: () => void;
  /** Called when the invitation is spent or the token cannot be stored, so retry is pointless. */
  onRestartRequired?: (message: string) => void;
}

/** Presentational pairing form; exported so tests can render it without browser effects. */
export function PairForm({ secret, signal, blocked = false, onBusyChange, onPaired, onRestartRequired }: PairFormProps) {
  const [deviceName, setDeviceName] = useState('Tablet');
  const [confirmationCode, setConfirmationCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invitationRejections, setInvitationRejections] = useState(0);
  const [coolingDown, setCoolingDown] = useState(false);
  /** Set just before the network request leaves; unmount may only cancel before this. */
  const sent = useRef(false);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (sent.current) return;
      // Deferred so StrictMode's immediate re-mount can keep this invitation alive;
      // aborting a request that already left would orphan a redeemed device.
      queueMicrotask(() => {
        if (!active.current) signal?.abort();
      });
    };
  }, [signal]);

  useEffect(() => {
    if (!coolingDown) return;
    const timeout = window.setTimeout(() => {
      setCoolingDown(false);
      setError(null);
    }, COOLDOWN_MS);
    return () => window.clearTimeout(timeout);
  }, [coolingDown]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || blocked || coolingDown || signal?.aborted) return;
    const invalid = validatePairingForm({ deviceName, confirmationCode });
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await submitPairing(
        { secret, confirmationCode, deviceName },
        invitationRejections,
        signal,
        () => { sent.current = true; },
      );
      if (!signal?.aborted) onPaired();
    } catch (submissionError) {
      if (signal?.aborted) return;
      if (isPairingRestartError(submissionError) && onRestartRequired) {
        onRestartRequired(submissionError.message);
        return;
      }
      if (isInvitationRejection(submissionError)) setInvitationRejections((count) => count + 1);
      if (submissionError instanceof ApiRequestError && submissionError.status === 429) setCoolingDown(true);
      setError(submissionError instanceof Error ? submissionError.message : 'Pairing failed; try again');
    } finally {
      if (!signal?.aborted) setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <Panel title="Pair this tablet with AI Dashboard" subtitle="Scan the QR code on the host PC to get here.">
      <form className="pair-form" onSubmit={(event) => void handleSubmit(event)}>
        <div className="pair-field">
          <label className="pair-label" htmlFor="pair-device-name">Device name</label>
          <input
            id="pair-device-name"
            className="pair-input"
            type="text"
            value={deviceName}
            maxLength={64}
            autoComplete="off"
            aria-describedby="pair-device-help"
            onChange={(event) => setDeviceName(event.target.value)}
          />
          <span className="pair-hint" id="pair-device-help">Shown in Settings on the host, 1-64 characters.</span>
        </div>

        <div className="pair-field">
          <label className="pair-label" htmlFor="pair-confirmation-code">Confirmation code</label>
          <span className="pair-hint" id="pair-code-help">Enter the 6-digit code shown on the host PC</span>
          <input
            id="pair-confirmation-code"
            className="pair-input pair-code"
            type="text"
            inputMode="numeric"
            pattern="\d{6}"
            autoComplete="one-time-code"
            maxLength={6}
            value={confirmationCode}
            aria-describedby="pair-code-help"
            onChange={(event) => setConfirmationCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
          />
        </div>

        {error ? <p className="pair-error" role="alert">{error}</p> : null}
        {invitationRejections > 0 ? <p className="pair-hint">{PAIR_FRESH_QR_MESSAGE}</p> : null}

        <div className="pair-actions">
          <button className="btn btn-primary" type="submit" disabled={busy || blocked || coolingDown}>
            <Link2 size={16} aria-hidden="true" />
            {busy ? 'Pairing…' : 'Pair'}
          </button>
        </div>
      </form>
    </Panel>
  );
}

export function Pair() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [invitation, setInvitation] = useState<{ secret: string; version: number; signal: AbortSignal } | null>(null);
  const [pairingInFlight, setPairingInFlight] = useState(false);
  const invitationVersion = useRef(0);
  const [restartMessage, setRestartMessage] = useState<string>(PAIR_RESTART_MESSAGE);

  useLayoutEffect(() => {
    const stop = watchPairingLinks(window, (secret) => {
      // A request that already left is never cancelled: the host redeemed the
      // invitation and the form unmounts only its own pre-send signal.
      const controller = new AbortController();
      setInvitation({ secret, version: ++invitationVersion.current, signal: controller.signal });
      setPhase('form');
    });
    setPhase((current) => (current === 'loading' ? 'missing' : current));
    return stop;
  }, []);

  function handlePaired(): void {
    setInvitation(null);
    setPhase('paired');
  }

  function handleRestartRequired(message: string): void {
    setInvitation(null);
    setRestartMessage(message);
    setPhase('restart');
  }

  return (
    <main className="pair-screen">
      <div className="pair-card">
        {phase === 'loading' ? (
          <Panel title="Pair this tablet with AI Dashboard">
            <Skeleton height="6rem" label="Checking the pairing link" />
          </Panel>
        ) : null}

        {phase === 'missing' ? (
          <EmptyState
            icon={<KeyRound size={24} aria-hidden="true" />}
            title="Open this page by scanning the QR code in Settings on the host PC"
            description="The pairing link carries a one-time secret. Scan the QR code on the host to start pairing."
          />
        ) : null}

        {phase === 'form' && invitation ? (
          <PairForm
            key={invitation.version}
            secret={invitation.secret}
            signal={invitation.signal}
            blocked={pairingInFlight}
            onBusyChange={setPairingInFlight}
            onPaired={handlePaired}
            onRestartRequired={handleRestartRequired}
          />
        ) : null}

        {phase === 'restart' ? (
          <EmptyState
            icon={<KeyRound size={24} aria-hidden="true" />}
            title={restartMessage}
            description={PAIR_FRESH_QR_MESSAGE}
          />
        ) : null}

        {phase === 'paired' ? (
          <Panel title="Pair this tablet with AI Dashboard">
            <div className="pair-success" role="status">
              <ShieldCheck size={40} aria-hidden="true" />
              <p className="pair-success-title">Paired</p>
              <p className="pair-hint">
                <Tablet size={14} aria-hidden="true" />
                This tablet can now show live dashboard data.
              </p>
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => window.location.assign('/overview')}
              >
                Open dashboard
              </button>
            </div>
          </Panel>
        ) : null}
      </div>
    </main>
  );
}
