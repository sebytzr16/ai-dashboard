import type { ConversationMessage, ConversationPage } from '@aidash/contracts';

/** Session-scoped RAM only. Check active session, consent, and transport on both writes and reads. */
export class ContentStore {
  constructor(readonly maxBytes = 1_048_576, readonly maxMessages = 256, readonly maxMessageBytes = 16_384) {}

  append(_workSessionId: string, _runtimeSessionId: string, _message: ConversationMessage): boolean {
    throw new Error('not implemented');
  }

  page(_workSessionId: string, _runtimeSessionId: string, _cursor: string | null, _limit: number): ConversationPage {
    throw new Error('not implemented');
  }

  /** Invalidates content and any cursor issued for this WorkSession. */
  purge(_workSessionId: string): void {
    // Capture is disabled in the foundation.
  }
}
