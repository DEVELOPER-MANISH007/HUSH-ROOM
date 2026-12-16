import { expect, test } from '@playwright/test';

async function createRoom(page: import('@playwright/test').Page): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: /create a private room/i }).click();
  await page.getByLabel('Display name').fill('Room Owner');
  await page.getByRole('button', { name: 'Create room', exact: true }).click();
  await expect(page).toHaveURL(/\/room\/[a-f0-9]{64}$/);
  await expect(page.locator('.presence-pill')).toContainText('Connected');
  return page.url();
}

async function joinRoom(page: import('@playwright/test').Page, invite: string): Promise<void> {
  await page.goto(invite);
  await page.getByLabel('Display name').fill('Invitee');
  await page.getByRole('button', { name: /join private room/i }).click();
  await expect(page.locator('.presence-pill')).toContainText('Connected');
}

test('requires display names and assigns unique participant names and the owner badge', async ({ browser }) => {
  const ownerContext = await browser.newContext(); const guestContext = await browser.newContext();
  const owner = await ownerContext.newPage(); const guest = await guestContext.newPage();
  try {
    await owner.goto('/'); await owner.getByRole('button', { name: /create a private room/i }).click();
    await owner.getByLabel('Display name').fill('   '); await owner.getByRole('button', { name: 'Create room', exact: true }).click();
    await expect(owner.getByText('Enter a name with at least one visible character.')).toBeVisible();
    await owner.getByLabel('Display name').fill('  Mira <Owner>  '); await owner.getByRole('button', { name: 'Create room', exact: true }).click();
    await expect(owner.locator('.presence-pill')).toContainText('Connected');
    const invitation = owner.url(); await guest.goto(invitation);
    await expect(guest.getByLabel('Display name')).toBeVisible();
    await guest.getByLabel('Display name').fill('mira Owner'); await guest.getByRole('button', { name: /join private room/i }).click();
    await expect(guest.locator('.presence-pill')).toContainText('Connected');
    await expect(owner.locator('.people-card')).toContainText('Mira Owner');
    await expect(owner.locator('.people-card')).toContainText('You · here now');
    await expect(owner.locator('.people-card')).toContainText('mira Owner (2)');
    await expect(owner.locator('.people-card')).toContainText('Owner');
  } finally { await ownerContext.close(); await guestContext.close(); }
});

