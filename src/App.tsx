import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, Check, CheckCheck, Copy, DoorOpen, Download, File, Forward, Headphones, Link2, LoaderCircle, LockKeyhole, Mic, MicOff, MonitorUp, Moon, MoreHorizontal, Paperclip, Pencil, PhoneOff, Plus, Reply, Send, ShieldCheck, Smile, Sun, Trash2, Video, VideoOff, Wifi, X } from 'lucide-react';
import { callFailureMessage, CallSetupError, mediaInputError } from './call-errors';
import { reconnectDelayMs, reconnectWindowExpired, RECONNECT_WINDOW_MS } from './reconnect';

type Person = { id: string; name: string; avatar: string; initials?: string; owner?: boolean; chatMuted?: boolean; microphoneMuted?: boolean; online?: boolean };
type Attachment = { name: string; type: string; size: number; data?: string; id?: string };
type Reaction = { emoji: string; by: string[] };
type Message = { type: 'chat'; id: string; text: string; at: number; from: Person; attachment?: Attachment; replyTo?: string; forwarded?: boolean; editedAt?: number; reactions?: Reaction[]; deletedFor?: string[]; deliveredAt?: number; readAt?: number; status?: 'sending' | 'sent' | 'delivered' | 'seen'; statusAt?: number };
type RoomEvent = { type: string; [key: string]: unknown };
const urlToken = () => location.pathname.match(/^\/room\/([A-Za-z0-9_-]+)$/)?.[1];
const formatClock = (at: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(at);

export default function App() {
  const token = urlToken();
  const [route, setRoute] = useState(token ? 'loading' : location.pathname === '/' ? 'home' : 'notfound');
  const [identityReady, setIdentityReady] = useState(!token);
  const [nameDialog, setNameDialog] = useState<'create' | 'join' | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [identityError, setIdentityError] = useState('');
  const [maxAttachmentBytes, setMaxAttachmentBytes] = useState(25 * 1024 * 1024);
  const [dark, setDark] = useState(true);
  const [share, setShare] = useState(false);
  const [toast, setToast] = useState('');
  const [roomUrl, setRoomUrl] = useState('');
  const [me, setMe] = useState<Person | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [expiresAt, setExpiresAt] = useState(0);
  const [remaining, setRemaining] = useState('');
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [callState, setCallState] = useState<'idle'|'calling'|'connected'>('idle');
  const [muted, setMuted] = useState(false);
  const [camera, setCamera] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [notice, setNotice] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [lightbox, setLightbox] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [readReceipts, setReadReceipts] = useState(true);
  const [roomMenu, setRoomMenu] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [firstUnread, setFirstUnread] = useState<string | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const [pendingFile, setPendingFile] = useState<Attachment | null>(null);
  const [pendingPreview, setPendingPreview] = useState('');
  const [fileProgress, setFileProgress] = useState(0);
  const [draggingFile, setDraggingFile] = useState(false);
  const [messageDetails, setMessageDetails] = useState<Message | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const audioSenderRef = useRef<RTCRtpSender | null>(null);
  const peerPromiseRef = useRef<Promise<RTCPeerConnection> | null>(null);
  const pendingCandidates = useRef<RTCIceCandidateInit[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const mediaPromiseRef = useRef<Promise<MediaStream> | null>(null);
  const screenRef = useRef<MediaStream | null>(null);
  const callGenerationRef = useRef(0);
  const callStartingRef = useRef(false);
  const chatEnd = useRef<HTMLDivElement>(null);
  const messageArea = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<Message[]>([]);
  const readReceiptsRef = useRef(true);
  const mutedRef = useRef(false);
  const unreadRef = useRef(0);
  const selfRef = useRef<Person | null>(null);
  const atLatestRef = useRef(true);
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const typingTimeout = useRef<number | undefined>(undefined);
  const callRetryTimer = useRef<number | undefined>(undefined);
  const endedRef = useRef(false);

  const notify = useCallback((s: string) => { setToast(s); window.setTimeout(() => setToast(''), 2600); }, []);
  const send = useCallback((data: unknown) => { if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(data)); }, []);
  const copy = async (value: string, label = 'Link copied') => { try { await navigator.clipboard.writeText(value); notify(label); } catch { notify('Copy failed — select the text to copy it'); } };
  const markRead = useCallback((ids?: string[]) => {
    const unread = ids ?? messagesRef.current.filter((message) => message.from.id !== me?.id && !message.readAt).map((message) => message.id);
    if (readReceiptsRef.current && unread.length) send({ type: 'read', ids: unread });
    unreadRef.current = 0; setUnreadCount(0); setFirstUnread(null);
  }, [me?.id, send]);

  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { mutedRef.current = muted; }, [muted]);
  useEffect(() => {
    readReceiptsRef.current = readReceipts;
    send({ type: 'read-receipts', enabled: readReceipts });
  }, [readReceipts, send]);
  useEffect(() => {
    if (!atLatest || document.visibilityState !== 'visible') return;
    chatEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [atLatest, messages]);
  useEffect(() => {
    const visibility = () => { if (document.visibilityState === 'visible') markRead(); };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [markRead]);

  const createRoom = () => { setNameDraft(''); setIdentityError(''); setNameDialog('create'); };

  const submitIdentity = async (event: React.FormEvent) => {
    event.preventDefault();
    // eslint-disable-next-line no-control-regex
    const name = nameDraft.normalize('NFKC').replace(/[<>\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
    if (!name) { setIdentityError('Enter a name with at least one visible character.'); return; }
    setConnecting(true); setIdentityError('');
    try {
      if (nameDialog === 'create') {
        const response = await fetch('/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
        const body = await response.json() as { token?: string; error?: string };
        if (!response.ok || !body.token) throw new Error(body.error ?? 'Could not create your room.');
        setIdentityReady(true); history.pushState(null, '', `/room/${body.token}`); setRoomUrl(`${location.origin}/room/${body.token}`); setRoute('loading'); setNameDialog(null); window.dispatchEvent(new PopStateEvent('popstate'));
      } else if (token) {
        const response = await fetch(`/api/rooms/${token}/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
        const body = await response.json() as { error?: string };
        if (!response.ok) throw new Error(body.error ?? 'This invitation cannot be joined.');
        setIdentityReady(true); setNameDialog(null); setRoute('loading');
      }
    } catch (error) { setIdentityError(error instanceof Error ? error.message : 'Could not join the room.'); }
    finally { setConnecting(false); }
  };

  const endRoom = async () => { if (!token) return; const response = await fetch(`/api/rooms/${token}`, { method: 'DELETE' }); if (!response.ok) { notify('Only the room owner can end this room.'); return; } endedRef.current = true; setRoute('ended'); wsRef.current?.close(); cleanupCall(); };

  // Keep a stable callback because it is a dependency of the WebSocket lifecycle effect.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const cleanupCall = useCallback((signal = false) => { callGenerationRef.current += 1; callStartingRef.current = false; if (callRetryTimer.current) clearTimeout(callRetryTimer.current); callRetryTimer.current = undefined; mediaPromiseRef.current = null; peerPromiseRef.current = null; if (signal) send({ type: 'hangup' }); peerRef.current?.close(); peerRef.current = null; audioSenderRef.current = null; pendingCandidates.current = []; streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null; screenRef.current?.getTracks().forEach((t) => t.stop()); screenRef.current = null; if (localVideo.current) localVideo.current.srcObject = null; if (remoteVideo.current) remoteVideo.current.srcObject = null; setCallState('idle'); setCamera(false); setMuted(false); setSharing(false); }, [send]);
  const acquireCallMedia = useCallback((): Promise<MediaStream> => {
    if (streamRef.current) return Promise.resolve(streamRef.current);
    if (mediaPromiseRef.current) return mediaPromiseRef.current;
    const generation = callGenerationRef.current;
    const pending = (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new CallSetupError('camera', 'Camera and microphone calls require HTTPS (localhost is supported for development).');
      let audio: MediaStream;
      try { audio = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch (error) { throw mediaInputError('microphone', error); }
      if (generation !== callGenerationRef.current) { audio.getTracks().forEach((track) => track.stop()); throw new CallSetupError('cancelled', 'Call setup was cancelled.'); }
      let video: MediaStream;
      try { video = await navigator.mediaDevices.getUserMedia({ video: true }); }
      catch (error) { audio.getTracks().forEach((track) => track.stop()); throw mediaInputError('camera', error); }
      if (generation !== callGenerationRef.current) { [...audio.getTracks(), ...video.getTracks()].forEach((track) => track.stop()); throw new CallSetupError('cancelled', 'Call setup was cancelled.'); }
      const stream = new MediaStream([...audio.getTracks(), ...video.getTracks()]);
      if (selfRef.current?.microphoneMuted) audio.getAudioTracks().forEach((track) => { track.enabled = false; });
      streamRef.current = stream; setCamera(true); if (localVideo.current) localVideo.current.srcObject = stream;
      return stream;
    })();
    mediaPromiseRef.current = pending;
    void pending.finally(() => { if (mediaPromiseRef.current === pending) mediaPromiseRef.current = null; }).catch(() => undefined);
    return pending;
  }, []);

  const createPeer = useCallback(async (): Promise<RTCPeerConnection> => {
    if (peerRef.current) return peerRef.current;
    if (peerPromiseRef.current) return peerPromiseRef.current;
    const generation = callGenerationRef.current;
    const pending = (async () => {
      let response: Response;
      try { response = await fetch(`/api/rooms/${token}/ice`); }
      catch { throw new CallSetupError('ice', 'Could not reach the ICE configuration service. Check your internet connection.'); }
      if (!response.ok) throw new CallSetupError('ice', 'The room could not provide STUN/TURN connection settings.');
      let config: { iceServers?: RTCIceServer[] };
      try { config = await response.json() as { iceServers?: RTCIceServer[] }; }
      catch { throw new CallSetupError('ice', 'The room returned invalid STUN/TURN connection settings.'); }
      if (!Array.isArray(config.iceServers) || !config.iceServers.length) throw new CallSetupError('ice', 'No STUN/TURN connection servers are configured.');
      if (generation !== callGenerationRef.current) throw new CallSetupError('cancelled', 'Call setup was cancelled.');
      let pc: RTCPeerConnection;
      try { pc = new RTCPeerConnection({ iceServers: config.iceServers }); }
      catch { throw new CallSetupError('peer', 'Your browser could not create a WebRTC peer connection.'); }
      peerRef.current = pc;
      for (const track of streamRef.current?.getTracks() ?? []) { const sender = pc.addTrack(track, streamRef.current!); if (track.kind === 'audio') { audioSenderRef.current = sender; if (selfRef.current?.microphoneMuted) void sender.replaceTrack(null); } }
      pc.onicecandidate = (event) => { if (event.candidate) send({ type: 'candidate', data: event.candidate }); };
      pc.ontrack = (event) => { if (remoteVideo.current) remoteVideo.current.srcObject = event.streams[0]; setCallState('connected'); };
      const connectionFailed = () => {
        if (peerRef.current !== pc) return;
        cleanupCall(true);
        notify('The peer-to-peer connection failed. Check your network or configure a working TURN relay, then start a new call.');
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') { if (callRetryTimer.current) clearTimeout(callRetryTimer.current); callRetryTimer.current = undefined; setCallState('connected'); }
        else if (pc.connectionState === 'disconnected') {
          setCallState('calling');
          if (callRetryTimer.current) clearTimeout(callRetryTimer.current);
          callRetryTimer.current = window.setTimeout(() => { callRetryTimer.current = undefined; if (peerRef.current === pc && pc.connectionState !== 'connected') { cleanupCall(true); notify('The peer-to-peer connection was lost. Start a new call to reconnect.'); } }, 10_000);
        } else if (pc.connectionState === 'failed') connectionFailed();
      };
      pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === 'failed') connectionFailed(); };
      return pc;
    })();
    peerPromiseRef.current = pending;
    try { return await pending; }
    finally { if (peerPromiseRef.current === pending) peerPromiseRef.current = null; }
  }, [cleanupCall, notify, send, token]);

  const startCall = async () => {
    if (callStartingRef.current || streamRef.current || mediaPromiseRef.current) return;
    callStartingRef.current = true;
    const generation = callGenerationRef.current;
    try {
      if (wsRef.current?.readyState !== WebSocket.OPEN) throw new CallSetupError('signaling', 'Room signaling is disconnected. Reconnect to the room before starting a call.');
      await acquireCallMedia();
      if (generation !== callGenerationRef.current) return;
      setCallState('calling');
      if (people.filter((person) => person.online !== false).length > 1) {
        const pc = await createPeer();
        if (generation !== callGenerationRef.current) return;
        if (wsRef.current?.readyState !== WebSocket.OPEN) throw new CallSetupError('signaling', 'Room signaling disconnected before the call offer could be sent.');
          try { const offer = await pc.createOffer(); await pc.setLocalDescription(offer); }
          catch { throw new CallSetupError('peer', 'Your browser could not prepare the video call. Close other calls and try again.'); }
          if (generation !== callGenerationRef.current) return;
          const offer = pc.localDescription;
          if (!offer) throw new CallSetupError('peer', 'Your browser could not prepare the video call. Try restarting the call.');
          send({ type: 'offer', data: offer });
      }
    } catch (error) {
      if (generation === callGenerationRef.current && !(error instanceof CallSetupError && error.kind === 'cancelled')) { cleanupCall(); notify(callFailureMessage(error)); }
    } finally { callStartingRef.current = false; }
  };
  const toggleCamera = async () => {
    if (!streamRef.current) { await startCall(); return; }
    const track = streamRef.current.getVideoTracks()[0]; if (track) { track.enabled = !track.enabled; setCamera(track.enabled); }
  };
  const toggleMic = async () => {
    if (me?.microphoneMuted) { notify('The room owner has temporarily muted your call microphone.'); return; }
    if (!streamRef.current) { await startCall(); return; }
    const track = streamRef.current.getAudioTracks()[0]; if (track) { track.enabled = !track.enabled; setMuted(!track.enabled); }
  };
  const restoreCameraTrack = async () => {
    const cameraTrack = streamRef.current?.getVideoTracks()[0] ?? null;
    const sender = peerRef.current?.getSenders().find((item) => item.track?.kind === 'video');
    if (sender) await sender.replaceTrack(cameraTrack).catch(() => undefined);
    if (localVideo.current) localVideo.current.srcObject = streamRef.current;
  };
  const toggleScreen = async () => {
    if (sharing) { const screen = screenRef.current; screenRef.current = null; screen?.getTracks().forEach((t) => t.stop()); setSharing(false); await restoreCameraTrack(); return; }
    if (!peerRef.current || !streamRef.current) { notify('Start a connected video call before sharing your screen.'); return; }
    if (!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia) { notify('Screen sharing requires HTTPS and a browser that supports display capture.'); return; }
    try { const screen = await navigator.mediaDevices.getDisplayMedia({ video: true }); screenRef.current = screen; setSharing(true); const track = screen.getVideoTracks()[0]; if (localVideo.current) localVideo.current.srcObject = screen; const sender = peerRef.current.getSenders().find((s) => s.track?.kind === 'video'); if (sender) await sender.replaceTrack(track); track.onended = () => { if (screenRef.current === screen) screenRef.current = null; setSharing(false); void restoreCameraTrack(); }; }
    catch (error) { const name = (error as { name?: string } | null)?.name; notify(name === 'AbortError' ? 'You cancelled screen sharing.' : name === 'NotAllowedError' ? 'The browser denied screen sharing. Allow display capture and try again.' : 'Screen sharing failed. Check your browser and operating-system permissions.'); }
  };

  useEffect(() => { const pop = () => { const t = urlToken(); if (t) setIdentityReady(false); setRoute(t ? 'loading' : location.pathname === '/' ? 'home' : 'notfound'); }; addEventListener('popstate', pop); return () => removeEventListener('popstate', pop); }, []);

  useEffect(() => { void fetch('/api/config').then((response) => response.ok ? response.json() as Promise<{ maxAttachmentBytes?: number }> : null).then((config) => { if (config?.maxAttachmentBytes) setMaxAttachmentBytes(config.maxAttachmentBytes); }).catch(() => undefined); }, []);
  useEffect(() => {
    if (!token) return;
    let active = true;
    void fetch(`/api/rooms/${token}/claim`).then(async (response) => {
      if (!active) return;
      if (response.ok) { setIdentityReady(true); setRoute('loading'); }
      else if (response.status === 401) { setRoute('join'); }
      else { const error = await response.json().catch(() => ({})) as { error?: string }; setRoute(response.status === 410 ? 'expired' : 'unavailable'); if (error.error) setIdentityError(error.error); }
    }).catch(() => { if (active) setRoute('unavailable'); });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    if (!token || !identityReady || endedRef.current) return;
    let active = true;
    let retryTimer: number | undefined;
    let reconnectStartedAt: number | undefined;
    let retryAttempt = 0;
    let statusCheckInFlight = false;
    const handleCallFailure = (error: unknown) => {
      if (error instanceof CallSetupError && error.kind === 'cancelled') return;
      cleanupCall(true);
      notify(callFailureMessage(error));
    };
    const roomIsTerminal = async (): Promise<boolean> => {
      try {
        const response = await fetch(`/api/rooms/${token}`);
        const body = await response.json().catch(() => ({})) as { error?: string };
        if (body.error === 'ended') { endedRef.current = true; setRoute('ended'); cleanupCall(); return true; }
        if (body.error === 'expired' || response.status === 404 || response.status === 410) { endedRef.current = true; setRoute('expired'); cleanupCall(); return true; }
      } catch { /* temporary offline state; retry window remains bounded */ }
      return false;
    };
    const stopAfterRetryWindow = async () => {
      if (statusCheckInFlight || !active || endedRef.current) return;
      statusCheckInFlight = true;
      const terminal = await roomIsTerminal();
      statusCheckInFlight = false;
      if (active && !terminal) { setConnected(false); setRoute('unavailable'); }
    };
    const scheduleReconnect = () => {
      if (!active || endedRef.current) return;
      reconnectStartedAt ??= Date.now();
      const elapsed = Date.now() - reconnectStartedAt;
      if (reconnectWindowExpired(reconnectStartedAt, Date.now())) { void stopAfterRetryWindow(); return; }
      const delay = Math.min(reconnectDelayMs(retryAttempt++), Math.max(0, RECONNECT_WINDOW_MS - elapsed));
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        if (!active || endedRef.current) return;
        if (reconnectStartedAt !== undefined && reconnectWindowExpired(reconnectStartedAt, Date.now())) void stopAfterRetryWindow();
        else void connect();
      }, delay);
    };
    const connect = () => {
      if (!active || endedRef.current) return;
      const current = wsRef.current;
      if (current && (current.readyState === WebSocket.CONNECTING || current.readyState === WebSocket.OPEN)) return;
      try {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${location.host}/api/rooms/${token}/join`); wsRef.current = ws;
        let opened = false;
        ws.onopen = () => {
          if (!active || wsRef.current !== ws) { ws.close(); return; }
          opened = true; reconnectStartedAt = undefined; retryAttempt = 0;
          setConnected(true); setRoute('room'); setConnecting(false);
        };
        ws.onclose = async () => {
          if (wsRef.current !== ws) return;
          wsRef.current = null; setConnected(false);
          if (!active || endedRef.current) return;
          if (peerRef.current || streamRef.current || screenRef.current) { cleanupCall(); notify('Room signaling disconnected, so the video call ended. Reconnect to the room before starting another call.'); }
          if (!opened && await roomIsTerminal()) return;
          scheduleReconnect();
        };
        ws.onerror = () => { if (active && wsRef.current === ws) setConnected(false); };
        ws.onmessage = async (ev) => {
          let data: RoomEvent; try { data = JSON.parse(ev.data as string) as RoomEvent; } catch { return; }
          if (data.type === 'welcome') {
            const self = data.self as Person; selfRef.current = self; setMe(self); setPeople(data.participants as Person[]);
            const storedMessages = data.messages as Message[]; const storedIds = new Set(storedMessages.map((message) => message.id));
            setMessages((current) => mergeMessages(current, storedMessages, self.id, data.deletedIds as string[] ?? []));
            if (readReceiptsRef.current && document.visibilityState === 'visible') {
              const unreadIds = storedMessages.filter((message) => message.from.id !== self.id && !message.readAt).map((message) => message.id).slice(0, 200);
              if (unreadIds.length) send({ type: 'read', ids: unreadIds });
            }
            for (const pending of messagesRef.current.filter((message) => message.status === 'sending')) {
              const stored = storedMessages.find((message) => message.id === pending.id);
              if (stored) setMessages((current) => current.map((message) => message.id === pending.id ? { ...message, status: stored.readAt ? 'seen' : stored.deliveredAt ? 'delivered' : 'sent', at: stored.at, deliveredAt: stored.deliveredAt, readAt: stored.readAt } : message));
              else if (!storedIds.has(pending.id)) send({ type: 'chat', id: pending.id, text: pending.text, attachment: pending.attachment, replyTo: pending.replyTo });
            }
            setExpiresAt(data.expiresAt as number); setRoomUrl(location.href); setRoute('room');
            send({ type: 'read-receipts', enabled: readReceiptsRef.current });
          }
          else if (data.type === 'presence') {
            const participants = (data.participants as Person[]).map((person) => ({ ...person, online: true }));
            setPeople((old) => { const missing = old.filter((person) => !participants.some((active) => active.id === person.id)).map((person) => ({ ...person, online: false })); return [...participants, ...missing]; });
            if (data.joined && data.joined !== selfRef.current?.id) {
              setNotice((participants.find((person) => person.id === data.joined)?.name ?? 'Your companion') + ' joined');
              if (streamRef.current && !peerRef.current) {
                try { const pc = await createPeer(); const offer = await pc.createOffer(); await pc.setLocalDescription(offer); if (wsRef.current?.readyState === WebSocket.OPEN) send({ type: 'offer', data: offer }); else throw new CallSetupError('signaling', 'Room signaling disconnected before the call offer could be sent.'); }
                catch (error) { handleCallFailure(error instanceof CallSetupError ? error : new CallSetupError('peer', 'The peer connection could not create a call offer.')); }
              }
            }
            if (data.left) setNotice('Your companion left');
          }
          else if (data.type === 'chat') {
            const incoming = data as unknown as Message;
            setMessages((old) => old.some((message) => message.id === incoming.id) ? old.map((message) => message.id === incoming.id ? { ...incoming, status: message.status, statusAt: message.statusAt } : message) : [...old, incoming]);
            if (incoming.from.id !== selfRef.current?.id) {
              send({ type: 'delivered', id: incoming.id });
              const viewingConversation = atLatestRef.current && document.visibilityState === 'visible';
              if (viewingConversation) { if (readReceiptsRef.current) send({ type: 'read', ids: [incoming.id] }); }
              else { if (!unreadRef.current) setFirstUnread(incoming.id); unreadRef.current += 1; setUnreadCount(unreadRef.current); notify(`New message from ${incoming.from.name}`); }
            }
          }
          else if (data.type === 'message-status') setMessages((old) => old.map((message) => message.id === data.id ? { ...message, status: data.status as Message['status'], statusAt: data.at as number, deliveredAt: data.status === 'delivered' ? data.at as number : message.deliveredAt, readAt: data.status === 'seen' ? data.at as number : message.readAt } : message));
          else if (data.type === 'message-edit') setMessages((old) => old.map((message) => message.id === data.id ? { ...message, text: data.text as string, editedAt: data.editedAt as number } : message));
          else if (data.type === 'message-delete') setMessages((old) => data.scope === 'everyone' ? old.filter((message) => message.id !== data.id) : old.map((message) => message.id === data.id ? { ...message, deletedFor: [...(message.deletedFor ?? []), selfRef.current?.id ?? ''] } : message));
          else if (data.type === 'message-reactions') setMessages((old) => old.map((message) => message.id === data.id ? { ...message, reactions: data.reactions as Reaction[] } : message));
          else if (data.type === 'typing') { setPeerTyping(Boolean(data.active)); window.setTimeout(() => setPeerTyping(false), 2400); }
          else if (data.type === 'moderation') {
            const participant = data.participant as Person;
            setPeople((old) => old.map((person) => person.id === participant.id ? { ...person, ...participant } : person));
            if (participant.id === selfRef.current?.id) {
              selfRef.current = { ...selfRef.current, ...participant } as Person; setMe(selfRef.current);
              if (participant.microphoneMuted) {
                const audioTrack = streamRef.current?.getAudioTracks()[0]; if (audioTrack) { audioTrack.enabled = false; if (audioSenderRef.current) void audioSenderRef.current.replaceTrack(null).catch(() => undefined); }
              } else {
                const audioTrack = streamRef.current?.getAudioTracks()[0]; if (audioTrack && audioSenderRef.current) { audioTrack.enabled = !mutedRef.current; void audioSenderRef.current.replaceTrack(audioTrack).catch(() => undefined); }
              }
            }
          }
          else if (data.type === 'error') { if (data.code === 'chat-muted') setMe((self) => self ? { ...self, chatMuted: true } : self); notify(String(data.message ?? 'The room rejected that action.')); }
          else if (data.type === 'removed') { endedRef.current = true; cleanupCall(); setConnected(false); setRoute('unavailable'); setIdentityError(String(data.message ?? 'You were removed from this room.')); ws.close(); }
          else if (data.type === 'offer') {
            try {
              await acquireCallMedia();
              const pc = await createPeer();
              await pc.setRemoteDescription(data.data as RTCSessionDescriptionInit);
              for (const candidate of pendingCandidates.current.splice(0)) await pc.addIceCandidate(candidate).catch(() => undefined);
              const answer = await pc.createAnswer(); await pc.setLocalDescription(answer);
              if (wsRef.current?.readyState !== WebSocket.OPEN) throw new CallSetupError('signaling', 'Room signaling disconnected before the call answer could be sent.');
              send({ type: 'answer', data: answer }); setCallState('calling');
            } catch (error) { handleCallFailure(error instanceof CallSetupError ? error : new CallSetupError('peer', 'The peer call offer could not be negotiated.')); }
          }
          else if (data.type === 'answer') {
            try { await peerRef.current?.setRemoteDescription(data.data as RTCSessionDescriptionInit); for (const candidate of pendingCandidates.current.splice(0)) await peerRef.current?.addIceCandidate(candidate).catch(() => undefined); }
            catch { handleCallFailure(new CallSetupError('peer', 'The peer call answer could not be negotiated.')); }
          }
          else if (data.type === 'candidate') { const candidate = data.data as RTCIceCandidateInit; if (peerRef.current?.remoteDescription) await peerRef.current.addIceCandidate(candidate).catch(() => undefined); else if (pendingCandidates.current.length < 64) pendingCandidates.current.push(candidate); }
          else if (data.type === 'hangup') cleanupCall();
          else if (data.type === 'ended') { endedRef.current = true; cleanupCall(); setRoute('ended'); }
          else if (data.type === 'heartbeat') setConnected(true);
        };
      } catch { setConnected(false); scheduleReconnect(); }
    };
    void connect();
    const heartbeat = window.setInterval(() => send({ type: 'heartbeat' }), 10_000);
    return () => { active = false; clearInterval(heartbeat); if (retryTimer !== undefined) clearTimeout(retryTimer); wsRef.current?.close(); wsRef.current = null; cleanupCall(); };
  }, [acquireCallMedia, cleanupCall, createPeer, identityReady, notify, send, token]);

  useEffect(() => { if (!expiresAt) return; const timer = window.setInterval(() => { const n = Math.max(0, expiresAt - Date.now()); const h = Math.floor(n / 3600000); const m = Math.floor(n % 3600000 / 60000); const s = Math.floor(n % 60000 / 1000); setRemaining(`${h ? `${h}h ` : ''}${m}m ${s}s`); if (n <= 0) setRoute('expired'); }, 1000); return () => clearInterval(timer); }, [expiresAt]);

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault(); const clean = text.trim();
    if (!connected || me?.chatMuted || (!clean && !pendingFile)) return;
    if (editing) { if (clean) { send({ type: 'edit', id: editing.id, text: clean }); setMessages((old) => old.map((message) => message.id === editing.id ? { ...message, text: clean } : message)); } setEditing(null); setText(''); return; }
    const id = crypto.randomUUID(); const optimistic: Message = { type: 'chat', id, text: clean, at: 0, from: me!, attachment: pendingFile ?? undefined, replyTo: replyTo?.id, status: 'sending' };
    setMessages((old) => [...old, optimistic].slice(-100)); messagesRef.current = [...messagesRef.current, optimistic].slice(-100);
    send({ type: 'chat', id, text: clean, attachment: pendingFile ?? undefined, replyTo: replyTo?.id });
    setText(''); if (messageComposer.current) messageComposer.current.style.height = 'auto'; setPendingFile(null); if (pendingPreview.startsWith('blob:')) URL.revokeObjectURL(pendingPreview); setPendingPreview(''); setReplyTo(null); if (typing) { send({ type: 'typing', active: false }); setTyping(false); }
  };
  const onTyping = (v: string, field?: HTMLTextAreaElement) => { setText(v); if (field) { field.style.height = 'auto'; field.style.height = `${Math.min(120, field.scrollHeight)}px`; } if (!typing && v) { setTyping(true); send({ type: 'typing', active: true }); } clearTimeout(typingTimeout.current); typingTimeout.current = window.setTimeout(() => { setTyping(false); send({ type: 'typing', active: false }); }, 1100); };
  const beginReply = (message: Message) => { setReplyTo(message); setEditing(null); setMenuFor(null); requestAnimationFrame(() => messageComposer.current?.focus()); };
  const messageComposer = useRef<HTMLTextAreaElement>(null);
  const beginEdit = (message: Message) => { setEditing(message); setReplyTo(null); setText(message.text); setMenuFor(null); requestAnimationFrame(() => messageComposer.current?.focus()); };
  const doDelete = (message: Message, scope: 'me'|'everyone') => { send({ type: 'delete', id: message.id, scope }); setMessages((old) => scope === 'everyone' ? old.filter((item) => item.id !== message.id) : old.map((item) => item.id === message.id ? { ...item, deletedFor: [...(item.deletedFor ?? []), me?.id ?? ''] } : item)); setMenuFor(null); };
  const handleFile = (file?: File) => {
    if (!file) return;
    const extensions: Record<string, string[]> = { 'image/jpeg': ['.jpg','.jpeg'], 'image/png': ['.png'], 'image/webp': ['.webp'], 'image/gif': ['.gif'], 'application/pdf': ['.pdf'], 'text/plain': ['.txt','.log','.csv'] };
    const ext = file.name.toLowerCase().slice(file.name.lastIndexOf('.'));
    if (file.size < 1 || file.size > maxAttachmentBytes) { notify(`Choose a file smaller than ${Math.floor(maxAttachmentBytes / 1024 / 1024)} MB.`); return; }
    if (!extensions[file.type]?.includes(ext)) { notify('That file type or extension is not supported. Choose a matching image, GIF, PDF, or text file.'); return; }
    if (pendingPreview.startsWith('blob:')) URL.revokeObjectURL(pendingPreview);
    const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : '';
    setPendingPreview(preview); setFileProgress(1);
    if (file.size <= 300_000) {
      const reader = new FileReader(); reader.onprogress = (event) => { if (event.lengthComputable) setFileProgress(Math.round(event.loaded / event.total * 100)); };
      reader.onerror = () => { setFileProgress(0); notify('Could not read that file.'); };
      reader.onload = () => { if (typeof reader.result === 'string') setPendingFile({ name: file.name, type: file.type, size: file.size, data: reader.result }); setFileProgress(100); window.setTimeout(() => setFileProgress(0), 500); };
      reader.readAsDataURL(file); return;
    }
    const xhr = new XMLHttpRequest(); xhr.open('POST', `/api/rooms/${token}/attachments`); xhr.withCredentials = true;
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name)); xhr.setRequestHeader('x-file-type', file.type); xhr.responseType = 'json';
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) setFileProgress(Math.max(1, Math.round(event.loaded / event.total * 100))); };
    xhr.onerror = () => { setFileProgress(0); notify('Upload failed. Check your connection and try again.'); };
    xhr.onload = () => {
      setFileProgress(0);
      if (xhr.status < 200 || xhr.status >= 300 || !xhr.response?.id) { notify(xhr.response?.error ?? 'The room rejected this attachment.'); return; }
      setPendingFile(xhr.response as Attachment); setFileProgress(100); window.setTimeout(() => setFileProgress(0), 500);
    };
    xhr.send(file);
  };

  const visibleMessages = messages.filter((message) => !message.deletedFor?.includes(me?.id ?? ''));
  const performMessageAction = (message: Message, action: string) => {
    setMenuFor(null);
    if (action === 'reply') { beginReply(message); return; }
    if (action === 'edit') { beginEdit(message); return; }
    if (action === 'copy') { void copy(message.text, 'Message copied'); return; }
    if (action === 'details') { setMessageDetails(message); return; }
    if (action === 'forward') { send({ type: 'forward', id: message.id }); return; }
    if (action === 'delete-me') { doDelete(message, 'me'); return; }
    if (action === 'delete-everyone') { doDelete(message, 'everyone'); return; }
    if (action.startsWith('react:')) send({ type: 'react', id: message.id, emoji: action.slice(6) });
  };
  const onMessageScroll = () => {
    const node = messageArea.current; if (!node) return;
    const nearLatest = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    atLatestRef.current = nearLatest; setAtLatest(nearLatest);
    if (nearLatest) markRead();
  };

  if (route === 'loading') return <div className={dark ? 'app dark' : 'app'}><div className="loading"><LoaderCircle className="spin" size={22}/><span>Finding your room…</span></div></div>;
  if (route !== 'room') return <div className={`app ${dark ? 'dark' : 'light'}`}><header className="topbar"><a className="brand" href="/"><span className="brand-mark">h</span>hush<span className="brand-dot">.</span></a><button className="icon-btn theme-toggle" onClick={() => setDark(!dark)} aria-label="Toggle theme">{dark ? <Sun size={17}/> : <Moon size={17}/>}</button></header>{route === 'home' ? <Landing onCreate={createRoom} busy={connecting} dark={dark} toggleTheme={() => setDark(!dark)}/> : route === 'join' ? <NameGate name={nameDraft} setName={setNameDraft} onSubmit={submitIdentity} busy={connecting} error={identityError}/> : <ErrorPage route={route} onHome={() => { history.pushState(null, '', '/'); setRoute('home'); }} onCreate={createRoom}/>}<Toast text={toast}/>{nameDialog === 'create' && <Modal title="What should we call you?" subtitle="Choose a name your person will recognize. No account needed." onClose={() => setNameDialog(null)}><form className="identity-form" onSubmit={submitIdentity}><label htmlFor="display-name">Display name</label><input id="display-name" autoFocus maxLength={24} value={nameDraft} onChange={(event) => setNameDraft(event.target.value)} placeholder="Your name"/><small>{identityError || `${nameDraft.trim().length}/24`}</small><button className="modal-primary" disabled={connecting}>{connecting ? 'Creating your room…' : 'Create room'}</button></form></Modal>}</div>;

  return <div className={`app ${dark ? 'dark' : 'light'}`}>
    <header className="topbar room-topbar"><a className="brand" href="/"><span className="brand-mark">h</span>hush<span className="brand-dot">.</span></a><div className="room-top-center"><span className="lock-chip"><LockKeyhole size={12}/> Private room</span><span className="expire-chip"><span className="live-dot"/> Expires in {remaining || '—'}</span></div><div className="room-header-actions"><button className="icon-btn" onClick={() => setDark(!dark)} aria-label="Toggle theme">{dark ? <Sun size={16}/> : <Moon size={16}/>}</button><button className="text-btn" onClick={() => setShare(true)}><Link2 size={15}/> Invite</button></div></header>
    <main className="workspace">{notice && <div className="presence-notice" key={notice}>{notice}</div>}<section className="chat-panel"><div className="chat-head"><div><div className="eyebrow">A QUIET CORNER OF THE INTERNET</div><h1>Your room<span className="muted-period">.</span></h1></div><div className="presence-pill"><span className={`presence-dot ${connected ? '' : 'offline'}`}/>{connected ? 'Connected' : 'Reconnecting'}</div></div>
      <div className={`message-area ${draggingFile ? 'drag-active' : ''}`} ref={messageArea} onScroll={onMessageScroll} onDragOver={(event) => { event.preventDefault(); setDraggingFile(true); }} onDragLeave={() => setDraggingFile(false)} onDrop={(event) => { event.preventDefault(); setDraggingFile(false); handleFile(event.dataTransfer.files[0]); }}>
        {draggingFile && <div className="drop-hint"><Paperclip size={20}/> Drop to attach (max {Math.floor(maxAttachmentBytes / 1024 / 1024)} MB)</div>}
        {visibleMessages.length === 0 ? <div className="empty-state"><div className="empty-icon"><MessageGlyph/></div><h2>A little quiet, for now.</h2><p>This is a private space for two.<br/>Say hello when you’re ready.</p><div className="empty-tags"><span>🔒 Private room</span><span>✦ Messages disappear</span></div></div> : <div className="messages">
          {visibleMessages.map((msg, i) => { const group = dateGroup(msg.at); const previous = i ? visibleMessages[i-1].from.id === msg.from.id && dateGroup(visibleMessages[i-1].at) === group : false; const changedDay = !i || dateGroup(visibleMessages[i-1].at) !== group; return <div key={msg.id}>{changedDay && <div className="day-divider"><span>{group}</span></div>}{firstUnread === msg.id && <div className="unread-divider"><span>{unreadCount} new {unreadCount === 1 ? 'message' : 'messages'}</span></div>}<MessageBubble message={msg} mine={msg.from.id === me?.id} previous={previous} menuOpen={menuFor === msg.id} reply={visibleMessages.find((candidate) => candidate.id === msg.replyTo)} participants={[...(me ? [me] : []), ...people]} onContext={(event) => { event.preventDefault(); setMenuFor(msg.id); }} onLongPress={() => setMenuFor(msg.id)} onAction={(action) => performMessageAction(msg, action)} onDetails={() => setMessageDetails(msg)}/></div>; })}
        </div>}
        {peerTyping && <div className="typing-row"><Avatar person={people.find((p) => p.id !== me?.id)}/><span>{people.find((p) => p.id !== me?.id)?.name ?? 'Someone'} is typing…</span><i/><i/><i/></div>}
        <div ref={chatEnd}/>
        {(!atLatest || unreadCount > 0) && <button className="latest-button" onClick={() => { atLatestRef.current = true; setAtLatest(true); chatEnd.current?.scrollIntoView({ behavior: 'smooth' }); markRead(); }}><ArrowDown size={14}/>{unreadCount > 0 && <b>{unreadCount}</b>}<span>Latest</span></button>}
      </div>
      <div className="compose-wrap">
        {replyTo && <div className="reply-composer"><span><Reply size={13}/> Replying to {replyTo.from.name}: {replyTo.text || replyTo.attachment?.name}</span><button onClick={() => setReplyTo(null)} aria-label="Cancel reply"><X size={14}/></button></div>}
        {editing && <div className="reply-composer"><span><Pencil size={13}/> Editing your message</span><button onClick={() => { setEditing(null); setText(''); }} aria-label="Cancel edit"><X size={14}/></button></div>}
        {(pendingPreview || pendingFile) && <div className="file-draft">{pendingFile?.type.startsWith('image/') ? <img src={pendingPreview} alt="Attachment preview"/> : <File size={20}/>}<span>{pendingFile?.name ?? 'Preparing attachment'}<small>{pendingFile ? `${formatBytes(pendingFile.size)} · temporary` : 'Temporary upload in progress'}</small></span><button onClick={() => { setPendingFile(null); if (pendingPreview.startsWith('blob:')) URL.revokeObjectURL(pendingPreview); setPendingPreview(''); }} aria-label="Remove attachment"><X size={14}/></button></div>}
        {fileProgress > 0 && <div className="upload-progress" role="progressbar" aria-label={fileProgress < 100 ? 'Uploading attachment' : 'Attachment ready'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={fileProgress}><span style={{ width: `${fileProgress}%` }}/></div>}
        <div className="composer">
          <input ref={fileInput} className="file-input" type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain" onChange={(event) => handleFile(event.target.files?.[0])}/>
          <button className="compose-icon" disabled={!connected || Boolean(me?.chatMuted)} onClick={() => fileInput.current?.click()} aria-label="Attach a file"><Paperclip size={18}/></button>
          <button className="compose-icon emoji-toggle" disabled={!connected} onClick={() => setEmojiOpen(!emojiOpen)} aria-label="Add emoji"><Smile size={19}/></button>
          <textarea ref={messageComposer} rows={1} value={text} disabled={!connected || Boolean(me?.chatMuted)} onChange={(e) => onTyping(e.target.value, e.currentTarget)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} placeholder={me?.chatMuted ? 'The room owner paused chat for you' : connected ? 'Write something kind…' : 'Reconnecting…'} maxLength={4000}/>
          <span className="key-hint">↵</span><button disabled={!connected || (!text.trim() && !pendingFile)} className={`send-btn ${text.trim() || pendingFile ? 'ready' : ''}`} onClick={() => submit()} aria-label="Send message"><Send size={16}/></button>
        </div>
        {emojiOpen && <div className="emoji-pop">{['👋','💛','✨','😊','🌿','☕','🌙','🫶','👍','❤️','😂','😮','😢','🙏','👀','🎉','🌸','🙌','🤔','🥹'].map((em) => <button key={em} onClick={() => { setText((t) => t + em); setEmojiOpen(false); messageComposer.current?.focus(); }}>{em}</button>)}</div>}
        <div className="compose-foot"><span>{me?.chatMuted ? 'Chat muted by the room owner' : <><LockKeyhole size={11}/> Private by design · no message history saved</>}</span><span>{text.length}/4000</span></div>
      </div>
    </section>
    <aside className="side-panel"><div className="people-card"><div className="card-title"><span>IN THIS ROOM</span><button className="icon-btn micro" aria-label="Room settings" onClick={() => setRoomMenu(!roomMenu)}><MoreHorizontal size={17}/></button></div>{roomMenu && <div className="room-menu"><span>Read receipts</span><button className={`switch ${readReceipts ? 'on' : ''}`} role="switch" aria-checked={readReceipts} onClick={() => setReadReceipts(!readReceipts)}><i/></button></div>}{[me, ...people.filter((person) => person.id !== me?.id)].filter((person): person is Person => Boolean(person)).map((person) => <div className="participant-block" key={person.id}><div className="person-row"><Avatar person={person}/><div className="person-meta"><strong>{person.name} {person.owner && <span className="owner-badge">Owner</span>}</strong><span>{person.id === me?.id ? 'You · here now' : person.online === false ? 'Offline' : 'With you · here now'}{person.chatMuted ? ' · Chat muted' : ''}{person.microphoneMuted ? ' · Mic muted by owner' : ''}</span></div><span className={`tiny-online ${person.online === false ? 'offline' : ''}`}/></div>{me?.owner && !person.owner && <div className="moderation-controls"><button onClick={() => send({ type: 'moderate', action: 'chat-mute', participantId: person.id, muted: !person.chatMuted })}>{person.chatMuted ? 'Unmute chat' : 'Mute chat'}</button><button onClick={() => send({ type: 'moderate', action: 'microphone-mute', participantId: person.id, muted: !person.microphoneMuted })}>{person.microphoneMuted ? 'Restore mic' : 'Mute mic'}</button><button className="moderation-remove" onClick={() => send({ type: 'moderate', action: 'remove', participantId: person.id })}>Remove</button></div>}</div>)}{!people.some((person) => person.id !== me?.id && person.online !== false) && <button className="invite-inline" onClick={() => setShare(true)}><span className="plus-circle"><Plus size={15}/></span><span><strong>Invite your person</strong><small>One link. Just the two of you.</small></span><ArrowRight size={14}/></button>}</div>
      <div className="call-card"><div className="call-heading"><span className="call-orb"><Headphones size={16}/></span><div><strong>A little face time?</strong><small>Peer-to-peer. Just you two.</small></div></div>{callState !== 'idle' ? <div className="video-stage" onClick={() => setFullScreen(true)}><video ref={remoteVideo} autoPlay playsInline/><div className="video-name">{people.find((person) => person.id !== me?.id)?.name ?? 'Your person'}</div><div className="local-video"><video ref={localVideo} autoPlay playsInline muted/><span>{me?.name ?? 'You'}</span></div><span className="call-label">{callState === 'connected' ? 'Connected' : 'Calling…'}</span></div> : <div className="call-illustration"><div className="bubble bubble-a">Hey, there 👋</div><div className="bubble bubble-b">It’s nice to see you.</div><div className="face face-a">{me?.initials ?? me?.name?.slice(0,1) ?? 'h'}</div><div className="face face-b">{people.find((p) => p.id !== me?.id)?.initials ?? '✦'}</div><div className="call-spark">✳</div></div>}
        <button className={`start-call ${callState !== 'idle' ? 'in-call' : ''}`} onClick={() => callState === 'idle' ? void startCall() : cleanupCall(true)}>{callState !== 'idle' ? <><PhoneOff size={15}/> End call</> : <><Video size={15}/> Start a video call</>}</button>{me?.microphoneMuted && <div className="moderation-notice">Your microphone transmission is paused by the room owner. Your device microphone may remain active.</div>}
        {callState !== 'idle' && <div className="call-controls"><button className={muted || me?.microphoneMuted ? 'control-active' : ''} onClick={() => void toggleMic()} disabled={Boolean(me?.microphoneMuted)} aria-label={me?.microphoneMuted ? 'Microphone muted by room owner' : 'Toggle microphone'} aria-pressed={muted || Boolean(me?.microphoneMuted)} title={me?.microphoneMuted ? 'Muted by the room owner' : 'Toggle microphone'}>{muted || me?.microphoneMuted ? <MicOff size={15}/> : <Mic size={15}/>}</button><button className={!camera ? 'control-active' : ''} onClick={() => void toggleCamera()} aria-label="Toggle camera" aria-pressed={!camera}>{camera ? <Video size={15}/> : <VideoOff size={15}/>}</button><button className={sharing ? 'control-active' : ''} onClick={() => void toggleScreen()} aria-label="Share screen" aria-pressed={sharing}><MonitorUp size={15}/></button><button onClick={() => setFullScreen(!fullScreen)} aria-label="Full screen" aria-pressed={fullScreen}><ArrowDown size={15}/></button></div>}
        <div className="privacy-note"><ShieldCheck size={14}/><span>Your call is peer-to-peer.<br/><button onClick={() => setLightbox(true)}>About connection privacy <ArrowRight size={11}/></button></span></div></div>
      <div className="room-foot"><span><Wifi size={12}/> {connected ? 'Connection secure' : 'Reconnecting'}</span>{me?.owner && <button onClick={() => void endRoom()}><DoorOpen size={13}/> End room</button>}</div>
    </aside></main><div className="bottom-note"><span>hush is a space, not a record.</span><span>Nothing here is saved.</span></div>
    <Toast text={toast}/>
    {share && <Modal title="Just between you two." subtitle="Share this one-time room link with someone you trust." onClose={() => setShare(false)}><div className="share-link"><span>{roomUrl || location.href}</span><button onClick={() => void copy(roomUrl || location.href)}><Copy size={14}/> Copy</button></div><div className="share-actions"><button className="share-send" onClick={() => { if (navigator.share) void navigator.share({ title: 'Join me on hush', url: roomUrl || location.href }).catch(() => undefined); else void copy(roomUrl || location.href); }}><Link2 size={15}/> Share invitation</button><span><LockKeyhole size={12}/> Anyone with this link can join. Only one person can.</span></div></Modal>}
    {lightbox && <Modal title="A private connection." subtitle="Your messages live only in this room and are deleted when it closes. A peer-to-peer video call shares your network address with the other person. Use a TURN relay to conceal it from peers." onClose={() => setLightbox(false)}><div className="privacy-detail"><ShieldCheck size={17}/><span>No accounts. No saved history. Room links expire automatically.</span></div><button className="modal-primary" onClick={() => setLightbox(false)}>Got it</button></Modal>}
    {messageDetails && <Modal title="Message details" subtitle={messageDetails.text || messageDetails.attachment?.name || 'Shared attachment'} onClose={() => setMessageDetails(null)}><div className="message-details"><span><Check size={14}/> Sent <time>{formatExact(messageDetails.at)}</time></span>{messageDetails.deliveredAt && <span><CheckCheck size={14}/> Delivered <time>{formatExact(messageDetails.deliveredAt)}</time></span>}{readReceipts && messageDetails.readAt && <span><CheckCheck size={14}/> Seen <time>{formatExact(messageDetails.readAt)}</time></span>}</div><button className="modal-primary" onClick={() => setMessageDetails(null)}>Close</button></Modal>}
    {fullScreen && <div className="fullscreen" onClick={() => setFullScreen(false)}><button className="fullscreen-close"><X size={19}/></button><video ref={(el) => { if (el && remoteVideo.current?.srcObject) el.srcObject = remoteVideo.current.srcObject; }} autoPlay playsInline/><div className="fullscreen-local"><video ref={(el) => { if (el && localVideo.current?.srcObject) el.srcObject = localVideo.current.srcObject; }} autoPlay playsInline muted/></div></div>}
  </div>;
}

