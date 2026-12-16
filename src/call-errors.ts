export type MediaInput = 'camera' | 'microphone';

export class CallSetupError extends Error {
  constructor(readonly kind: 'microphone' | 'camera' | 'ice' | 'peer' | 'signaling' | 'cancelled', message: string) {
    super(message);
    this.name = 'CallSetupError';
  }
}

export function mediaInputError(device: MediaInput, error: unknown): CallSetupError {
  const input = device === 'camera' ? 'camera' : 'microphone';
  const name = error instanceof DOMException ? error.name : (error as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new CallSetupError(device, `Access to your ${input} was denied. Allow ${input} access in your browser’s site settings and try again.`);
  }
  if (name === 'NotFoundError') return new CallSetupError(device, `No ${input} was found. Connect a ${input} and try again.`);
  if (name === 'NotReadableError') return new CallSetupError(device, `Your ${input} is unavailable or already in use by another app.`);
  if (name === 'OverconstrainedError') return new CallSetupError(device, `Your ${input} does not support the requested settings.`);
  return new CallSetupError(device, `Could not start your ${input}. Check its connection and browser permissions.`);
}

export function callFailureMessage(error: unknown): string {
  if (error instanceof CallSetupError) return error.message;
  return 'The video call could not be started. Check your connection and try again.';
}