test('two contexts exchange messages, receipts, and message actions', async ({ browser }) => {
  const firstContext = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const secondContext = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const first = await firstContext.newPage(); const second = await secondContext.newPage();
  try {
    const invitation = await createRoom(first); await joinRoom(second, invitation);
    await expect(first.locator('.people-card')).toContainText('With you');
    const firstComposer = first.locator('textarea'); const secondComposer = second.locator('textarea');

    await secondComposer.fill('hello from browser two'); await secondComposer.press('Enter');
    const received = first.locator('.message-row:not(.mine)').filter({ hasText: 'hello from browser two' });
    await expect(received.locator('.message-text')).toHaveText('hello from browser two');
    const senderCopy = second.locator('.message-row.mine').filter({ hasText: 'hello from browser two' });
    await expect(senderCopy.locator('.read-state')).toContainText('Seen');
    await expect(senderCopy.locator('.read-state')).toHaveAttribute('title', /^seen · /i);
    await expect(senderCopy.locator('.message-time')).toHaveAttribute('title', /\d{4}/);

    await received.click({ button: 'right' }); await first.getByRole('button', { name: 'Reply', exact: true }).click();
    await firstComposer.fill('reply from browser one'); await firstComposer.press('Enter');
    const reply = second.locator('.message-row').filter({ hasText: 'reply from browser one' }); await expect(reply.locator('.reply-preview')).toContainText('hello from browser two');

    await senderCopy.click({ button: 'right' }); await second.getByRole('button', { name: 'Edit', exact: true }).click();
    await secondComposer.fill('edited from browser two'); await secondComposer.press('Enter');
    await expect(first.locator('.message-row:not(.mine)').filter({ hasText: 'edited from browser two' })).toContainText('Edited');

    const editedAtSecond = second.locator('.message-row.mine').filter({ hasText: 'edited from browser two' });
    await editedAtSecond.click({ button: 'right' }); await second.getByRole('button', { name: '✨', exact: true }).click();
    await expect(first.locator('.reaction-list')).toContainText('✨');

    await editedAtSecond.click({ button: 'right' }); await second.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(second.locator('.toast')).toContainText('Message copied');
    expect(await second.evaluate(() => navigator.clipboard.readText())).toBe('edited from browser two');

    await editedAtSecond.click({ button: 'right' }); await second.getByRole('button', { name: 'Forward', exact: true }).click();
    await expect(first.locator('.forwarded-label')).toBeVisible();

    const forwardedAtSecond = second.locator('.message-row').filter({ hasText: 'Forwarded' });
    await forwardedAtSecond.click({ button: 'right' }); await second.getByRole('button', { name: 'Delete for me', exact: true }).click();
    await expect(forwardedAtSecond).toHaveCount(0);
    await expect(first.locator('.forwarded-label')).toBeVisible();

    const replyAtSecond = second.locator('.message-row').filter({ hasText: 'reply from browser one' });
    await replyAtSecond.click({ button: 'right' }); await second.getByRole('button', { name: 'Delete for everyone', exact: true }).click();
    await expect(first.locator('.message-row').filter({ hasText: 'reply from browser one' })).toHaveCount(0);
    await expect(second.locator('.message-row').filter({ hasText: 'reply from browser one' })).toHaveCount(0);

    await secondComposer.fill('typing indicator probe'); await expect(first.locator('.typing-row')).toContainText('is typing');
    await secondComposer.fill(''); await expect(first.locator('.typing-row')).toHaveCount(0, { timeout: 4_000 });

    for (let index = 0; index < 5; index += 1) {
      await firstComposer.fill(`scroll message ${index}`); await firstComposer.press('Enter');
      await expect(second.locator('.message-row').filter({ hasText: `scroll message ${index}` })).toBeVisible();
    }
    await first.locator('.message-area').evaluate((element) => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
    await secondComposer.fill('unread counter probe'); await secondComposer.press('Enter');
    await expect(first.locator('.latest-button b')).toHaveText('1');
    await expect(first.locator('.unread-divider')).toContainText('new message');
    await first.locator('.latest-button').click(); await expect(first.locator('.latest-button')).toHaveCount(0);

    await first.getByRole('button', { name: 'Add emoji' }).click(); await first.getByRole('button', { name: '💛', exact: true }).click();
    await expect(firstComposer).toHaveValue('💛');
    await first.getByRole('button', { name: 'Invite' }).click();
    await expect(first.getByText(invitation)).toBeVisible();
    await first.getByRole('button', { name: 'Copy' }).click(); await expect(first.locator('.toast')).toContainText('Link copied');
    await first.locator('.modal-close').click();
    await first.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(first.locator('.app')).toHaveClass(/light/);
    await first.getByRole('button', { name: 'Toggle theme' }).click();

    await first.getByRole('button', { name: 'End room' }).click();
    await expect(first.getByRole('button', { name: 'Create a new room' })).toBeVisible();
    await expect(second.getByRole('button', { name: 'Create a new room' })).toBeVisible();
  } finally { await firstContext.close(); await secondContext.close(); }
});

test('image preview, inline files, large temporary uploads, downloads, and validation', async ({ browser }) => {
  const firstContext = await browser.newContext({ acceptDownloads: true }); const secondContext = await browser.newContext({ acceptDownloads: true });
  const first = await firstContext.newPage(); const second = await secondContext.newPage();
  try {
    const invitation = await createRoom(first); await joinRoom(second, invitation);
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
    const input = first.locator('input[type="file"]');
    await input.setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: image });
    await expect(first.locator('.file-draft img')).toBeVisible();
    await first.getByRole('button', { name: 'Send message' }).click();
    const receivedImage = second.locator('.image-attachment img[alt="pixel.png"]'); await expect(receivedImage).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect.poll(() => receivedImage.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);

    await input.setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('temporary file contents') });
    await expect(first.locator('.file-draft')).toContainText('note.txt'); await first.getByRole('button', { name: 'Send message' }).click();
    const fileLink = second.locator('.file-attachment'); await expect(fileLink).toHaveAttribute('href', /^data:text\/plain;base64,/); await expect(fileLink).toHaveAttribute('download', 'note.txt');
    const downloadWait = second.waitForEvent('download'); await fileLink.click(); expect((await downloadWait).suggestedFilename()).toBe('note.txt');

    await input.setInputFiles({ name: 'max-size-note.txt', mimeType: 'text/plain', buffer: Buffer.alloc(25 * 1024 * 1024, 97) });
    await expect(first.getByRole('progressbar', { name: /Uploading attachment|Attachment ready/ })).toBeVisible();
    await expect(first.locator('.file-draft')).toContainText('max-size-note.txt');
    await first.getByRole('button', { name: 'Send message' }).click();
    const maxSizeLink = second.locator('.file-attachment').filter({ hasText: 'max-size-note.txt' });
    await expect(maxSizeLink).toHaveAttribute('href', /\/api\/rooms\/[a-f0-9]{64}\/attachments\/[a-f0-9]{64}$/);
    const maxSizeDownload = second.waitForEvent('download'); await maxSizeLink.click();
    const maxSizeDownloaded = await maxSizeDownload; expect(maxSizeDownloaded.suggestedFilename()).toBe('max-size-note.txt');
    const maxSizePath = await maxSizeDownloaded.path(); expect(maxSizePath).toBeTruthy();
    const fs = await import('node:fs/promises'); expect((await fs.stat(maxSizePath!)).size).toBe(25 * 1024 * 1024);

    await input.setInputFiles({ name: 'large-note.txt', mimeType: 'text/plain', buffer: Buffer.alloc(1024 * 1024, 97) });
    await expect(first.getByRole('progressbar', { name: /Uploading attachment|Attachment ready/ })).toBeVisible();
    await expect(first.locator('.file-draft')).toContainText('large-note.txt');
    await expect(first.locator('.file-draft')).toContainText('1024 KB');
    await first.getByRole('button', { name: 'Send message' }).click();
    const largeLink = second.locator('.file-attachment').filter({ hasText: 'large-note.txt' });
    await expect(largeLink).toHaveAttribute('href', /\/api\/rooms\/[a-f0-9]{64}\/attachments\/[a-f0-9]{64}$/);
    const largeDownload = second.waitForEvent('download'); await largeLink.click();
    const downloaded = await largeDownload; expect(downloaded.suggestedFilename()).toBe('large-note.txt');
    const downloadedPath = await downloaded.path(); expect(downloadedPath).toBeTruthy();
    expect((await fs.stat(downloadedPath!)).size).toBe(1024 * 1024);

    await input.setInputFiles({ name: 'too-large.txt', mimeType: 'text/plain', buffer: Buffer.alloc(25 * 1024 * 1024 + 1) });
    await expect(first.locator('.toast')).toContainText('smaller than 25 MB');
    await input.setInputFiles({ name: 'bad.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
    await expect(first.locator('.toast')).toContainText('not supported');

    await first.getByRole('button', { name: 'End room' }).click();
    await expect(first.getByRole('button', { name: 'Create a new room' })).toBeVisible();
    await expect(second.getByRole('button', { name: 'Create a new room' })).toBeVisible();
  } finally { await firstContext.close(); await secondContext.close(); }
});

