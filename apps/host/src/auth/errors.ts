/** Authentication and pairing failures translated to HTTP status codes by routes. */
export class AuthError extends Error {
  constructor(readonly code: string, readonly statusCode: number, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}
