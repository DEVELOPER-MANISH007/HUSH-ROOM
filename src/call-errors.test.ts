import { describe, expect, it } from 'vitest';
import { callFailureMessage, CallSetupError, mediaInputError } from './call-errors';

describe('call error classification', () => {
  it('distinguishes denied camera and microphone permission', () => {
    expect(mediaInputError('camera', new DOMException('', 'NotAllowedError')).message).toContain('camera was denied');
    expect(mediaInputError('microphone', new DOMException('', 'NotAllowedError')).message).toContain('microphone was denied');
  });

  it('distinguishes missing and busy capture devices', () => {
    expect(mediaInputError('camera', new DOMException('', 'NotFoundError')).message).toContain('No camera was found');
    expect(mediaInputError('microphone', new DOMException('', 'NotReadableError')).message).toContain('microphone is unavailable');
  });

  it('preserves specific ICE, peer and signaling failures', () => {
    expect(callFailureMessage(new CallSetupError('ice', 'ICE configuration is unavailable.'))).toBe('ICE configuration is unavailable.');
    expect(callFailureMessage(new CallSetupError('peer', 'Peer negotiation failed.'))).toBe('Peer negotiation failed.');
    expect(callFailureMessage(new CallSetupError('signaling', 'Room signaling disconnected.'))).toBe('Room signaling disconnected.');
  });
});
