import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_URL_FILE = path.join(DATA_DIR, 'public_url.txt');
const PORT = Number(process.env.PORT) || 8080;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime'
};

const EXT_FROM_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov'
};

const DEFAULT_DOCTORS = [
  { id: 'doc_ortho', name: 'Dr. Mehta', specialty: 'Ortho (Orthopedic)', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
  { id: 'doc_cardio', name: 'Dr. Sen', specialty: 'Cardiologist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
  { id: 'doc_neuro', name: 'Dr. Iyer', specialty: 'Neuro (Neurologist)', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
  { id: 'doc_ent', name: 'Dr. Kapoor', specialty: 'ENT', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_gen', name: 'Dr. Das', specialty: 'General Physician', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_derm', name: 'Dr. Nair', specialty: 'Dermatologist', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_ped', name: 'Dr. Roy', specialty: 'Pediatrician', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
  { id: 'doc_gyn', name: 'Dr. Chatterjee', specialty: 'Gynecologist & Obstetrician', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true }
];

function getLanUrls() {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const [name, list] of Object.entries(nets)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push({ name, url: `http://${iface.address}:${PORT}` });
      }
    }
  }
  return urls;
}

function getPublicUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.trim().replace(/\/+$/, '');
  try {
    if (fs.existsSync(PUBLIC_URL_FILE)) {
      return fs.readFileSync(PUBLIC_URL_FILE, 'utf8').trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore
  }
  return '';
}

function loadDb() {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const seed = {
      hospitalPhone: '+91 98765 43210',
      doctors: DEFAULT_DOCTORS.map((d) => ({ ...d })),
      appointments: []
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2));
    return seed;
  }
  const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  parsed.doctors = (parsed.doctors || []).map((d) => ({ ...d, sitting: d.sitting !== false }));
  parsed.appointments = (parsed.appointments || []).map((a) => ({ ...a, media: Array.isArray(a.media) ? a.media : [] }));
  parsed.hospitalPhone = parsed.hospitalPhone || '+91 98765 43210';
  return parsed;
}

let db = loadDb();

function saveDb() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function clean(str, max = 120) {
  return String(str ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, max);
}

function digitsOnly(str) {
  return String(str || '').replace(/\D/g, '');
}

