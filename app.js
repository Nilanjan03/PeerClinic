const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
const isLocalHostBrowser = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const isGitHubPages = location.hostname.endsWith('.github.io') || location.protocol === 'file:';
const patientModeParam = params.get('patient') === '1';
const doctorRoomParam = params.get('doctor_room');
const apptParam = params.get('appointment');
const backendParam = params.get('backend');
if (backendParam) {
  localStorage.setItem('peerclinic_backend_url', backendParam.trim().replace(/\/+$/, ''));
}
let backendBaseUrl = (isGitHubPages
  ? (backendParam || localStorage.getItem('peerclinic_backend_url') || '')
  : '').trim().replace(/\/+$/, '');
const isHostAccess = (isLocalHostBrowser || isGitHubPages || location.pathname === '/host' || params.get('host') === '1') && !apptParam && !doctorRoomParam && !patientModeParam;
const isDoctorRoomAccess = Boolean(doctorRoomParam);

let doctors = [];
let myAppointment = null;
let myQueueNotice = '';

let activeDoctor = null;
let lastDoctorIdForRejoin = null;
let doctorQueue = [];
let activeConsultApptId = null;

let ws = null;
let wsHeartbeat = null;
let lastWsRegister = null;
let pendingWsQueue = [];
let pc = null;
let localStream = null;
let micMuted = false;
let camVideoMuted = false;
let makingOffer = false;
let pendingOffer = false;
let pendingOfferIceRestart = false;
let pendingIceCandidates = [];
let iceRestartTimer = null;
let chat = [];
let serverInfo = { publicUrl: '', lanUrls: [], hospitalPhone: '' };

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 4000);
}

function playNotificationChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const now = ctx.currentTime;
    [523.25, 659.25].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.08, now + idx * 0.15);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.15 + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.15);
      osc.stop(now + idx * 0.15 + 0.25);
    });
  } catch {
    // Ignore audio context restrictions
  }
}

function showBrowserNotification(title, body) {
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    new Notification(title, { body });
  }
}

function toMinutes(hhmm) {
  const [h, m] = (hhmm || '08:00').split(':').map(Number);
  return h * 60 + m;
}

function formatTime(mins) {
  if (mins >= 24 * 60) return '12:00 AM (End of Day)';
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const ap = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
}

function buildSlots(start, end, step) {
  const list = [];
  for (let t = toMinutes(start); t + step <= toMinutes(end); t += step) {
    const key = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    list.push({ key, label: formatTime(t) });
  }
  return list;
}

function populateClinicHourSelect(selectEl, minMins, maxMins, selectedVal) {
  if (!selectEl) return;
  const items = [];
  for (let t = minMins; t <= maxMins; t += 30) {
    const key = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    items.push({ key, label: formatTime(t) });
  }
  if (selectedVal && !items.some((i) => i.key === selectedVal)) {
    items.push({ key: selectedVal, label: formatTime(toMinutes(selectedVal)) });
    items.sort((a, b) => a.key.localeCompare(b.key));
  }
  selectEl.replaceChildren(...items.map((i) => {
    const o = document.createElement('option');
    o.value = i.key;
    o.textContent = i.label;
    return o;
  }));
  if (selectedVal) selectEl.value = selectedVal;
}