test('room capacity, mobile widths, and peer call controls', async ({ browser }) => {
  const contextA = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 }, isMobile: true, hasTouch: true });
  const contextB = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await contextB.addInitScript(() => {
    const devices = navigator.mediaDevices;
    const originalGetUserMedia = devices.getUserMedia.bind(devices);
    Object.defineProperty(devices, 'getUserMedia', { configurable: true, value: async (constraints?: MediaStreamConstraints) => { const stream = await originalGetUserMedia(constraints); (window as Window & { __testMediaTracks?: MediaStreamTrack[] }).__testMediaTracks = [...((window as Window & { __testMediaTracks?: MediaStreamTrack[] }).__testMediaTracks ?? []), ...stream.getTracks()]; return stream; } });
  });
  await contextA.addInitScript(() => {
    const devices = navigator.mediaDevices as MediaDevices & { getDisplayMedia: () => Promise<MediaStream> };
    const originalGetUserMedia = devices.getUserMedia.bind(devices);
    Object.defineProperty(devices, 'getUserMedia', { configurable: true, value: async (constraints?: MediaStreamConstraints) => { const stream = await originalGetUserMedia(constraints); (window as Window & { __testMediaTracks?: MediaStreamTrack[] }).__testMediaTracks = [...((window as Window & { __testMediaTracks?: MediaStreamTrack[] }).__testMediaTracks ?? []), ...stream.getTracks()]; return stream; } });
    Object.defineProperty(devices, 'getDisplayMedia', { configurable: true, value: async () => { const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16; const stream = canvas.captureStream(5); (window as Window & { __testScreenTrack?: MediaStreamTrack }).__testScreenTrack = stream.getVideoTracks()[0]; return stream; } });
  });
  const first = await contextA.newPage(); const second = await contextB.newPage();
  try {
    const invitation = await createRoom(first); await joinRoom(second, invitation);
    for (const width of [360, 390, 430, 768, 1280]) {
      await first.setViewportSize({ width, height: 900 });
      const dimensions = await first.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
      expect(dimensions.content, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(dimensions.viewport);
      await expect(first.locator('textarea')).toBeVisible();
      await expect(first.getByRole('button', { name: 'Attach a file' })).toBeVisible();
      await expect(first.getByRole('button', { name: 'Add emoji' })).toBeVisible();
      if (width === 360) { await first.getByRole('button', { name: 'Add emoji' }).click(); await expect(first.getByRole('button', { name: '💛', exact: true })).toBeVisible(); await first.getByRole('button', { name: '💛', exact: true }).click(); }
    }

    await second.getByRole('button', { name: 'Start a video call' }).click();
    await expect(first.locator('.call-label')).toHaveText('Connected', { timeout: 20_000 });
    await expect(second.locator('.call-label')).toHaveText('Connected', { timeout: 20_000 });
    await expect.poll(() => Promise.all([first, second].map((page) => page.evaluate(() => (window as Window & { __testMediaTracks?: MediaStreamTrack[] }).__testMediaTracks?.length ?? 0))).then((counts) => counts.reduce((sum, count) => sum + count, 0))).toBeGreaterThan(0);
    await first.getByRole('button', { name: 'Toggle microphone' }).click();
    await expect(first.getByRole('button', { name: 'Toggle microphone' })).toHaveAttribute('aria-pressed', 'true');
    await first.getByRole('button', { name: 'Toggle microphone' }).click();
    await first.getByRole('button', { name: 'Toggle camera' }).click();
    await expect(first.getByRole('button', { name: 'Toggle camera' })).toHaveAttribute('aria-pressed', 'true');
    await first.getByRole('button', { name: 'Toggle camera' }).click();
    await first.getByRole('button', { name: 'Share screen' }).click(); await expect(first.getByRole('button', { name: 'Share screen' })).toHaveAttribute('aria-pressed', 'true');
    expect(await first.evaluate(() => (window as Window & { __testScreenTrack?: MediaStreamTrack }).__testScreenTrack?.readyState)).toBe('live');
    await first.getByRole('button', { name: 'Share screen' }).click(); await expect(first.getByRole('button', { name: 'Share screen' })).toHaveAttribute('aria-pressed', 'false');
    expect(await first.evaluate(() => (window as Window & { __testScreenTrack?: MediaStreamTrack }).__testScreenTrack?.readyState)).toBe('ended');
    await first.getByRole('button', { name: 'End call' }).click();
    await expect.poll(() => Promise.all([first, second].map((page) => page.evaluate(() => (window as Window & { __testMediaTracks?: MediaStreamTrack[] }).__testMediaTracks?.every((track) => track.readyState === 'ended') ?? true))).then((ended) => ended.every(Boolean))).toBe(true);

    const thirdContext = await browser.newContext(); const third = await thirdContext.newPage();
    try { await third.goto(invitation); await expect(third.getByRole('heading')).toContainText('isn’t available', { timeout: 20_000 }); }
    finally { await thirdContext.close(); }
    await first.getByRole('button', { name: 'End room' }).click();
    await expect(second.getByRole('button', { name: 'Create a new room' })).toBeVisible();
  } finally { await contextA.close(); await contextB.close(); }
});