function toMinutes(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

function minutesToSlot(mins) {
  const clamped = Math.max(0, Math.min(24 * 60, mins));
  if (clamped === 24 * 60) return '24:00';
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

function formatTimeLabel(hhmm) {
  const mins = toMinutes(hhmm);
  if (mins >= 24 * 60) return '12:00 AM (End of Day)';
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const ap = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
}

function buildDoctorSlots(startTime, endTime, slotMin) {
  const step = Math.max(10, Math.min(120, Number(slotMin) || 30));
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  const slots = [];
  for (let t = start; t + step <= end; t += step) {
    slots.push(minutesToSlot(t));
  }
  return slots;
}

function currentLocalHHMM() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

// ---------------- WebSocket Hub ----------------
const wsClients = new Set();

function encodeWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function wsSend(client, data) {
  if (!client || client.socket.destroyed) return;
  try {
    client.socket.write(encodeWsFrame(JSON.stringify(data)));
  } catch {
    wsClients.delete(client);
  }
}

function wsBroadcastAll(data) {
  for (const c of wsClients) wsSend(c, data);
}

function wsSendToDoctor(doctorId, data) {
  for (const c of wsClients) {
    if (c.role === 'doctor' && c.doctorId === doctorId) wsSend(c, data);
  }
}

function wsSendToAppointment(appointmentId, data) {
  for (const c of wsClients) {
    if (c.role === 'patient' && c.appointmentId === appointmentId) wsSend(c, data);
  }
}

function notifyUpcomingPatients(doctor) {
  const active = db.appointments.find((a) => a.doctorId === doctor.id && a.status === 'active');
  const waiting = db.appointments
    .filter((a) => a.doctorId === doctor.id && a.status === 'waiting')
    .sort((a, b) => a.slot.localeCompare(b.slot));

  const sitLabel = formatTimeLabel(doctor.startTime);

  waiting.forEach((appt, idx) => {
    const position = idx + 1;
    const slotLabel = formatTimeLabel(appt.slot);
    const message = active
      ? position === 1
        ? `${doctor.name} is seeing the current patient now. You are NEXT at ${slotLabel}!`
        : `${doctor.name} (sitting from ${sitLabel}) has started consultations. Queue #${position} — your slot: ${slotLabel}.`
      : `Scheduled with ${doctor.name} (sitting from ${sitLabel}) at ${slotLabel} (Queue #${position}).`;

    wsSendToAppointment(appt.id, {
      type: 'schedule-notify',
      appointmentId: appt.id,
      doctorId: doctor.id,
      doctorName: doctor.name,
      specialty: doctor.specialty,
      slot: appt.slot,
      doctorStartTime: doctor.startTime,
      position,
      clinicStarted: Boolean(active),
      message
    });
  });
}

function syncDoctorScheduleTimings(doctor, isLate = false) {
  const step = Math.max(10, Math.min(120, Number(doctor.slotMin) || 30));
  const windowSlots = buildDoctorSlots(doctor.startTime, doctor.endTime, step);
  const occupied = new Set(
    db.appointments
      .filter((a) => a.doctorId === doctor.id && (a.status === 'active' || a.status === 'done'))
      .map((a) => a.slot)
  );
  const waiting = db.appointments
    .filter((a) => a.doctorId === doctor.id && a.status === 'waiting')
    .sort((a, b) => a.slot.localeCompare(b.slot) || (a.createdAt || 0) - (b.createdAt || 0));

  let changedCount = 0;
  let cursor = toMinutes(doctor.startTime);
  const candidatePool = [...windowSlots];

  for (const appt of waiting) {
    let nextSlot = null;
    while (candidatePool.length > 0) {
      const s = candidatePool.shift();
      if (!occupied.has(s)) {
        nextSlot = s;
        break;
      }
      cursor = Math.max(cursor, toMinutes(s) + step);
    }
    while (!nextSlot) {
      const s = minutesToSlot(cursor % (24 * 60));
      cursor += step;
      if (!occupied.has(s)) {
        nextSlot = s;
      }
    }
    occupied.add(nextSlot);

    if (appt.slot !== nextSlot) {
      appt.slot = nextSlot;
      changedCount += 1;
    }
    if (isLate) appt.rescheduledLate = true;

    const msg = isLate
      ? `⏰ ${doctor.name} is late and sitting from ${formatTimeLabel(doctor.startTime)}. Your appointment timing is updated to ${formatTimeLabel(appt.slot)}.`
      : `${doctor.name} sits from ${formatTimeLabel(doctor.startTime)} — your appointment timing is synced to ${formatTimeLabel(appt.slot)}.`;

    wsSendToAppointment(appt.id, {
      type: 'appointment-updated',
      appointment: appt,
      doctor,
      message: msg
    });
  }

  return changedCount;
}

function handleWsUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();

  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const client = { socket, role: 'portal', doctorId: null, appointmentId: null };
  wsClients.add(client);
  let buf = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;

      let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const decoded = Buffer.alloc(len);
        for (let i = 0; i < len; i += 1) decoded[i] = payload[i] ^ mask[i % 4];
        payload = decoded;
      }
      buf = buf.subarray(offset + maskLen + len);

      if (opcode === 0x8) {
        wsClients.delete(client);
        return socket.end();
      }
      if (opcode === 0x9) {
        socket.write(Buffer.from([0x8a, 0x00]));
        continue;
      }
      if (opcode !== 0x1) continue;

      try {
        handleWsMessage(client, JSON.parse(payload.toString('utf8')));
      } catch {
        // Ignore malformed JSON
      }
    }
  });

  socket.on('close', () => wsClients.delete(client));
  socket.on('error', () => wsClients.delete(client));
}