function Landing({ onCreate, busy, dark, toggleTheme }: { onCreate: () => void; busy: boolean; dark: boolean; toggleTheme: () => void }) {
  return <><main className="landing"><div className="hero-copy"><div className="hero-kicker"><span/>A LITTLE SPACE, JUST FOR TWO</div><h1>Some things are<br/>better <em>between us.</em></h1><p>A quiet room for the conversations you don’t<br className="desktop-break"/> need to keep. No accounts. No traces. Just you two.</p><button className="create-btn" onClick={onCreate} disabled={busy}>{busy ? <LoaderCircle size={17} className="spin"/> : <span className="create-btn-icon"><Plus size={16}/></span>}Create a private room<ArrowRight size={16}/></button><div className="invite-caption"><LockKeyhole size={12}/> A one-time invite link. That’s the whole key.</div></div><div className="hero-art"><div className="art-back-glow"/><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="art-center"><div className="art-monogram">h<span>.</span></div><div className="art-caption">ROOM FOR TWO<br/><b>AND ONLY TWO</b></div></div><div className="floating-note note-top"><span className="note-mark">✳</span><span>just us<br/><b>for a little while</b></span></div><div className="floating-note note-bottom"><span className="note-spark">✦</span><span>nothing here<br/><b>has to stay</b></span></div><div className="tiny-star star-a">✳</div><div className="tiny-star star-b">✦</div></div></main><div className="landing-footer"><div className="feature"><span className="feature-icon"><ShieldCheck size={16}/></span><span><b>Private by nature</b><small>No accounts, no saved history.</small></span></div><div className="footer-divider"/><div className="feature"><span className="feature-icon"><DoorOpen size={16}/></span><span><b>Here for a moment</b><small>Rooms disappear when you leave.</small></span></div><div className="footer-divider"/><div className="feature"><span className="feature-icon"><Headphones size={16}/></span><span><b>Words or face time</b><small>Chat, or meet face-to-face.</small></span></div></div><div className="theme-corner"><button className="icon-btn" onClick={toggleTheme}>{dark ? <Sun size={16}/> : <Moon size={16}/>}</button></div></>;
}
function NameGate({ name, setName, onSubmit, busy, error }: { name: string; setName: (value: string) => void; onSubmit: (event: React.FormEvent) => void; busy: boolean; error: string }) {
  return <main className="identity-page"><div className="identity-card"><div className="hero-kicker"><span/>A PRIVATE ROOM FOR TWO</div><h1>Before you step in<span className="muted-period">.</span></h1><p>Choose the name your person will see in this temporary room.</p><form className="identity-form" onSubmit={onSubmit}><label htmlFor="join-display-name">Display name</label><input id="join-display-name" autoFocus maxLength={24} value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" autoComplete="nickname"/><small>{error || `${name.trim().length}/24`}</small><button className="create-btn" disabled={busy}>{busy ? <LoaderCircle size={16} className="spin"/> : null}Join private room<ArrowRight size={16}/></button></form><div className="error-foot"><ShieldCheck size={13}/> No account or password needed.</div></div></main>;
}
function ErrorPage({ route, onHome, onCreate }: { route: string; onHome: () => void; onCreate: () => void }) {
  const content: Record<string, [string,string,string]> = { ended: ['This room has closed.','This conversation has reached its end. Its messages and room data have been cleared.','Create a new room'], expired: ['This link has faded.','Rooms are temporary by design. This invitation has expired, and nothing here can be restored.','Create a new room'], unavailable: ['This room isn’t available.','It may have reached capacity or the invitation may no longer be active. Ask your person for a fresh link.','Go back home'], notfound: ['A little off track?','We couldn’t find this page. The best conversations begin with an invitation.','Go back home'] };
  const [title, detail, cta] = content[route] ?? content.notfound;
  const home = () => { if (cta.includes('Create')) { history.pushState(null, '', '/'); onCreate(); } else onHome(); };
  return <div className="error-wrap"><div className="error-orbit"><span>h<span>.</span></span><i>✦</i></div><div className="error-kicker">A TEMPORARY LITTLE SPACE</div><h1>{title}</h1><p>{detail}</p><button className="create-btn" onClick={home}><span className="create-btn-icon"><Plus size={16}/></span>{cta}<ArrowRight size={16}/></button><div className="error-foot"><ShieldCheck size={13}/> No conversation data is stored.</div></div>;
}
function Avatar({ person }: { person?: Person | null }) { return <div className="avatar" style={{ '--avatar': person?.avatar ?? '#c4f06a' } as React.CSSProperties}>{person?.initials ?? person?.name?.slice(0,1).toUpperCase() ?? '?'}</div>; }
function mergeMessages(current: Message[], incoming: Message[], selfId: string, deletedIds: string[] = []): Message[] {
  const deleted = new Set(deletedIds);
  const known = new Map(current.map((message) => [message.id, message]));
  for (const id of deleted) known.delete(id);
  for (const message of incoming) if (!(message.deletedFor ?? []).includes(selfId)) {
    const previous = known.get(message.id);
    known.set(message.id, { ...previous, ...message, status: message.readAt ? 'seen' : message.deliveredAt ? 'delivered' : previous?.status ?? 'sent' });
  }
  return [...known.values()].sort((a, b) => a.at - b.at).slice(-100);
}
function dateGroup(at: number): string {
  const date = new Date(at); const now = new Date();
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const delta = (day(now) - day(date)) / 86_400_000;
  if (delta === 0) return 'Today'; if (delta === 1) return 'Yesterday';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(date);
}
function formatBytes(bytes: number): string { return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(0)} KB`; }
function attachmentHref(file: Attachment): string { return file.id && urlToken() ? `/api/rooms/${urlToken()}/attachments/${file.id}` : file.data ?? ''; }
function formatExact(at: number): string { return new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'medium' }).format(at); }
function getLinkPreview(text: string): URL | null { const match = text.match(/https?:\/\/[^\s<>]+/i); if (!match) return null; try { return new URL(match[0]); } catch { return null; } }
function linkified(text: string): React.ReactNode[] {
  const parts = text.split(/(https?:\/\/[^\s<>]+)/g);
  return parts.map((part, index) => {
    if (!/^https?:\/\//i.test(part)) return <span key={index}>{part}</span>;
    try { const url = new URL(part); return <a key={index} href={url.href} target="_blank" rel="noopener noreferrer nofollow" title="Open link (your browser will connect to this site)">{url.hostname}{url.pathname === '/' ? '' : url.pathname}</a>; } catch { return <span key={index}>{part}</span>; }
  });
}
function MessageBubble({ message, mine, previous, menuOpen, reply, participants, onContext, onLongPress, onAction, onDetails }: { message: Message; mine: boolean; previous: boolean; menuOpen: boolean; reply?: Message; participants: Person[]; onContext: (event: React.MouseEvent) => void; onLongPress: () => void; onAction: (action: string) => void; onDetails: () => void }) {
  const pressTimer = useRef<number | undefined>(undefined);
  const status = message.readAt ? 'seen' : message.deliveredAt ? 'delivered' : message.status ?? 'sent';
  const statusAt = message.readAt ?? message.deliveredAt ?? message.statusAt;
  const file = message.attachment;
  return <div className={`message-row ${mine ? 'mine' : ''} ${previous ? 'continued' : ''}`} onContextMenu={onContext} onTouchStart={() => { pressTimer.current = window.setTimeout(onLongPress, 520); }} onTouchEnd={() => clearTimeout(pressTimer.current)} onTouchMove={() => clearTimeout(pressTimer.current)}>
    {!mine && !previous && <Avatar person={message.from}/>}<div className="message-content">{!previous && <div className={`message-author ${mine ? 'message-author-mine' : ''}`}>{message.from.name}{message.from.owner && <span className="owner-badge">Owner</span>}</div>}
      <div className="bubble-message">
        {message.forwarded && <div className="forwarded-label"><Forward size={11}/> Forwarded</div>}
        {reply && <button className="reply-preview" onClick={() => onAction('details')}><b>{reply.from.name}{reply.from.owner ? ' · Owner' : ''}</b><span>{reply.text || reply.attachment?.name}</span></button>}
        {file && (file.type.startsWith('image/') ? <a className="image-attachment" href={attachmentHref(file)} target={file.id ? undefined : '_blank'} rel="noreferrer" title="Open image"><img src={attachmentHref(file)} alt={file.name}/></a> : <a className="file-attachment" href={attachmentHref(file)} download={file.name}><File size={18}/><span>{file.name}<small>{formatBytes(file.size)} · temporary</small></span><Download size={15}/></a>)}
        {message.text && <div className="message-text">{linkified(message.text)}</div>}
        {message.text && getLinkPreview(message.text) && <a className="link-preview-card" href={getLinkPreview(message.text)!.href} target="_blank" rel="noopener noreferrer nofollow"><small>LINK · {getLinkPreview(message.text)!.hostname}</small><b>{getLinkPreview(message.text)!.pathname.replace(/^\//, '') || 'Open shared link'}</b><span>{getLinkPreview(message.text)!.href}</span></a>}
        <span className="bubble-meta">{message.editedAt && <span className="edited-label">Edited · </span>}<button className="message-time" title={new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'medium' }).format(message.at)} onClick={onDetails}>{formatClock(message.at)}</button></span>
      </div>
      {!!message.reactions?.length && <div className="reaction-list">{message.reactions.map((reaction) => <button key={reaction.emoji} className={reaction.by.length ? 'reacted' : ''} onClick={() => onAction(`react:${reaction.emoji}`)} title={reaction.by.map((id) => participants.find((person) => person.id === id)?.name ?? 'Participant').join(', ')}>{reaction.emoji} {reaction.by.length}</button>)}</div>}
      {mine && <button className={`read-state status-${status}`} title={statusAt ? `${status} · ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(statusAt)}` : status} onClick={onDetails}>{status === 'sending' ? <LoaderCircle size={12} className="spin"/> : status === 'seen' ? <CheckCheck size={13}/> : status === 'delivered' ? <CheckCheck size={13}/> : <Check size={13}/>} {status === 'seen' ? 'Seen' : status === 'delivered' ? 'Delivered' : status === 'sending' ? 'Sending' : 'Sent'}</button>}
    </div>
    {menuOpen && <div className="message-menu" onClick={(event) => event.stopPropagation()}><div className="menu-reactions">{['👍','❤️','😂','😮','😢','🙏','✨','👀'].map((emoji) => <button key={emoji} onClick={() => onAction(`react:${emoji}`)}>{emoji}</button>)}</div><button onClick={() => onAction('reply')}><Reply size={13}/> Reply</button><button onClick={() => onAction('forward')}><Forward size={13}/> Forward</button><button onClick={() => onAction('copy')}><Copy size={13}/> Copy</button>{mine && <button onClick={() => onAction('edit')}><Pencil size={13}/> Edit</button>}<button onClick={() => onAction('delete-me')}><Trash2 size={13}/> Delete for me</button><button className="delete-everyone" onClick={() => onAction('delete-everyone')}><Trash2 size={13}/> Delete for everyone</button></div>}
  </div>;
}
function Modal({ title, subtitle, children, onClose }: { title: string; subtitle: string; children: React.ReactNode; onClose: () => void }) { return <div className="modal-backdrop" onClick={onClose}><div className="modal" onClick={(e) => e.stopPropagation()}><button className="modal-close" onClick={onClose}><X size={17}/></button><div className="modal-icon"><Link2 size={18}/></div><h2>{title}</h2><p>{subtitle}</p>{children}</div></div>; }
function Toast({ text }: { text: string }) { return <div className={`toast ${text ? 'toast-visible' : ''}`}><Check size={14}/>{text}</div>; }
function MessageGlyph() { return <div className="message-glyph"><span>h</span><i>✦</i></div>; }