test('camera permission denial is presented to the caller', async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async (constraints?: MediaStreamConstraints) => { if (constraints?.audio) throw new DOMException('Permission denied', 'NotAllowedError'); return original(constraints); } });
  });
  const page = await context.newPage();
  try {
    await createRoom(page); await page.getByRole('button', { name: 'Start a video call' }).click();
    await expect(page.locator('.toast')).toContainText('microphone was denied');
  } finally { await context.close(); }
});

test('camera denial is reported separately and partial microphone tracks are stopped', async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async (constraints?: MediaStreamConstraints) => {
      if (constraints?.video) throw new DOMException('Permission denied', 'NotAllowedError');
      const stream = await original(constraints);
      (window as Window & { __permissionTracks?: MediaStreamTrack[] }).__permissionTracks = stream.getTracks();
      return stream;
    } });
  });
  const page = await context.newPage();
  try {
    await createRoom(page); await page.getByRole('button', { name: 'Start a video call' }).click();
    await expect(page.locator('.toast')).toContainText('camera was denied');
    expect(await page.evaluate(() => (window as Window & { __permissionTracks?: MediaStreamTrack[] }).__permissionTracks?.every((track) => track.readyState === 'ended'))).toBe(true);
  } finally { await context.close(); }
});

test('ICE configuration failure reports a call setup error and stops acquired media', async ({ browser }) => {
  const firstContext = await browser.newContext({ permissions: ['camera', 'microphone'] }); const secondContext = await browser.newContext({ permissions: ['camera', 'microphone'] });
  await firstContext.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async (constraints?: MediaStreamConstraints) => {
      const stream = await original(constraints);
      (window as Window & { __iceTestTracks?: MediaStreamTrack[] }).__iceTestTracks = [...((window as Window & { __iceTestTracks?: MediaStreamTrack[] }).__iceTestTracks ?? []), ...stream.getTracks()];
      return stream;
    } });
  });
  const first = await firstContext.newPage(); const second = await secondContext.newPage();
  try {
    const invitation = await createRoom(first); await joinRoom(second, invitation);
    await first.route('**/api/rooms/*/ice', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }));
    await first.getByRole('button', { name: 'Start a video call' }).click();
    await expect(first.locator('.toast')).toContainText('could not provide STUN/TURN connection settings');
    expect(await first.evaluate(() => (window as Window & { __iceTestTracks?: MediaStreamTrack[] }).__iceTestTracks?.length)).toBeGreaterThan(0);
    expect(await first.evaluate(() => (window as Window & { __iceTestTracks?: MediaStreamTrack[] }).__iceTestTracks?.every((track) => track.readyState === 'ended'))).toBe(true);
  } finally { await firstContext.close(); await secondContext.close(); }
});