const ALLOWED_WS_TYPES = new Set(['register', 'ping', 'rtc-signal', 'renegotiate-request', 'patient-ready', 'chat', 'call-paused']);

function handleWsMessage(client, msg) {
  if (!msg || typeof msg.type !== 'string' || !ALLOWED_WS_TYPES.has(msg.type)) return;

  if (msg.type === 'ping') {
    wsSend(client, { type: 'pong', ts: Date.now() });
    return;
  }

  if (msg.type === 'register') {
    client.role = msg.role || 'portal';
    client.doctorId = msg.doctorId || null;
    client.appointmentId = msg.appointmentId || null;

    if (client.role === 'doctor' && client.doctorId) {
      const active = db.appointments.find((a) => a.doctorId === client.doctorId && a.status === 'active');
      if (active) {
        const patientOnline = [...wsClients].some((c) => c.role === 'patient' && c.appointmentId === active.id);
        if (patientOnline) {
          wsSend(client, { type: 'patient-ready', appointmentId: active.id });
        }
      }
    }

    if (client.role === 'patient' && client.appointmentId) {
      const appt = db.appointments.find((a) => a.id === client.appointmentId);
      if (appt) {
        const doctor = db.doctors.find((d) => d.id === appt.doctorId);
        if (appt.status === 'active') {
          wsSend(client, { type: 'call-start', appointment: appt, doctor });
          wsSendToDoctor(appt.doctorId, { type: 'patient-ready', appointmentId: appt.id });
        } else if (appt.status === 'waiting' && doctor) {
          notifyUpcomingPatients(doctor);
        }
      }
    }
    return;
  }

  if (
    msg.type === 'rtc-signal' ||
    msg.type === 'renegotiate-request' ||
    msg.type === 'patient-ready' ||
    msg.type === 'chat' ||
    msg.type === 'call-paused'
  ) {
    const active = db.appointments.find(
      (a) => a.doctorId === msg.doctorId && a.id === msg.appointmentId && a.status === 'active'
    );
    if (!active) return;

    if (client.role === 'doctor') {
      wsSendToAppointment(active.id, msg);
    } else if (client.role === 'patient' && client.appointmentId === active.id) {
      wsSendToDoctor(active.doctorId, msg);
    }
  }
}

// ---------------- Helpers & REST API ----------------
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-peerclinic-host, x-peerclinic-doctor'
};