const STATIC_DEFAULT_DOCTORS = [
  { id: 'doc_ortho', name: 'Dr. Mehta', specialty: 'Ortho (Orthopedic)', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
  { id: 'doc_cardio', name: 'Dr. Sen', specialty: 'Cardiologist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
  { id: 'doc_neuro', name: 'Dr. Iyer', specialty: 'Neuro (Neurologist)', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
  { id: 'doc_ent', name: 'Dr. Kapoor', specialty: 'ENT', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_gen', name: 'Dr. Das', specialty: 'General Physician', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_derm', name: 'Dr. Nair', specialty: 'Dermatologist', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_ped', name: 'Dr. Roy', specialty: 'Pediatrician', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_gyn', name: 'Dr. Chatterjee', specialty: 'Gynecologist & Obstetrician', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true }
];

function loadStaticDb() {
  try {
    const raw = localStorage.getItem('peerclinic_static_db');
    if (raw) return JSON.parse(raw);
  } catch {
    // Ignore storage parse error
  }
  const seed = { hospitalPhone: '+91 98765 43210', doctors: STATIC_DEFAULT_DOCTORS.map((d) => ({ ...d })), appointments: [] };
  localStorage.setItem('peerclinic_static_db', JSON.stringify(seed));
  return seed;
}

function saveStaticDb(store) {
  localStorage.setItem('peerclinic_static_db', JSON.stringify(store));
}

function localStaticApi(urlPath, opts = {}) {
  const store = loadStaticDb();
  const method = (opts.method || 'GET').toUpperCase();
  const body = opts.body ? JSON.parse(opts.body) : {};
  const u = new URL(urlPath, 'http://local');
  const p = u.pathname;
  const uid = () => Math.random().toString(36).slice(2, 10);

  if (method === 'GET' && p === '/api/info') {
    return { publicUrl: '', lanUrls: [], hospitalPhone: store.hospitalPhone };
  }
  if (method === 'PUT' && p === '/api/info') {
    if (body.hospitalPhone !== undefined) store.hospitalPhone = body.hospitalPhone;
    saveStaticDb(store);
    return { hospitalPhone: store.hospitalPhone };
  }
  if (method === 'GET' && p === '/api/doctors') {
    return {
      doctors: store.doctors.map((d) => ({
        ...d,
        bookedSlots: store.appointments.filter((a) => a.doctorId === d.id && a.status !== 'skipped').map((a) => a.slot)
      }))
    };
  }
  if (method === 'POST' && p === '/api/doctors') {
    const doc = { id: 'doc_' + uid(), name: body.name, specialty: body.specialty, whatsapp: body.whatsapp || '', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: body.sitting !== false };
    store.doctors.push(doc);
    saveStaticDb(store);
    return { doctor: doc };
  }
  if (method === 'POST' && p === '/api/doctors/seed-all') {
    const extras = [
      ...STATIC_DEFAULT_DOCTORS,
      { id: 'doc_eye', name: 'Dr. Verma', specialty: 'Ophthalmologist (Eye)', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
      { id: 'doc_dent', name: 'Dr. Kulkarni', specialty: 'Dentist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
      { id: 'doc_psych', name: 'Dr. Menon', specialty: 'Psychiatrist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
      { id: 'doc_physio', name: 'Dr. Patel', specialty: 'Physiotherapist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true }
    ];
    for (const item of extras) {
      if (!store.doctors.some((d) => d.specialty === item.specialty)) store.doctors.push({ ...item });
    }
    saveStaticDb(store);
    return localStaticApi('/api/doctors');
  }
  const sitM = p.match(/^\/api\/doctors\/([^/]+)\/sitting$/);
  if (method === 'PUT' && sitM) {
    const doc = store.doctors.find((d) => d.id === decodeURIComponent(sitM[1]));
    if (!doc) throw new Error('Doctor not found.');
    if (body.startTime) doc.startTime = body.startTime;
    if (body.endTime) doc.endTime = body.endTime;
    if (body.slotMin) doc.slotMin = Number(body.slotMin);
    const slots = buildSlots(doc.startTime, doc.endTime, doc.slotMin);
    const waiting = store.appointments.filter((a) => a.doctorId === doc.id && a.status === 'waiting').sort((a, b) => a.slot.localeCompare(b.slot));
    let syncedCount = 0;
    waiting.forEach((a, idx) => {
      const next = slots[idx]?.key;
      if (next && a.slot !== next) {
        a.slot = next;
        syncedCount += 1;
      }
      if (body.isLate) a.rescheduledLate = true;
    });
    saveStaticDb(store);
    return { doctor: doc, appointments: store.appointments.filter((a) => a.doctorId === doc.id), syncedCount };
  }
  const docM = p.match(/^\/api\/doctors\/([^/]+)$/);
  if (method === 'PUT' && docM) {
    const doc = store.doctors.find((d) => d.id === decodeURIComponent(docM[1]));
    if (!doc) throw new Error('Doctor not found.');
    Object.assign(doc, body);
    saveStaticDb(store);
    return { doctor: doc, syncedCount: 0 };
  }
  if (method === 'DELETE' && docM) {
    const id = decodeURIComponent(docM[1]);
    store.doctors = store.doctors.filter((d) => d.id !== id);
    store.appointments = store.appointments.filter((a) => a.doctorId !== id);
    saveStaticDb(store);
    return { ok: true };
  }
  const qM = p.match(/^\/api\/doctors\/([^/]+)\/queue$/);
  if (method === 'GET' && qM) {
    const id = decodeURIComponent(qM[1]);
    return { doctor: store.doctors.find((d) => d.id === id), appointments: store.appointments.filter((a) => a.doctorId === id).sort((a, b) => a.slot.localeCompare(b.slot)) };
  }
  if (method === 'GET' && p === '/api/appointments') {
    const did = u.searchParams.get('doctorId');
    return { appointments: store.appointments.filter((a) => !did || a.doctorId === did).sort((a, b) => a.slot.localeCompare(b.slot)) };
  }
  if (method === 'POST' && p === '/api/appointments') {
    const appt = { id: 'apt_' + uid(), doctorId: body.doctorId, slot: body.slot, patientName: body.patientName, whatsapp: body.whatsapp, reason: body.reason, status: 'waiting', media: [], createdAt: Date.now() };
    store.appointments.push(appt);
    saveStaticDb(store);
    return { appointment: appt };
  }
  const aptM = p.match(/^\/api\/appointments\/([^/]+)$/);
  if (method === 'GET' && aptM) {
    const appointment = store.appointments.find((a) => a.id === decodeURIComponent(aptM[1]));
    if (!appointment) throw new Error('Appointment not found.');
    return { appointment, doctor: store.doctors.find((d) => d.id === appointment.doctorId) || null };
  }
  if (method === 'PUT' && aptM) {
    const a = store.appointments.find((x) => x.id === decodeURIComponent(aptM[1]));
    if (!a) throw new Error('Appointment not found.');
    a.slot = body.slot || a.slot;
    if (body.isLate !== undefined) a.rescheduledLate = Boolean(body.isLate);
    saveStaticDb(store);
    return { appointment: a, doctor: store.doctors.find((d) => d.id === a.doctorId) || null };
  }
  if (method === 'DELETE' && aptM) {
    store.appointments = store.appointments.filter((x) => x.id !== decodeURIComponent(aptM[1]));
    saveStaticDb(store);
    return { ok: true };
  }
  throw new Error('Static offline mode: connect your live PeerClinic Server URL to sync across devices.');
}

async function api(url, opts = {}) {
  if (isGitHubPages && !backendBaseUrl) {
    return localStaticApi(url, opts);
  }
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (isHostAccess) headers['x-peerclinic-host'] = '1';
  if (activeDoctor) headers['x-peerclinic-doctor'] = '1';
  const target = backendBaseUrl ? `${backendBaseUrl}${url}` : url;
  const res = await fetch(target, { ...opts, headers });
  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('application/json')) {
    return localStaticApi(url, opts);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function setRtcStatus(text) {
  if ($('doc-rtc-status')) $('doc-rtc-status').textContent = text;
  if ($('pat-rtc-status')) $('pat-rtc-status').textContent = text;
}

// ---------------- WebSocket + Persistent WebRTC ----------------
function sendWs(payload) {
  const serialized = JSON.stringify(payload);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(serialized);
  } else {
    pendingWsQueue.push(serialized);
  }
}

function connectWs(registerPayload) {
  lastWsRegister = registerPayload;
  if (isGitHubPages && !backendBaseUrl) return;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'register', ...registerPayload }));
    return;
  }
  if (ws && ws.readyState === WebSocket.CONNECTING) return;

  const wsTargetUrl = backendBaseUrl
    ? `${backendBaseUrl.startsWith('https:') ? 'wss:' : 'ws:'}//${new URL(backendBaseUrl).host}/ws`
    : `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
  ws = new WebSocket(wsTargetUrl);
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'register', ...lastWsRegister }));
    while (pendingWsQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
      ws.send(pendingWsQueue.shift());
    }
    clearInterval(wsHeartbeat);
    wsHeartbeat = setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 20000);
  };
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'pong') return;
    handleWsEvent(msg);
  };
  ws.onclose = () => {
    clearInterval(wsHeartbeat);
    setTimeout(() => {
      if (lastWsRegister) connectWs(lastWsRegister);
    }, 2000);
  };
}

function syncLocalMediaButtons() {
  const hasAudio = Boolean(localStream?.getAudioTracks().length);
  const hasVideo = Boolean(localStream?.getVideoTracks().length);
  for (const btnId of ['doc-mute-btn', 'pat-mute-btn']) {
    const b = $(btnId);
    if (b) {
      b.hidden = !hasAudio;
      b.textContent = micMuted ? '🎙 Unmute Mic' : '🎙 Mute Mic';
    }
  }
  for (const btnId of ['doc-cam-toggle-btn', 'pat-cam-toggle-btn']) {
    const b = $(btnId);
    if (b) {
      b.hidden = !hasVideo;
      b.textContent = camVideoMuted ? '📹 Turn Video On' : '📹 Video On';
    }
  }
}

function closePeerConnection(stopCamera = false) {
  clearTimeout(iceRestartTimer);
  pendingIceCandidates = [];
  pendingOffer = false;
  pendingOfferIceRestart = false;
  if (pc) {
    pc.oniceconnectionstatechange = null;
    pc.onconnectionstatechange = null;
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.close();
    pc = null;
  }
  makingOffer = false;
  setRtcStatus('Idle');
  $('doc-remote-video').srcObject = null;
  $('pat-remote-video').srcObject = null;
  $('doc-video-msg').hidden = false;
  $('pat-video-msg').hidden = false;
  if ($('doc-sound-btn')) $('doc-sound-btn').hidden = true;
  if ($('pat-sound-btn')) $('pat-sound-btn').hidden = true;

  if (stopCamera && localStream) {
    for (const t of localStream.getTracks()) t.stop();
    localStream = null;
    micMuted = false;
    camVideoMuted = false;
    $('doc-local-video').srcObject = null;
    $('pat-local-video').srcObject = null;
    if ($('pat-wait-preview')) $('pat-wait-preview').srcObject = null;
    syncLocalMediaButtons();
  }
}

function attachLocalTracksToPc() {
  if (!pc || !localStream) return;
  for (const track of localStream.getTracks()) {
    const transceiver = pc.getTransceivers().find(
      (tr) => tr.sender?.track?.kind === track.kind || tr.receiver?.track?.kind === track.kind
    );
    if (transceiver?.sender) {
      transceiver.direction = 'sendrecv';
      if (transceiver.sender.track !== track) {
        transceiver.sender.replaceTrack(track).catch(() => {});
      }
    } else {
      pc.addTrack(track, localStream);
    }
  }
}

function isPcHealthy() {
  if (!pc) return false;
  const st = pc.iceConnectionState;
  return st === 'connected' || st === 'completed' || st === 'checking';
}

async function flushPendingIceCandidates() {
  if (!pc || !pc.remoteDescription) return;
  const list = pendingIceCandidates;
  pendingIceCandidates = [];
  for (const cand of list) {
    await pc.addIceCandidate(cand).catch(() => {});
  }
}

async function ensureRemotePlayback(targetVideo, isDoc) {
  const soundBtn = $(isDoc ? 'doc-sound-btn' : 'pat-sound-btn');
  if (!targetVideo || !targetVideo.srcObject) return;
  targetVideo.volume = 1;
  try {
    targetVideo.muted = false;
    await targetVideo.play();
    if (soundBtn) {
      soundBtn.hidden = false;
      soundBtn.textContent = '🔊 Sound On';
      soundBtn.className = 'btn btn-ghost btn-sm';
    }
  } catch {
    // Browser blocked unmuted autoplay before gesture: keep video playing muted and surface sound unlock button
    targetVideo.muted = true;
    await targetVideo.play().catch(() => {});
    if (soundBtn) {
      soundBtn.hidden = false;
      soundBtn.textContent = '🔊 Tap to Enable Sound';
      soundBtn.className = 'btn btn-warning btn-sm';
    }
    toast('Tap "🔊 Tap to Enable Sound" to hear audio!');
  }
}

function updateConnectedStatusText(targetVideo) {
  const stream = targetVideo?.srcObject;
  const hasVid = stream instanceof MediaStream && stream.getVideoTracks().length > 0;
  const hasAud = stream instanceof MediaStream && stream.getAudioTracks().length > 0;
  if (hasVid && hasAud) setRtcStatus('Video & Audio Connected');
  else if (hasVid) setRtcStatus('Video Connected');
  else if (hasAud) setRtcStatus('Audio Connected');
  else setRtcStatus('Connected');
}

function createPeerConnection(doctorId, appointmentId, isOfferer) {
  closePeerConnection(false);
  pc = new RTCPeerConnection({
    iceCandidatePoolSize: 4,
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' }
    ]
  });

  if (localStream) {
    for (const track of localStream.getTracks()) {
      pc.addTrack(track, localStream);
    }
  }

  // Always negotiate both audio & video when offering, even if camera is busy/audio-only or not opened yet
  if (isOfferer) {
    if (!localStream || localStream.getAudioTracks().length === 0) {
      pc.addTransceiver('audio', { direction: 'sendrecv' });
    }
    if (!localStream || localStream.getVideoTracks().length === 0) {
      pc.addTransceiver('video', { direction: 'sendrecv' });
    }
  }

  pc.ontrack = (e) => {
    const isDoc = Boolean(activeDoctor);
    const targetVideo = $(isDoc ? 'doc-remote-video' : 'pat-remote-video');
    const targetMsg = $(isDoc ? 'doc-video-msg' : 'pat-video-msg');

    if (e.streams && e.streams[0]) {
      if (targetVideo.srcObject !== e.streams[0]) {
        targetVideo.srcObject = e.streams[0];
      }
    } else {
      const stream = targetVideo.srcObject instanceof MediaStream ? targetVideo.srcObject : new MediaStream();
      if (!stream.getTracks().some((t) => t.id === e.track.id)) {
        stream.addTrack(e.track);
      }
      if (targetVideo.srcObject !== stream) {
        targetVideo.srcObject = stream;
      }
    }

    targetMsg.hidden = true;
    ensureRemotePlayback(targetVideo, isDoc);
    updateConnectedStatusText(targetVideo);
  };

  const handleStateChange = () => {
    if (!pc) return;
    const ice = pc.iceConnectionState;
    const conn = pc.connectionState;
    if (ice === 'connected' || ice === 'completed' || conn === 'connected') {
      clearTimeout(iceRestartTimer);
      const targetVideo = $(activeDoctor ? 'doc-remote-video' : 'pat-remote-video');
      updateConnectedStatusText(targetVideo);
    } else if (ice === 'checking' || conn === 'connecting') {
      setRtcStatus('Connecting video & audio…');
    } else if (ice === 'disconnected' || ice === 'failed' || conn === 'failed') {
      setRtcStatus('Reconnecting video…');
      clearTimeout(iceRestartTimer);
      iceRestartTimer = setTimeout(() => {
        if (!pc) return;
        if (activeDoctor && activeConsultApptId) {
          doctorSendOffer(activeDoctor.id, activeConsultApptId, true);
        } else if (myAppointment && myAppointment.status === 'active') {
          sendWs({ type: 'renegotiate-request', doctorId: myAppointment.doctorId, appointmentId: myAppointment.id });
        }
      }, 2000);
    }
  };
  pc.oniceconnectionstatechange = handleStateChange;
  pc.onconnectionstatechange = handleStateChange;

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      sendWs({
        type: 'rtc-signal',
        doctorId,
        appointmentId,
        signal: { kind: 'ice', candidate: e.candidate }
      });
    }
  };

  return pc;
}

async function doctorSendOffer(doctorId, appointmentId, iceRestart = false) {
  if (!activeDoctor || !doctorId || !appointmentId) return;
  if (makingOffer || (pc && pc.signalingState !== 'stable')) {
    pendingOffer = true;
    pendingOfferIceRestart = pendingOfferIceRestart || iceRestart;
    return;
  }
  try {
    makingOffer = true;
    if (!pc) createPeerConnection(doctorId, appointmentId, true);
    attachLocalTracksToPc();
    const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
    await pc.setLocalDescription(offer);
    sendWs({
      type: 'rtc-signal',
      doctorId,
      appointmentId,
      signal: { kind: 'offer', sdp: pc.localDescription }
    });
    setRtcStatus('Connecting audio & video…');
  } catch {
    // Ignore transient closed PC errors
  } finally {
    makingOffer = false;
  }
}

async function handleWsEvent(msg) {
  if (msg.type === 'doctors-updated') {
    doctors = msg.doctors || [];
    renderPatientView();
    if (isHostAccess) renderHostDashboard();
  }

  if (msg.type === 'queue-updated' && activeDoctor && msg.doctor?.id === activeDoctor.id) {
    activeDoctor = msg.doctor;
    doctorQueue = msg.appointments || [];
    renderDoctorConsole();
  }

  if (msg.type === 'appointment-updated' && myAppointment && msg.appointment?.id === myAppointment.id) {
    myAppointment = msg.appointment;
    if (msg.doctor) {
      const idx = doctors.findIndex((d) => d.id === msg.doctor.id);
      if (idx >= 0) doctors[idx] = { ...doctors[idx], ...msg.doctor };
    }
    if (msg.message) {
      myQueueNotice = msg.message;
      toast(`🕒 ${msg.message}`);
    }
    renderPatientView();
  }

  if (msg.type === 'schedule-notify' && myAppointment && msg.appointmentId === myAppointment.id) {
    myQueueNotice = msg.message;
    if (msg.clinicStarted) {
      playNotificationChime();
      toast(`🔔 ${msg.message}`);
      showBrowserNotification('PeerClinic Schedule Alert', msg.message);
    }
    renderPatientView();
  }

  if (msg.type === 'media-shared') {
    if (myAppointment && msg.appointmentId === myAppointment.id) {
      myAppointment.media = myAppointment.media || [];
      if (!myAppointment.media.some((m) => m.id === msg.item.id)) {
        myAppointment.media.push(msg.item);
      }
      toast(`📎 New ${msg.item.kind} shared by ${msg.item.senderName}`);
      renderPatientView();
    }
    if (activeDoctor) {
      const target = doctorQueue.find((a) => a.id === msg.appointmentId);
      if (target) {
        target.media = target.media || [];
        if (!target.media.some((m) => m.id === msg.item.id)) {
          target.media.push(msg.item);
        }
        toast(`📎 ${msg.item.senderName} shared a ${msg.item.kind}`);
        renderDoctorConsole();
      }
    }
  }

  if (msg.type === 'patient-ready' && activeDoctor && msg.appointmentId === activeConsultApptId) {
    if (!isPcHealthy()) {
      createPeerConnection(activeDoctor.id, activeConsultApptId, true);
    }
    await doctorSendOffer(activeDoctor.id, activeConsultApptId);
  }

  if (msg.type === 'renegotiate-request' && activeDoctor && msg.appointmentId === activeConsultApptId) {
    await doctorSendOffer(activeDoctor.id, activeConsultApptId, true);
  }

  if (msg.type === 'call-start') {
    chat = [];
    if (activeDoctor && msg.appointment.doctorId === activeDoctor.id) {
      const sameCall = activeConsultApptId === msg.appointment.id && isPcHealthy();
      activeConsultApptId = msg.appointment.id;
      if (!sameCall) {
        createPeerConnection(activeDoctor.id, activeConsultApptId, true);
        await doctorSendOffer(activeDoctor.id, activeConsultApptId);
      }
      renderDoctorConsole();
    } else if (myAppointment && msg.appointment.id === myAppointment.id) {
      myAppointment = msg.appointment;
      playNotificationChime();
      toast(`🩺 ${msg.doctor?.name || 'Doctor'} is calling you now!`);
      showBrowserNotification('Doctor Ready', `${msg.doctor?.name || 'Doctor'} started your video call.`);
      renderPatientView();
      if (localStream) {
        $('pat-local-video').srcObject = localStream;
        $('pat-local-video').play().catch(() => {});
        syncLocalMediaButtons();
        sendWs({ type: 'patient-ready', doctorId: myAppointment.doctorId, appointmentId: myAppointment.id });
      } else {
        await startCamera($('pat-local-video'), $('pat-mute-btn'), $('pat-video-msg'), myAppointment.doctorId, myAppointment.id);
      }
    }
  }

  if (msg.type === 'call-paused' && myAppointment && msg.appointmentId === myAppointment.id) {
    closePeerConnection(false);
    setRtcStatus('Doctor stepped away');
    $('pat-video-msg').hidden = false;
    $('pat-video-msg').textContent = '⏸ Doctor stepped out temporarily. Please stay here — video will reconnect when they rejoin.';
    toast('Doctor stepped away — waiting to rejoin.');
  }

  if (msg.type === 'call-end' && myAppointment && msg.appointmentId === myAppointment.id) {
    myAppointment.status = msg.outcome;
    closePeerConnection(true);
    toast(msg.outcome === 'skipped' ? 'Appointment skipped by doctor.' : 'Consultation completed.');
    renderPatientView();
  }

  if (msg.type === 'rtc-signal') {
    const sig = msg.signal;
    const isDoc = Boolean(activeDoctor);
    if (!pc && !isDoc && myAppointment?.status === 'active') {
      createPeerConnection(myAppointment.doctorId, myAppointment.id, false);
    }
    if (!pc) return;

    if (sig.kind === 'offer') {
      if (pc.signalingState !== 'stable') {
        await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
      }
      await pc.setRemoteDescription(sig.sdp);
      await flushPendingIceCandidates();
      attachLocalTracksToPc();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendWs({
        type: 'rtc-signal',
        doctorId: msg.doctorId,
        appointmentId: msg.appointmentId,
        signal: { kind: 'answer', sdp: pc.localDescription }
      });
    } else if (sig.kind === 'answer') {
      if (pc.signalingState === 'have-local-offer') {
        await pc.setRemoteDescription(sig.sdp);
        await flushPendingIceCandidates();
        if (pendingOffer && activeDoctor && activeConsultApptId) {
          const restart = pendingOfferIceRestart;
          pendingOffer = false;
          pendingOfferIceRestart = false;
          await doctorSendOffer(activeDoctor.id, activeConsultApptId, restart);
        }
      }
    } else if (sig.kind === 'ice' && sig.candidate) {
      if (pc.remoteDescription) {
        await pc.addIceCandidate(sig.candidate).catch(() => {});
      } else {
        pendingIceCandidates.push(sig.candidate);
      }
    }
  }

  if (msg.type === 'chat') {
    chat.push({ from: msg.from, text: msg.text });
    renderChat(activeDoctor ? $('doc-chat') : $('pat-chat'));
  }
}

async function startCamera(videoEl, muteBtn, msgEl, doctorId, appointmentId) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const reason = window.isSecureContext
      ? 'Browser does not support camera/microphone access.'
      : 'Camera & Mic require HTTPS (open the public https:// link) or localhost.';
    if (msgEl) msgEl.textContent = reason;
    toast(reason);
    return;
  }

  try {
    if (!localStream) {
      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      } catch {
        try {
          localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        } catch {
          localStream = await navigator.mediaDevices.getUserMedia({
            video: false,
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          });
          toast('Camera busy or unavailable — opened microphone audio!');
        }
      }
      for (const t of localStream.getAudioTracks()) t.enabled = !micMuted;
      for (const t of localStream.getVideoTracks()) t.enabled = !camVideoMuted;
    }

    if (videoEl) {
      videoEl.srcObject = localStream;
      videoEl.play().catch(() => {});
    }
    syncLocalMediaButtons();
    if (msgEl) {
      msgEl.textContent = localStream.getVideoTracks().length
        ? 'Camera & mic active.'
        : 'Microphone audio active (camera off/busy).';
    }

    if (doctorId && appointmentId) {
      if (activeDoctor) {
        await doctorSendOffer(doctorId, appointmentId);
      } else if (myAppointment?.status === 'active') {
        attachLocalTracksToPc();
        sendWs({ type: 'renegotiate-request', doctorId, appointmentId });
      }
    }
  } catch {
    if (msgEl) msgEl.textContent = 'Allow Camera & Mic permission, then click "📷 Camera & Mic".';
    toast('Allow camera & microphone permission in browser.');
  }
}

// ---------------- Photo & Video Sharing Helper ----------------
function uploadMediaFile(file, appointmentId, senderRole, senderName) {
  if (!file || !appointmentId) return;
  if (file.size > 15 * 1024 * 1024) {
    toast('File too large (max 15 MB).');
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      await api(`/api/appointments/${encodeURIComponent(appointmentId)}/media`, {
        method: 'POST',
        body: JSON.stringify({
          senderRole,
          senderName,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataBase64: reader.result
        })
      });
      toast(`Uploaded ${file.name}!`);
    } catch (err) {
      toast(err.message);
    }
  };
  reader.readAsDataURL(file);
}

function renderMediaGallery(ul, mediaList = []) {
  if (!ul) return;
  if (!mediaList || mediaList.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No photos or videos shared yet.';
    ul.replaceChildren(empty);
    return;
  }

  ul.replaceChildren(...mediaList.map((item) => {
    const li = document.createElement('li');
    li.className = 'media-card';

    if (item.kind === 'video') {
      const vid = document.createElement('video');
      vid.src = item.url;
      vid.controls = true;
      vid.playsInline = true;
      li.appendChild(vid);
    } else {
      const link = document.createElement('a');
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener';
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = item.fileName;
      link.appendChild(img);
      li.appendChild(link);
    }

    const cap = document.createElement('div');
    cap.className = 'media-caption';
    cap.textContent = `${item.senderRole === 'doctor' ? '👩‍⚕️' : '🧑‍⚕️'} ${item.senderName}: ${item.fileName}`;
    li.appendChild(cap);
    return li;
  }));
}

// ---------------- Rendering ----------------
function renderPatientView() {
  const waiting = myAppointment && myAppointment.status === 'waiting';
  const inCall = myAppointment && myAppointment.status === 'active';
  const done = myAppointment && (myAppointment.status === 'done' || myAppointment.status === 'skipped');

  $('pat-public-info').hidden = Boolean(myAppointment);
  $('pat-waiting').hidden = !waiting;
  $('pat-call').hidden = !inCall;
  $('pat-done').hidden = !done;

  if (!myAppointment) {
    const phoneDigits = String(serverInfo.hospitalPhone || '').replace(/\D/g, '');
    $('call-hospital-link').href = serverInfo.hospitalPhone ? `tel:${serverInfo.hospitalPhone.replace(/\s+/g, '')}` : '#';
    $('wa-hospital-link').href = phoneDigits.length >= 10
      ? `https://wa.me/${phoneDigits.length === 10 ? '91' + phoneDigits : phoneDigits}?text=${encodeURIComponent('Hello, I would like to book an appointment at PeerClinic.')}`
      : '#';

    const sittingDoctors = doctors.filter((d) => d.sitting !== false);
    const filter = $('specialty-filter');
    const prev = filter.value || 'ALL';
    const specs = ['ALL', ...new Set(sittingDoctors.map((d) => d.specialty))];
    filter.replaceChildren(...specs.map((sp) => {
      const o = document.createElement('option');
      o.value = sp;
      o.textContent = sp === 'ALL' ? 'All Specialties' : sp;
      return o;
    }));
    filter.value = specs.includes(prev) ? prev : 'ALL';

    const visible = sittingDoctors.filter((d) => filter.value === 'ALL' || d.specialty === filter.value);
    $('doctors-grid').replaceChildren(...visible.map((doc) => {
      const li = document.createElement('li');
      li.className = 'doctor-card';
      const sp = document.createElement('span');
      sp.className = 'badge';
      sp.textContent = doc.specialty;
      const name = document.createElement('h3');
      name.textContent = doc.name;
      const hrs = document.createElement('p');
      hrs.className = 'muted';
      hrs.textContent = `Sits From: ${formatTime(toMinutes(doc.startTime))} – ${formatTime(toMinutes(doc.endTime))}`;
      const openSlots = buildSlots(doc.startTime, doc.endTime, doc.slotMin)
        .filter((s) => !(doc.bookedSlots || []).includes(s.key));
      const avail = document.createElement('p');
      avail.className = 'muted';
      avail.textContent = openSlots.length
        ? `Next Slot: ${openSlots[0].label} (${openSlots.length} open today)`
        : 'All slots booked today';
      li.append(sp, name, hrs, avail);
      return li;
    }));
  } else if (waiting) {
    const doc = doctors.find((d) => d.id === myAppointment.doctorId);
    const sitRange = doc ? ` (Doctor sits ${formatTime(toMinutes(doc.startTime))} – ${formatTime(toMinutes(doc.endTime))})` : '';
    $('pat-wait-details').textContent = `${myAppointment.patientName}, your synced appointment with ${doc?.name || 'Doctor'} (${doc?.specialty || ''}) is at ${formatTime(toMinutes(myAppointment.slot))}${sitRange}.`;
    $('pat-notify-banner').hidden = !myQueueNotice;
    if (myQueueNotice) $('pat-notify-text').textContent = `🔔 ${myQueueNotice}`;
    if (localStream) {
      $('pat-wait-preview').srcObject = localStream;
      $('pat-wait-preview').play().catch(() => {});
      $('pat-wait-cam-msg').hidden = true;
    }
    renderMediaGallery($('pat-wait-media-gallery'), myAppointment.media);
  } else if (inCall) {
    const doc = doctors.find((d) => d.id === myAppointment.doctorId);
    $('pat-call-doc').textContent = doc?.name || 'Doctor';
    if (localStream) {
      $('pat-local-video').srcObject = localStream;
      $('pat-local-video').play().catch(() => {});
      syncLocalMediaButtons();
    }
    renderChat($('pat-chat'));
    renderMediaGallery($('pat-call-media-gallery'), myAppointment.media);
  } else if (done) {
    $('pat-done-title').textContent = myAppointment.status === 'skipped' ? '⏭ Appointment Skipped' : '✅ Consultation Completed';
    $('pat-done-msg').textContent = myAppointment.status === 'skipped'
      ? 'The doctor moved to the next patient.'
      : 'Thank you for visiting PeerClinic!';
    renderMediaGallery($('pat-done-media-gallery'), myAppointment.media);
  }
}

function renderHostDashboard() {
  $('hospital-phone-input').value = serverInfo.hospitalPhone || '';

  const sitting = doctors.filter((d) => d.sitting !== false);
  const schedDocEl = $('sched-doctor');
  const prevDocId = schedDocEl.value;
  schedDocEl.replaceChildren(...sitting.map((d) => {
    const o = document.createElement('option');
    o.value = d.id;
    o.textContent = `${d.name} — ${d.specialty} (${formatTime(toMinutes(d.startTime))}–${formatTime(toMinutes(d.endTime))})`;
    return o;
  }));
  if (sitting.some((d) => d.id === prevDocId)) schedDocEl.value = prevDocId;
  renderScheduleSlotsForSelectedDoc();

  $('doc-roster-list').replaceChildren(...doctors.map((doc) => {
    const li = document.createElement('li');
    const isSitting = doc.sitting !== false;
    if (isSitting) li.classList.add('is-active');

    const left = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${isSitting ? '🟢' : '🔴'} ${doc.name} (${doc.specialty})`;
    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.textContent = `${isSitting ? 'Sitting Today' : 'Off Duty'} • ${formatTime(toMinutes(doc.startTime))} – ${formatTime(toMinutes(doc.endTime))} • ${doc.bookedSlots.length} scheduled`;
    left.append(title, sub);

    const btns = document.createElement('div');
    btns.className = 'btn-group';

    const toggleSit = document.createElement('button');
    toggleSit.type = 'button';
    toggleSit.className = isSitting ? 'btn btn-warning btn-sm' : 'btn btn-success btn-sm';
    toggleSit.textContent = isSitting ? 'Set Off Duty' : 'Set Sitting';
    toggleSit.onclick = async () => {
      await api(`/api/doctors/${encodeURIComponent(doc.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ sitting: !isSitting })
      });
      await loadDoctors();
    };

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn btn-ghost btn-sm';
    edit.textContent = '✏️ Edit';
    edit.onclick = () => loadDoctorIntoEditor(doc);

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn btn-teal btn-sm';
    open.textContent = 'Open Doctor Portal';
    open.onclick = () => openDoctorConsole(doc.id);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-danger btn-sm';
    del.textContent = 'Delete';
    del.onclick = async () => {
      await api(`/api/doctors/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      await loadDoctors();
    };

    btns.append(toggleSit, edit, open, del);
    li.append(left, btns);
    return li;
  }));
}

function renderScheduleSlotsForSelectedDoc() {
  const docId = $('sched-doctor').value;
  const doc = doctors.find((d) => d.id === docId);
  const slotSelect = $('sched-slot');
  const hint = $('sched-sync-hint');
  if (!doc) {
    slotSelect.replaceChildren();
    populateClinicHourSelect($('sched-sit-start'), 0, 23 * 60 + 30, '00:00');
    populateClinicHourSelect($('sched-sit-end'), 30, 24 * 60, '24:00');
    if (hint) hint.textContent = '';
    renderHostScheduledList(null);
    return;
  }
  populateClinicHourSelect($('sched-sit-start'), 0, 23 * 60 + 30, doc.startTime);
  populateClinicHourSelect($('sched-sit-end'), 30, 24 * 60, doc.endTime);
  if ($('sched-slot-min')) $('sched-slot-min').value = String(doc.slotMin || 30);

  const taken = new Set(doc.bookedSlots || []);
  const free = buildSlots(doc.startTime, doc.endTime, doc.slotMin).filter((s) => !taken.has(s.key));
  slotSelect.replaceChildren(...free.map((s, idx) => {
    const o = document.createElement('option');
    o.value = s.key;
    o.textContent = idx === 0 ? `${s.label} (Next open)` : s.label;
    return o;
  }));
  if (hint) {
    hint.textContent = `Synced to ${doc.name}'s daily sitting window: ${formatTime(toMinutes(doc.startTime))} – ${formatTime(toMinutes(doc.endTime))} (${doc.slotMin} min slots).`;
  }
  renderHostScheduledList(doc);
}

function buildPatientJoinLink(apptId) {
  const u = new URL(getBestBaseUrl());
  u.searchParams.set('appointment', apptId);
  return u.toString();
}

async function renderHostScheduledList(doc) {
  const ul = $('host-scheduled-list');
  const badge = $('host-sched-doctor-label');
  if (!ul) return;
  if (!doc) {
    if (badge) badge.textContent = 'No doctor selected';
    ul.replaceChildren();
    return;
  }
  if (badge) badge.textContent = `${doc.name} (${formatTime(toMinutes(doc.startTime))} – ${formatTime(toMinutes(doc.endTime))})`;

  try {
    const res = await api(`/api/appointments?doctorId=${encodeURIComponent(doc.id)}`);
    const appts = res.appointments || [];
    if (appts.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'muted';
      empty.textContent = `No appointments scheduled yet for ${doc.name}.`;
      ul.replaceChildren(empty);
      return;
    }

    ul.replaceChildren(...appts.map((a) => {
      const li = document.createElement('li');
      if (a.status === 'active') li.classList.add('is-active');

      const left = document.createElement('div');
      const title = document.createElement('strong');
      const lateBadge = a.rescheduledLate ? ' ⏰ [Late/Rescheduled]' : '';
      title.textContent = `${formatTime(toMinutes(a.slot))} — ${a.patientName} [${a.status.toUpperCase()}]${lateBadge}`;
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.textContent = `📞 ${a.whatsapp} • ${a.reason}`;
      left.append(title, sub);

      const controls = document.createElement('div');
      controls.className = 'btn-group';

      if (a.status === 'waiting' || a.status === 'active') {
        const timeInput = document.createElement('input');
        timeInput.type = 'time';
        timeInput.value = a.slot;
        timeInput.style.width = '118px';

        const saveTimeBtn = document.createElement('button');
        saveTimeBtn.type = 'button';
        saveTimeBtn.className = 'btn btn-primary btn-sm';
        saveTimeBtn.textContent = '⏰ Set Time';
        saveTimeBtn.onclick = async () => {
          if (!timeInput.value) return;
          await api(`/api/appointments/${encodeURIComponent(a.id)}`, {
            method: 'PUT',
            body: JSON.stringify({ slot: timeInput.value, isLate: true })
          });
          toast(`Updated ${a.patientName} to ${formatTime(toMinutes(timeInput.value))}!`);
          await loadDoctors();
        };

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-teal btn-sm';
        copyBtn.textContent = '🔗 Copy Link';
        copyBtn.onclick = async () => {
          await loadServerInfo();
          const link = buildPatientJoinLink(a.id);
          await navigator.clipboard.writeText(link).catch(() => {});
          toast(`Copied link for ${a.patientName} (${formatTime(toMinutes(a.slot))})`);
        };

        const waBtn = document.createElement('a');
        waBtn.className = 'btn btn-success btn-sm';
        waBtn.target = '_blank';
        waBtn.rel = 'noopener';
        waBtn.textContent = '💬 Send Link';
        const phoneDigits = String(a.whatsapp || '').replace(/\D/g, '');
        const waTo = phoneDigits.length === 10 ? `91${phoneDigits}` : phoneDigits;
        const msg = `Hello ${a.patientName}, ${doc.name} is sitting at ${formatTime(toMinutes(a.slot))}. Join your PeerClinic appointment directly here: ${buildPatientJoinLink(a.id)}`;
        waBtn.href = waTo.length >= 10
          ? `https://wa.me/${waTo}?text=${encodeURIComponent(msg)}`
          : '#';

        controls.append(timeInput, saveTimeBtn, copyBtn, waBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger btn-sm';
      delBtn.textContent = 'Remove';
      delBtn.onclick = async () => {
        await api(`/api/appointments/${encodeURIComponent(a.id)}`, { method: 'DELETE' });
        await loadDoctors();
      };
      controls.append(delBtn);

      li.append(left, controls);
      return li;
    }));
  } catch {
    ul.replaceChildren();
  }
}

function loadDoctorIntoEditor(doc) {
  $('edit-doc-id').value = doc ? doc.id : '';
  $('doc-form-heading').textContent = doc ? `✏️ Edit Doctor (${doc.name})` : '➕ Add / Edit Doctor';
  $('save-doc-btn').textContent = doc ? 'Update Doctor' : 'Save Doctor';
  $('cancel-doc-edit-btn').hidden = !doc;

  if (!doc) {
    $('add-doc-form').reset();
    $('doc-sitting').checked = true;
    $('doc-custom-spec').hidden = true;
    return;
  }

  $('doc-name').value = doc.name;
  $('doc-whatsapp').value = doc.whatsapp || '';
  $('doc-sitting').checked = doc.sitting !== false;

  const opts = Array.from($('doc-specialty').options).map((o) => o.value);
  if (opts.includes(doc.specialty)) {
    $('doc-specialty').value = doc.specialty;
    $('doc-custom-spec').hidden = true;
  } else {
    $('doc-specialty').value = 'Custom';
    $('doc-custom-spec').hidden = false;
    $('doc-custom-spec').value = doc.specialty;
  }
}

function renderDoctorConsole() {
  if (!activeDoctor) return;
  $('con-spec').textContent = activeDoctor.specialty;
  $('con-title').textContent = `${activeDoctor.name} — Scheduled Calls`;
  $('con-hours').textContent = `Sitting Hours: ${formatTime(toMinutes(activeDoctor.startTime))} – ${formatTime(toMinutes(activeDoctor.endTime))} (${activeDoctor.slotMin} min slots)`;
  if (document.activeElement !== $('con-start-time')) {
    populateClinicHourSelect($('con-start-time'), 0, 23 * 60 + 30, activeDoctor.startTime);
  }
  if (document.activeElement !== $('con-end-time')) {
    populateClinicHourSelect($('con-end-time'), 30, 24 * 60, activeDoctor.endTime);
  }
  $('doc-back-btn').hidden = isDoctorRoomAccess;

  const active = doctorQueue.find((a) => a.status === 'active');
  const upcoming = doctorQueue.filter((a) => a.status === 'waiting');
  const previous = doctorQueue.filter((a) => a.status === 'done' || a.status === 'skipped');
  activeConsultApptId = active?.id || null;

  $('doc-active-banner').hidden = !active;
  $('doc-no-active-msg').hidden = Boolean(active);
  if (active) {
    $('doc-active-info').textContent = `${formatTime(toMinutes(active.slot))} — ${active.patientName} (${active.reason})`;
  }
  $('call-next-btn').disabled = Boolean(active) || upcoming.length === 0;

  $('upcoming-count').textContent = String(upcoming.length);
  $('doc-upcoming-list').replaceChildren(...upcoming.map((a) => {
    const li = document.createElement('li');
    const info = document.createElement('div');
    const mediaTag = a.media?.length ? ` • 📎 ${a.media.length}` : '';
    info.textContent = `${formatTime(toMinutes(a.slot))} — ${a.patientName} (${a.reason})${mediaTag}`;

    const btns = document.createElement('div');
    btns.className = 'btn-group';
    const admit = document.createElement('button');
    admit.type = 'button';
    admit.className = 'btn btn-teal btn-sm';
    admit.textContent = '▶ Start';
    admit.onclick = () => triggerDoctorNext('call', a.id);

    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'btn btn-warning btn-sm';
    skip.textContent = '⏭ Skip';
    skip.onclick = () => triggerDoctorNext('skip', a.id);

    btns.append(admit, skip);
    li.append(info, btns);
    return li;
  }));

  $('previous-count').textContent = String(previous.length);
  $('doc-previous-list').replaceChildren(...previous.map((a) => {
    const li = document.createElement('li');
    const mediaTag = a.media?.length ? ` • 📎 ${a.media.length} file(s)` : '';
    li.textContent = `${formatTime(toMinutes(a.slot))} — ${a.patientName} [${a.status.toUpperCase()}]${mediaTag}`;
    return li;
  }));

  renderChat($('doc-chat'));
  renderMediaGallery($('doc-media-gallery'), active?.media || []);
}

function renderChat(ul) {
  ul.replaceChildren(...chat.map((m) => {
    const li = document.createElement('li');
    li.textContent = `${m.from}: ${m.text}`;
    return li;
  }));
}

function getBestBaseUrl() {
  if (serverInfo.publicUrl) return serverInfo.publicUrl;
  if (backendBaseUrl) return backendBaseUrl;
  if (isGitHubPages) return `${location.origin}${location.pathname.replace(/index\.html$/, '')}`;
  if (!isLocalHostBrowser) return location.origin;
  const wifi = serverInfo.lanUrls?.find((u) => /wi-?fi/i.test(u.name)) || serverInfo.lanUrls?.[0];
  return wifi ? wifi.url : location.origin;
}

function buildDoctorMeetingLink(doc) {
  const u = new URL(getBestBaseUrl());
  u.searchParams.set('doctor_room', doc.id);
  return u.toString();
}

async function openDoctorConsole(doctorId) {
  const data = await api(`/api/doctors/${encodeURIComponent(doctorId)}/queue`);
  activeDoctor = data.doctor;
  lastDoctorIdForRejoin = activeDoctor.id;
  doctorQueue = data.appointments;
  $('host-dashboard').hidden = true;
  $('doc-left-box').hidden = true;
  $('doc-console').hidden = false;
  connectWs({ role: 'doctor', doctorId: activeDoctor.id });
  renderDoctorConsole();

  await startCamera($('doc-local-video'), $('doc-mute-btn'), $('doc-video-msg'), activeDoctor.id, activeConsultApptId);
  if (activeConsultApptId && !pc) {
    setRtcStatus('Reconnecting to active patient…');
    await doctorSendOffer(activeDoctor.id, activeConsultApptId, true);
  }
}

async function triggerDoctorNext(action, appointmentId = null) {
  if (!activeDoctor) return;
  if (action !== 'call' || !appointmentId) closePeerConnection(false);
  const data = await api(`/api/doctors/${encodeURIComponent(activeDoctor.id)}/next`, {
    method: 'POST',
    body: JSON.stringify({ action, appointmentId })
  });
  doctorQueue = data.appointments;
  renderDoctorConsole();
}

async function attachPatientAppointment(appt) {
  myAppointment = appt;
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  connectWs({ role: 'patient', doctorId: myAppointment.doctorId, appointmentId: myAppointment.id });
  renderPatientView();
  if (myAppointment.status === 'waiting') {
    await startCamera($('pat-wait-preview'), null, $('pat-wait-cam-msg'), null, null);
    if (localStream) $('pat-wait-cam-msg').hidden = true;
  } else if (myAppointment.status === 'active') {
    await startCamera($('pat-local-video'), $('pat-mute-btn'), $('pat-video-msg'), myAppointment.doctorId, myAppointment.id);
  }
}

async function loadServerInfo() {
  try {
    serverInfo = await api('/api/info');
  } catch {
    serverInfo = { publicUrl: '', lanUrls: [], hospitalPhone: '' };
  }
}

async function loadDoctors() {
  const data = await api('/api/doctors');
  doctors = data.doctors || [];

  if (doctorRoomParam && !activeDoctor) {
    try {
      await openDoctorConsole(doctorRoomParam);
    } catch {
      toast('Doctor portal not found.');
    }
    return;
  }

  if (apptParam && !myAppointment) {
    try {
      const res = await api(`/api/appointments/${encodeURIComponent(apptParam)}`);
      await attachPatientAppointment(res.appointment);
      return;
    } catch {
      toast('Appointment not found.');
    }
  }

  // Auto check-in returning patient on same device
  const savedQuery = localStorage.getItem('peerclinic_patient_query');
  if (!isHostAccess && !isDoctorRoomAccess && !myAppointment && savedQuery) {
    try {
      const res = await api(`/api/patient/lookup?query=${encodeURIComponent(savedQuery)}`);
      await attachPatientAppointment(res.appointment);
      return;
    } catch {
      localStorage.removeItem('peerclinic_patient_query');
    }
  }

  renderPatientView();
  if (isHostAccess) renderHostDashboard();
}

// ---------------- Init & Event Wiring ----------------
const showHostSection = isHostAccess || isDoctorRoomAccess;
$('view-host').hidden = !showHostSection;
$('view-patient').hidden = showHostSection;
$('host-topbar-actions').hidden = !isHostAccess;
if ($('backend-connect-form')) {
  $('backend-connect-form').hidden = !(isGitHubPages && isHostAccess);
  $('backend-url-input').value = backendBaseUrl;
  $('backend-connect-form').onsubmit = async (e) => {
    e.preventDefault();
    backendBaseUrl = $('backend-url-input').value.trim().replace(/\/+$/, '');
    if (backendBaseUrl) {
      localStorage.setItem('peerclinic_backend_url', backendBaseUrl);
    } else {
      localStorage.removeItem('peerclinic_backend_url');
    }
    await loadServerInfo();
    await loadDoctors();
    toast(backendBaseUrl ? `Connected to live server: ${backendBaseUrl}` : 'Switched to offline GitHub Pages storage.');
  };
}
$('mode-badge').textContent = isDoctorRoomAccess
  ? 'Doctor Portal'
  : isHostAccess
    ? 'Host Control'
    : 'Patient Portal';

$('specialty-filter').onchange = renderPatientView;
$('sched-doctor').onchange = renderScheduleSlotsForSelectedDoc;

$('pat-lookup-form').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('pat-lookup-input').value.trim();
  if (!q) return;
  try {
    const res = await api(`/api/patient/lookup?query=${encodeURIComponent(q)}`);
    localStorage.setItem('peerclinic_patient_query', q);
    await attachPatientAppointment(res.appointment);
  } catch (err) {
    toast(err.message);
  }
};

$('pat-switch-btn').onclick = () => {
  localStorage.removeItem('peerclinic_patient_query');
  closePeerConnection(true);
  myAppointment = null;
  myQueueNotice = '';
  renderPatientView();
};
$('pat-done-back-btn').onclick = () => $('pat-switch-btn').click();

$('hospital-phone-form').onsubmit = async (e) => {
  e.preventDefault();
  const res = await api('/api/info', {
    method: 'PUT',
    body: JSON.stringify({ hospitalPhone: $('hospital-phone-input').value.trim() })
  });
  serverInfo.hospitalPhone = res.hospitalPhone;
  toast('Hospital contact saved!');
};

$('doc-specialty').onchange = () => {
  $('doc-custom-spec').hidden = $('doc-specialty').value !== 'Custom';
};

$('add-doc-form').onsubmit = async (e) => {
  e.preventDefault();
  const specialty = $('doc-specialty').value === 'Custom'
    ? $('doc-custom-spec').value.trim()
    : $('doc-specialty').value;
  const editId = $('edit-doc-id').value;
  const payload = {
    name: $('doc-name').value.trim(),
    whatsapp: $('doc-whatsapp').value.trim(),
    specialty,
    sitting: $('doc-sitting').checked
  };
  try {
    if (editId) {
      await api(`/api/doctors/${encodeURIComponent(editId)}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('Doctor updated!');
    } else {
      await api('/api/doctors', { method: 'POST', body: JSON.stringify(payload) });
      toast('Doctor added (24-hour schedule ready)!');
    }
    loadDoctorIntoEditor(null);
    await loadDoctors();
  } catch (err) {
    toast(err.message);
  }
};

async function hostApplySittingSchedule(isLate = false) {
  const doctorId = $('sched-doctor').value;
  if (!doctorId) return toast('Select a sitting doctor first.');
  const startTime = $('sched-sit-start').value;
  const endTime = $('sched-sit-end').value;
  const slotMin = Number($('sched-slot-min').value) || 30;
  if (toMinutes(endTime) <= toMinutes(startTime)) {
    return toast('Sitting "To" time must be after "From" time.');
  }
  try {
    const res = await api(`/api/doctors/${encodeURIComponent(doctorId)}/sitting`, {
      method: 'PUT',
      body: JSON.stringify({ startTime, endTime, slotMin, sitting: true, isLate })
    });
    await loadDoctors();
    toast(
      isLate
        ? `⏰ Late schedule shifted to ${formatTime(toMinutes(startTime))} — send updated links from Scheduled Patients below!`
        : `Daily schedule adjusted to ${formatTime(toMinutes(startTime))} – ${formatTime(toMinutes(endTime))} (${res.syncedCount} patient slot${res.syncedCount === 1 ? '' : 's'} synced)!`
    );
  } catch (err) {
    toast(err.message);
  }
}

$('sched-sync-sitting-btn').onclick = () => hostApplySittingSchedule(false);
$('sched-late-sync-btn').onclick = () => hostApplySittingSchedule(true);

$('cancel-doc-edit-btn').onclick = () => loadDoctorIntoEditor(null);

$('seed-all-btn').onclick = async () => {
  await api('/api/doctors/seed-all', { method: 'POST' });
  toast('Loaded all medical specialties!');
  await loadDoctors();
};

// Host ONLY creates the schedule — zero manual link sending!
$('host-schedule-form').onsubmit = async (e) => {
  e.preventDefault();
  const doctorId = $('sched-doctor').value;
  const slot = $('sched-slot').value;
  const patientName = $('sched-name').value.trim();
  const whatsapp = $('sched-wa').value.trim();
  const reason = $('sched-reason').value.trim();
  if (!doctorId || !slot) return toast('Select a sitting doctor and open time slot.');

  try {
    await api('/api/appointments', {
      method: 'POST',
      body: JSON.stringify({ doctorId, slot, patientName, whatsapp, reason })
    });
    $('sched-name').value = '';
    $('sched-wa').value = '';
    $('sched-reason').value = '';
    await loadDoctors();
    toast(`Scheduled ${patientName} at ${formatTime(toMinutes(slot))} — automatic notification active!`);
  } catch (err) {
    toast(err.message);
  }
};

$('copy-doc-link-btn').onclick = async () => {
  if (!activeDoctor) return;
  await loadServerInfo();
  const link = buildDoctorMeetingLink(activeDoctor);
  await navigator.clipboard.writeText(link).catch(() => {});
  toast(`Doctor portal link copied: ${link}`);
};

$('doc-leave-call-btn').onclick = () => {
  if (!activeDoctor) return;
  const docId = activeDoctor.id;
  const docName = activeDoctor.name;
  if (activeConsultApptId && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'call-paused', doctorId: docId, appointmentId: activeConsultApptId }));
  }
  closePeerConnection(true);
  lastDoctorIdForRejoin = docId;
  activeDoctor = null;
  $('doc-console').hidden = true;
  $('doc-left-box').hidden = false;
  $('doc-left-title').textContent = `🚪 ${docName} Left the Video Call`;
  $('doc-left-host-btn').hidden = !isHostAccess;
};

$('doc-rejoin-btn').onclick = () => {
  if (lastDoctorIdForRejoin) openDoctorConsole(lastDoctorIdForRejoin);
};

$('doc-left-copy-btn').onclick = async () => {
  const doc = doctors.find((d) => d.id === lastDoctorIdForRejoin);
  if (!doc) return;
  await loadServerInfo();
  const link = buildDoctorMeetingLink(doc);
  await navigator.clipboard.writeText(link).catch(() => {});
  toast(`Doctor portal link copied: ${link}`);
};

$('doc-left-host-btn').onclick = () => {
  $('doc-left-box').hidden = true;
  $('host-dashboard').hidden = false;
  loadDoctors();
};

$('doc-back-btn').onclick = () => {
  if (activeDoctor && activeConsultApptId && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'call-paused', doctorId: activeDoctor.id, appointmentId: activeConsultApptId }));
  }
  activeDoctor = null;
  closePeerConnection(true);
  $('host-dashboard').hidden = false;
  $('doc-console').hidden = true;
  $('doc-left-box').hidden = true;
  loadDoctors();
};

$('call-next-btn').onclick = () => triggerDoctorNext('call');
$('done-next-btn').onclick = () => triggerDoctorNext('done');
$('skip-next-btn').onclick = () => triggerDoctorNext('skip');

async function updateDoctorSittingAndSync(payload) {
  if (!activeDoctor) return;
  try {
    const data = await api(`/api/doctors/${encodeURIComponent(activeDoctor.id)}/sitting`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    activeDoctor = data.doctor;
    doctorQueue = data.appointments;
    renderDoctorConsole();
    toast(`Sitting time synced from ${formatTime(toMinutes(activeDoctor.startTime))} (${data.syncedCount} patient slot${data.syncedCount === 1 ? '' : 's'} updated)!`);
  } catch (err) {
    toast(err.message);
  }
}

$('doc-sitting-form').onsubmit = (e) => {
  e.preventDefault();
  updateDoctorSittingAndSync({
    startTime: $('con-start-time').value,
    endTime: $('con-end-time').value,
    sitting: true
  });
};

$('doc-sit-now-btn').onclick = () => {
  updateDoctorSittingAndSync({ sitNow: true });
};

const toggleDocChat = () => {
  const panel = $('doc-chat-panel');
  panel.hidden = !panel.hidden;
  if (!panel.hidden) $('doc-chat-input').focus();
};
$('doc-toggle-chat-btn').onclick = toggleDocChat;
$('doc-chat-btn-2').onclick = toggleDocChat;

$('pat-toggle-chat-btn').onclick = () => {
  const panel = $('pat-chat-panel');
  panel.hidden = !panel.hidden;
  if (!panel.hidden) $('pat-chat-input').focus();
};

$('doc-cam-btn').onclick = () => startCamera($('doc-local-video'), $('doc-mute-btn'), $('doc-video-msg'), activeDoctor?.id, activeConsultApptId);
$('pat-cam-btn').onclick = () => startCamera($('pat-local-video'), $('pat-mute-btn'), $('pat-video-msg'), myAppointment?.doctorId, myAppointment?.id);
$('pat-wait-cam-btn').onclick = async () => {
  await startCamera($('pat-wait-preview'), null, $('pat-wait-cam-msg'), null, null);
  if (localStream) $('pat-wait-cam-msg').hidden = true;
};

const toggleMute = () => {
  if (!localStream) return;
  micMuted = !micMuted;
  for (const t of localStream.getAudioTracks()) t.enabled = !micMuted;
  syncLocalMediaButtons();
};
$('doc-mute-btn').onclick = toggleMute;
$('pat-mute-btn').onclick = toggleMute;

const toggleCamVideo = () => {
  if (!localStream) return;
  camVideoMuted = !camVideoMuted;
  for (const t of localStream.getVideoTracks()) t.enabled = !camVideoMuted;
  syncLocalMediaButtons();
};
$('doc-cam-toggle-btn').onclick = toggleCamVideo;
$('pat-cam-toggle-btn').onclick = toggleCamVideo;

const toggleRemoteSound = async (videoId, btnId) => {
  const vid = $(videoId);
  const btn = $(btnId);
  if (!vid) return;
  if (vid.muted) {
    vid.muted = false;
    vid.volume = 1;
    await vid.play().catch(() => {});
    btn.textContent = '🔊 Sound On';
    btn.className = 'btn btn-ghost btn-sm';
  } else {
    vid.muted = true;
    btn.textContent = '🔇 Sound Muted';
    btn.className = 'btn btn-warning btn-sm';
  }
};
$('doc-sound-btn').onclick = () => toggleRemoteSound('doc-remote-video', 'doc-sound-btn');
$('pat-sound-btn').onclick = () => toggleRemoteSound('pat-remote-video', 'pat-sound-btn');
$('doc-remote-video').onclick = () => {
  if ($('doc-remote-video').muted) toggleRemoteSound('doc-remote-video', 'doc-sound-btn');
};
$('pat-remote-video').onclick = () => {
  if ($('pat-remote-video').muted) toggleRemoteSound('pat-remote-video', 'pat-sound-btn');
};

$('doc-media-input').onchange = (e) => {
  const file = e.target.files?.[0];
  if (!file || !activeConsultApptId || !activeDoctor) {
    toast('Start/admit a patient consultation before sharing files.');
    e.target.value = '';
    return;
  }
  uploadMediaFile(file, activeConsultApptId, 'doctor', activeDoctor.name);
  e.target.value = '';
};

const handlePatientMediaUpload = (e) => {
  const file = e.target.files?.[0];
  if (!file || !myAppointment) return;
  uploadMediaFile(file, myAppointment.id, 'patient', myAppointment.patientName);
  e.target.value = '';
};
$('pat-wait-media-input').onchange = handlePatientMediaUpload;
$('pat-call-media-input').onchange = handlePatientMediaUpload;

$('doc-chat-form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('doc-chat-input').value.trim();
  if (!text || !activeDoctor || !activeConsultApptId) return;
  chat.push({ from: activeDoctor.name, text });
  sendWs({
    type: 'chat',
    doctorId: activeDoctor.id,
    appointmentId: activeConsultApptId,
    from: activeDoctor.name,
    text
  });
  $('doc-chat-input').value = '';
  renderChat($('doc-chat'));
};

$('pat-chat-form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('pat-chat-input').value.trim();
  if (!text || !myAppointment) return;
  chat.push({ from: myAppointment.patientName, text });
  sendWs({
    type: 'chat',
    doctorId: myAppointment.doctorId,
    appointmentId: myAppointment.id,
    from: myAppointment.patientName,
    text
  });
  $('pat-chat-input').value = '';
  renderChat($('pat-chat'));
};

if (!apptParam && !doctorRoomParam) {
  connectWs({ role: 'portal' });
}
await loadServerInfo();
await loadDoctors();
