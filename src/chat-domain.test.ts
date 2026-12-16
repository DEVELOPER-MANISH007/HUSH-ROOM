import { describe, expect, it } from 'vitest';
import { cleanDisplayName, cleanMessageText, isSafeAttachment, isSafeFileBytes, maxAttachmentBytes, safeAttachmentName, trimRoomHistory, uniqueDisplayName, type ChatMessage } from '../worker/chat-domain';

const sender = { id: 'participant-one', name: 'Blue Finch 32', avatar: '#c4f06a' };
const message = (id: string, text: string, data = ''): ChatMessage => ({ type: 'chat', id, text, at: Date.now(), from: sender, ...(data ? { attachment: { name: 'photo.png', type: 'image/png', size: 1, data } } : {}) });

describe('temporary chat data validation', () => {
  it('normalizes Unicode and strips control characters without HTML interpretation', () => {
    expect(cleanMessageText('  <script>\u0000hello</script>  ')).toBe('<script>hello</script>');
  });
  it('allows only bounded inline temporary files of safe MIME types', () => {
    expect(isSafeAttachment({ name: 'a.png', type: 'image/png', size: 8, data: 'data:image/png;base64,iVBORw0KGgo=' })).toBe(true);
    expect(isSafeAttachment({ name: 'a.png', type: 'image/png', size: 2, data: 'data:image/png;base64,YWJj' })).toBe(false);
    expect(isSafeAttachment({ name: 'a.png', type: 'image/png', size: 3.5, data: 'data:image/png;base64,YWJj' })).toBe(false);
    expect(isSafeAttachment({ name: 'oversize.png', type: 'image/png', size: 301_000, data: `data:image/png;base64,${'A'.repeat(401_336)}` }, 300_000)).toBe(false);
    expect(isSafeAttachment({ name: 'bad.svg', type: 'image/svg+xml', size: 3, data: 'data:image/svg+xml;base64,YWJj' })).toBe(false);
    expect(isSafeAttachment({ name: 'large.png', type: 'image/png', size: 26 * 1024 * 1024, data: 'data:image/png;base64,YWJj' })).toBe(false);
    expect(isSafeAttachment({ name: 'bad.png', type: 'image/png', size: 3, data: 'data:image/png;base64,<script>' })).toBe(false);
  });
  it('sanitizes required display names and assigns a unique duplicate suffix', () => {
    expect(cleanDisplayName('  <Mira>\n Lane  ')).toBe('Mira Lane');
    expect(cleanDisplayName('    ')).toBe('');
    expect(cleanDisplayName('x'.repeat(30))).toHaveLength(24);
    expect(uniqueDisplayName('Mira', ['mira'])).toBe('Mira (2)');
  });
  it('uses the configurable 25 MB default and checks real file bytes and extension', () => {
    expect(maxAttachmentBytes()).toBe(25 * 1024 * 1024);
    expect(maxAttachmentBytes('2')).toBe(2 * 1024 * 1024);
    expect(maxAttachmentBytes('100')).toBe(25 * 1024 * 1024);
    const bytes = new TextEncoder().encode('temporary file');
    expect(isSafeFileBytes('report.txt', 'text/plain', bytes, maxAttachmentBytes())).toBe(true);
    expect(isSafeFileBytes('report.pdf', 'text/plain', bytes, maxAttachmentBytes())).toBe(false);
    expect(isSafeFileBytes('report.txt', 'text/plain', new Uint8Array(25 * 1024 * 1024 + 1), maxAttachmentBytes())).toBe(false);
  });
  it('removes path and control characters from downloaded names', () => {
    expect(safeAttachmentName('../a:b\n.png')).toBe('.._a_b.png');
  });
  it('bounds message count while leaving external attachment payloads out of message records', () => {
    const many = Array.from({ length: 101 }, (_, index) => message(String(index), `message ${index}`));
    expect(trimRoomHistory(many)).toHaveLength(100);
    expect(trimRoomHistory(many)[0].id).toBe('1');
    expect(trimRoomHistory([message('a', 'old', 'x'.repeat(5_000_001)), message('b', 'new')]).map((item) => item.id)).toEqual(['a', 'b']);
  });
});