function sendJson(res, status, data) {
  res.writeHead(status, { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Payload exceeds ${Math.round(maxBytes / 1024)} KB limit`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
  });
}

function isHostRequest(req) {
  return req.headers['x-peerclinic-host'] === '1';
}

function getDoctorsSummary() {
  return db.doctors.map((d) => ({
    ...d,
    bookedSlots: db.appointments
      .filter((a) => a.doctorId === d.id && a.status !== 'skipped')
      .map((a) => a.slot)
  }));
}

function getDoctorQueuePayload(doctorId) {
  const doctor = db.doctors.find((d) => d.id === doctorId);
  if (!doctor) return null;
  const appointments = db.appointments
    .filter((a) => a.doctorId === doctorId)
    .sort((a, b) => a.slot.localeCompare(b.slot));
  return { doctor, appointments };
}

function notifyDoctorQueue(doctorId) {
  const payload = getDoctorQueuePayload(doctorId);
  if (payload) wsSendToDoctor(doctorId, { type: 'queue-updated', ...payload });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    return res.end();
  }
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/info') {
      return sendJson(res, 200, {
        publicUrl: getPublicUrl(),
        lanUrls: getLanUrls(),
        hospitalPhone: db.hospitalPhone
      });
    }

    if (req.method === 'PUT' && pathname === '/api/info') {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const body = await readBody(req);
      if (body.hospitalPhone !== undefined) {
        db.hospitalPhone = clean(body.hospitalPhone, 30);
        saveDb();
      }
      return sendJson(res, 200, { hospitalPhone: db.hospitalPhone });
    }

    if (req.method === 'GET' && pathname === '/api/doctors') {
      return sendJson(res, 200, { doctors: getDoctorsSummary() });
    }

    if (req.method === 'POST' && pathname === '/api/doctors') {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const body = await readBody(req);
      const name = clean(body.name, 50);
      const specialty = clean(body.specialty, 50);
      const startTime = clean(body.startTime, 10) || '00:00';
      const endTime = clean(body.endTime, 10) || '24:00';
      const slotMin = Math.max(10, Math.min(120, Number(body.slotMin) || 30));
      if (!name || !specialty) return sendJson(res, 400, { error: 'Name and specialty are required.' });

      const doctor = {
        id: 'doc_' + crypto.randomUUID().slice(0, 8),
        name,
        specialty,
        whatsapp: clean(body.whatsapp || '', 24),
        startTime,
        endTime,
        slotMin,
        sitting: body.sitting !== false
      };
      db.doctors.push(doctor);
      saveDb();
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 201, { doctor });
    }

    if (req.method === 'POST' && pathname === '/api/doctors/seed-all') {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const fullSpecialties = [
        ...DEFAULT_DOCTORS,
        { id: 'doc_eye', name: 'Dr. Verma', specialty: 'Ophthalmologist (Eye)', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
        { id: 'doc_dent', name: 'Dr. Kulkarni', specialty: 'Dentist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
        { id: 'doc_psych', name: 'Dr. Menon', specialty: 'Psychiatrist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
        { id: 'doc_pulm', name: 'Dr. Bose', specialty: 'Pulmonologist (Lungs)', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
        { id: 'doc_gastro', name: 'Dr. Joshi', specialty: 'Gastroenterologist', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
        { id: 'doc_uro', name: 'Dr. Malhotra', specialty: 'Urologist', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
        { id: 'doc_neph', name: 'Dr. Gupta', specialty: 'Nephrologist (Kidney)', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true },
        { id: 'doc_endo', name: 'Dr. Khan', specialty: 'Endocrinologist (Diabetes/Hormone)', startTime: '00:00', endTime: '24:00', slotMin: 20, sitting: true },
        { id: 'doc_onc', name: 'Dr. Rao', specialty: 'Oncologist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: false },
        { id: 'doc_physio', name: 'Dr. Patel', specialty: 'Physiotherapist', startTime: '00:00', endTime: '24:00', slotMin: 30, sitting: true }
      ];
      for (const item of fullSpecialties) {
        if (!db.doctors.some((d) => d.specialty === item.specialty)) {
          db.doctors.push({ ...item });
        }
      }
      saveDb();
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 200, { doctors: getDoctorsSummary() });
    }

    const editMatch = pathname.match(/^\/api\/doctors\/([^/]+)$/);
    if (req.method === 'PUT' && editMatch) {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const doctorId = decodeURIComponent(editMatch[1]);
      const doctor = db.doctors.find((d) => d.id === doctorId);
      if (!doctor) return sendJson(res, 404, { error: 'Doctor not found.' });

      const body = await readBody(req);
      const prevStart = doctor.startTime;
      const prevEnd = doctor.endTime;
      const prevSlotMin = doctor.slotMin;

      if (body.name !== undefined) {
        const name = clean(body.name, 50);
        if (!name) return sendJson(res, 400, { error: 'Doctor name cannot be empty.' });
        doctor.name = name;
      }
      if (body.specialty !== undefined) {
        const spec = clean(body.specialty, 50);
        if (!spec) return sendJson(res, 400, { error: 'Specialty cannot be empty.' });
        doctor.specialty = spec;
      }
      if (body.startTime !== undefined) doctor.startTime = clean(body.startTime, 10) || doctor.startTime;
      if (body.endTime !== undefined) doctor.endTime = clean(body.endTime, 10) || doctor.endTime;
      if (body.whatsapp !== undefined) doctor.whatsapp = clean(body.whatsapp, 24);
      if (body.slotMin !== undefined) doctor.slotMin = Math.max(10, Math.min(120, Number(body.slotMin) || doctor.slotMin));
      if (body.sitting !== undefined) doctor.sitting = Boolean(body.sitting);

      const hoursChanged = doctor.startTime !== prevStart || doctor.endTime !== prevEnd || doctor.slotMin !== prevSlotMin;
      const syncedCount = hoursChanged || body.syncAppointments ? syncDoctorScheduleTimings(doctor) : 0;

      saveDb();
      notifyDoctorQueue(doctorId);
      if (hoursChanged || body.syncAppointments) notifyUpcomingPatients(doctor);
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 200, { doctor, syncedCount });
    }

    // Doctor or Host can update sitting time and immediately sync waiting patient appointment timings
    const sittingMatch = pathname.match(/^\/api\/doctors\/([^/]+)\/sitting$/);
    if (req.method === 'PUT' && sittingMatch) {
      if (!isHostRequest(req) && req.headers['x-peerclinic-doctor'] !== '1') {
        return sendJson(res, 403, { error: 'Doctor/Host access only.' });
      }
      const doctorId = decodeURIComponent(sittingMatch[1]);
      const doctor = db.doctors.find((d) => d.id === doctorId);
      if (!doctor) return sendJson(res, 404, { error: 'Doctor not found.' });

      const body = await readBody(req);
      const prevDuration = Math.max(60, toMinutes(doctor.endTime) - toMinutes(doctor.startTime));

      if (body.sitNow) {
        doctor.sitting = true;
        doctor.startTime = clean(body.startTime, 10) || currentLocalHHMM();
        const startMins = toMinutes(doctor.startTime);
        if (toMinutes(doctor.endTime) < startMins + doctor.slotMin) {
          doctor.endTime = '24:00';
        }
      } else {
        const nextStart = body.startTime !== undefined ? clean(body.startTime, 10) || doctor.startTime : doctor.startTime;
        const nextEnd = body.endTime !== undefined ? clean(body.endTime, 10) || doctor.endTime : doctor.endTime;
        if (toMinutes(nextStart) < 0 || toMinutes(nextEnd) > 24 * 60 || toMinutes(nextEnd) <= toMinutes(nextStart)) {
          return sendJson(res, 400, { error: 'Sitting "To" time must be after "From" time within 24 hours.' });
        }
        doctor.startTime = nextStart;
        doctor.endTime = nextEnd;
        if (body.slotMin !== undefined) doctor.slotMin = Math.max(10, Math.min(120, Number(body.slotMin) || doctor.slotMin));
        if (body.sitting !== undefined) doctor.sitting = Boolean(body.sitting);
      }

      const isLate = Boolean(body.isLate);
      doctor.isLate = isLate;
      const syncedCount = syncDoctorScheduleTimings(doctor, isLate);
      saveDb();
      notifyDoctorQueue(doctorId);
      notifyUpcomingPatients(doctor);
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 200, { ...getDoctorQueuePayload(doctorId), syncedCount });
    }

    const delMatch = pathname.match(/^\/api\/doctors\/([^/]+)$/);
    if (req.method === 'DELETE' && delMatch) {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const doctorId = decodeURIComponent(delMatch[1]);
      db.doctors = db.doctors.filter((d) => d.id !== doctorId);
      db.appointments = db.appointments.filter((a) => a.doctorId !== doctorId);
      saveDb();
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 200, { ok: true });
    }

    const queueMatch = pathname.match(/^\/api\/doctors\/([^/]+)\/queue$/);
    if (req.method === 'GET' && queueMatch) {
      const payload = getDoctorQueuePayload(decodeURIComponent(queueMatch[1]));
      if (!payload) return sendJson(res, 404, { error: 'Doctor not found.' });
      return sendJson(res, 200, payload);
    }

    // Patient automatic lookup by WhatsApp phone or Name (no manual link needed!)
    if (req.method === 'GET' && pathname === '/api/patient/lookup') {
      const qRaw = clean(url.searchParams.get('query') || '', 60);
      const qDigits = digitsOnly(qRaw);
      const qLower = qRaw.toLowerCase();
      if (!qRaw || qRaw.length < 2) {
        return sendJson(res, 400, { error: 'Enter your name or WhatsApp number.' });
      }

      const matches = db.appointments
        .filter((a) => {
          const waDigits = digitsOnly(a.whatsapp);
          const phoneMatch = qDigits.length >= 6 && waDigits && (waDigits.endsWith(qDigits.slice(-10)) || qDigits.endsWith(waDigits.slice(-10)));
          const nameMatch = a.patientName.toLowerCase() === qLower;
          return phoneMatch || nameMatch;
        })
        .sort((a, b) => b.createdAt - a.createdAt);

      if (matches.length === 0) {
        return sendJson(res, 404, { error: 'No scheduled appointment found for that phone or name yet.' });
      }
      const chosen = matches.find((a) => a.status === 'active' || a.status === 'waiting') || matches[0];
      const doctor = db.doctors.find((d) => d.id === chosen.doctorId) || null;
      return sendJson(res, 200, { appointment: chosen, doctor });
    }

    // Media upload (photos & short videos) for an appointment
    const mediaMatch = pathname.match(/^\/api\/appointments\/([^/]+)\/media$/);
    if (req.method === 'POST' && mediaMatch) {
      const aptId = decodeURIComponent(mediaMatch[1]);
      const appointment = db.appointments.find((a) => a.id === aptId);
      if (!appointment) return sendJson(res, 404, { error: 'Appointment not found.' });

      const body = await readBody(req, 22 * 1024 * 1024); // up to ~15MB binary in base64
      const mimeType = clean(body.mimeType || '', 60).toLowerCase();
      const isImage = mimeType.startsWith('image/');
      const isVideo = mimeType.startsWith('video/');
      if (!isImage && !isVideo) {
        return sendJson(res, 400, { error: 'Only image or video files are allowed.' });
      }

      const base64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!base64) return sendJson(res, 400, { error: 'Empty file payload.' });

      const buffer = Buffer.from(base64, 'base64');
      if (buffer.length > 16 * 1024 * 1024) {
        return sendJson(res, 400, { error: 'File exceeds 16 MB limit.' });
      }

      const ext = EXT_FROM_MIME[mimeType] || (isImage ? '.png' : '.mp4');
      const storedName = `${Date.now()}_${crypto.randomUUID().slice(0, 8)}${ext}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, storedName), buffer);

      const mediaItem = {
        id: 'med_' + crypto.randomUUID().slice(0, 8),
        senderRole: body.senderRole === 'doctor' ? 'doctor' : 'patient',
        senderName: clean(body.senderName || 'User', 50),
        fileName: clean(body.fileName || storedName, 80),
        mimeType,
        kind: isVideo ? 'video' : 'image',
        url: `/uploads/${storedName}`,
        createdAt: Date.now()
      };

      appointment.media.push(mediaItem);
      saveDb();

      wsSendToDoctor(appointment.doctorId, { type: 'media-shared', appointmentId: appointment.id, item: mediaItem });
      wsSendToAppointment(appointment.id, { type: 'media-shared', appointmentId: appointment.id, item: mediaItem });
      notifyDoctorQueue(appointment.doctorId);
      return sendJson(res, 201, { item: mediaItem });
    }

    if (req.method === 'GET' && pathname === '/api/appointments') {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const doctorIdFilter = url.searchParams.get('doctorId');
      const list = db.appointments
        .filter((a) => !doctorIdFilter || a.doctorId === doctorIdFilter)
        .sort((a, b) => a.slot.localeCompare(b.slot));
      return sendJson(res, 200, { appointments: list });
    }

    const aptMatch = pathname.match(/^\/api\/appointments\/([^/]+)$/);
    if (req.method === 'GET' && aptMatch) {
      const aptId = decodeURIComponent(aptMatch[1]);
      const appointment = db.appointments.find((a) => a.id === aptId);
      if (!appointment) return sendJson(res, 404, { error: 'Appointment not found.' });
      const doctor = db.doctors.find((d) => d.id === appointment.doctorId) || null;
      return sendJson(res, 200, { appointment, doctor });
    }

    if (req.method === 'PUT' && aptMatch) {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const aptId = decodeURIComponent(aptMatch[1]);
      const appointment = db.appointments.find((a) => a.id === aptId);
      if (!appointment) return sendJson(res, 404, { error: 'Appointment not found.' });
      const doctor = db.doctors.find((d) => d.id === appointment.doctorId);

      const body = await readBody(req);
      const nextSlot = clean(body.slot, 10);
      if (!nextSlot || !/^\d{2}:\d{2}$/.test(nextSlot)) {
        return sendJson(res, 400, { error: 'Valid 24h HH:MM slot is required.' });
      }
      appointment.slot = nextSlot;
      if (body.isLate !== undefined) appointment.rescheduledLate = Boolean(body.isLate);
      saveDb();

      const msg = `${doctor?.name || 'Doctor'} updated your appointment timing to ${formatTimeLabel(appointment.slot)}.`;
      wsSendToAppointment(appointment.id, { type: 'appointment-updated', appointment, doctor, message: msg });
      if (doctor) {
        notifyDoctorQueue(doctor.id);
        notifyUpcomingPatients(doctor);
      }
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 200, { appointment, doctor });
    }

    if (req.method === 'DELETE' && aptMatch) {
      if (!isHostRequest(req)) return sendJson(res, 403, { error: 'Host access only.' });
      const aptId = decodeURIComponent(aptMatch[1]);
      const target = db.appointments.find((a) => a.id === aptId);
      if (!target) return sendJson(res, 404, { error: 'Appointment not found.' });
      db.appointments = db.appointments.filter((a) => a.id !== aptId);
      saveDb();
      notifyDoctorQueue(target.doctorId);
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 200, { ok: true });
    }

    // Host-only scheduling (host creates schedule; patients auto-sync without manual link sending)
    if (req.method === 'POST' && pathname === '/api/appointments') {
      if (!isHostRequest(req)) {
        return sendJson(res, 403, { error: 'Only the hospital host can schedule appointments.' });
      }
      const body = await readBody(req);
      const doctorId = clean(body.doctorId, 40);
      let slot = clean(body.slot, 10);
      const patientName = clean(body.patientName, 50);
      const whatsapp = clean(body.whatsapp || '', 24);
      const reason = clean(body.reason, 200);

      const doctor = db.doctors.find((d) => d.id === doctorId);
      if (!doctor) return sendJson(res, 404, { error: 'Doctor not found.' });
      if (doctor.sitting === false) return sendJson(res, 400, { error: 'This doctor is not sitting today.' });

      const validSlots = buildDoctorSlots(doctor.startTime, doctor.endTime, doctor.slotMin);
      const takenSlots = new Set(
        db.appointments
          .filter((a) => a.doctorId === doctorId && a.status !== 'skipped')
          .map((a) => a.slot)
      );
      if (!slot || slot === 'auto') {
        slot = validSlots.find((s) => !takenSlots.has(s)) || '';
      }

      if (!slot || !patientName || !whatsapp || !reason) {
        return sendJson(res, 400, { error: 'Doctor, open time slot, patient name, phone/WhatsApp, and reason are required.' });
      }
      if (toMinutes(slot) < toMinutes(doctor.startTime) || toMinutes(slot) + doctor.slotMin > toMinutes(doctor.endTime)) {
        return sendJson(res, 400, {
          error: `Time slot must be within ${doctor.name}'s sitting hours (${formatTimeLabel(doctor.startTime)} – ${formatTimeLabel(doctor.endTime)}).`
        });
      }
      if (takenSlots.has(slot)) return sendJson(res, 409, { error: 'That time slot is already booked.' });

      const appointment = {
        id: 'apt_' + crypto.randomUUID().slice(0, 8),
        doctorId,
        slot,
        patientName,
        whatsapp,
        reason,
        status: 'waiting',
        media: [],
        createdAt: Date.now()
      };
      db.appointments.push(appointment);
      saveDb();
      notifyDoctorQueue(doctorId);
      notifyUpcomingPatients(doctor);
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 201, { appointment });
    }

    const nextMatch = pathname.match(/^\/api\/doctors\/([^/]+)\/next$/);
    if (req.method === 'POST' && nextMatch) {
      if (!isHostRequest(req) && req.headers['x-peerclinic-doctor'] !== '1') {
        return sendJson(res, 403, { error: 'Doctor/Host access only.' });
      }
      const doctorId = decodeURIComponent(nextMatch[1]);
      const body = await readBody(req);
      const action = body.action || 'done';
      const targetId = body.appointmentId || null;

      const doctor = db.doctors.find((d) => d.id === doctorId);
      if (!doctor) return sendJson(res, 404, { error: 'Doctor not found.' });

      if (action === 'skip' && targetId) {
        const waitingTarget = db.appointments.find((a) => a.id === targetId && a.doctorId === doctorId);
        if (waitingTarget) {
          waitingTarget.status = 'skipped';
          saveDb();
          wsSendToAppointment(waitingTarget.id, { type: 'call-end', outcome: 'skipped', appointmentId: waitingTarget.id });
          notifyDoctorQueue(doctorId);
          notifyUpcomingPatients(doctor);
          wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
          return sendJson(res, 200, getDoctorQueuePayload(doctorId));
        }
      }

      const currentActive = db.appointments.find((a) => a.doctorId === doctorId && a.status === 'active');
      if (currentActive) {
        currentActive.status = action === 'skip' ? 'skipped' : 'done';
        wsSendToAppointment(currentActive.id, {
          type: 'call-end',
          outcome: currentActive.status,
          appointmentId: currentActive.id
        });
      }

      const waitingList = db.appointments
        .filter((a) => a.doctorId === doctorId && a.status === 'waiting')
        .sort((a, b) => a.slot.localeCompare(b.slot));

      const nextAppt = targetId
        ? waitingList.find((a) => a.id === targetId)
        : waitingList[0];

      if (nextAppt) {
        nextAppt.status = 'active';
        wsSendToAppointment(nextAppt.id, { type: 'call-start', appointment: nextAppt, doctor });
        wsSendToDoctor(doctorId, { type: 'call-start', appointment: nextAppt, doctor });
      }

      saveDb();
      notifyDoctorQueue(doctorId);
      // Automatically notify all remaining upcoming patients when clinic starts or advances
      notifyUpcomingPatients(doctor);
      wsBroadcastAll({ type: 'doctors-updated', doctors: getDoctorsSummary() });
      return sendJson(res, 200, getDoctorQueuePayload(doctorId));
    }

    // Serve uploaded photos & videos safely
    if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
      const fileName = path.basename(pathname);
      if (!/^[A-Za-z0-9._-]+$/.test(fileName)) {
        res.writeHead(400);
        return res.end('Bad filename');
      }
      const target = path.resolve(UPLOADS_DIR, fileName);
      if (!target.startsWith(UPLOADS_DIR)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      return fs.readFile(target, (err, data) => {
        if (err) {
          res.writeHead(404);
          return res.end('Not Found');
        }
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      });
    }

    const rel = pathname === '/' || pathname === '/host' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (err) {
    sendJson(res, 400, { error: err.message || 'Bad request' });
  }
});

server.on('upgrade', (req, socket) => {
  if ((req.url || '').startsWith('/ws')) {
    handleWsUpgrade(req, socket);
  } else {
    socket.destroy();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`PeerClinic Backend running at http://localhost:${PORT}/`);
  for (const l of getLanUrls()) {
    console.log(`LAN (${l.name}): ${l.url}/`);
  }
});
