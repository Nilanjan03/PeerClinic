# PeerClinic — Hospital Telemedicine, Scheduling & WebRTC Video Platform

PeerClinic is a zero-dependency full-stack **Node.js + WebSocket + WebRTC** hospital scheduling and video consultation web application with dedicated portals for the **Hospital Host**, **Doctors**, and **Patients**.

---

## 1. Team Members & Contributions

| Member | Role & Contributions |
| Nilanjan Das  590021872 | System architecture, Node.js REST API & WebSocket signaling server (`server.js`), Host Control Center (24-hour sitting adjustment, Doctor Late rescheduling, direct patient links), Doctor Portal (Current/Upcoming/Previous queues, Leave & Rejoin, Skip/Continue), Patient Portal auto check-in & live queue notifications, WebRTC audio/video fixes, photo/video sharing, and GitHub Pages static fallback (`public/app.js`). |
| **[Team Member 2 — if any]** | 

---

## 2. What the App Does & How to Use It

### Live Links
- **GitHub Pages (Host Control Portal):** `https://<your-github-username>.github.io/<your-repo-name>/` *(Deploy `/ (root)` branch `main`; paste the live HTTPS server URL into **Connect Server** if syncing live across devices.)*
- **Live HTTPS Server Tunnel (for Phones & Remote WebRTC):** `https://593b7fffde5f9f.app.lhr.life` *(rotates per session when `tunnel_watch.mjs` restarts)*
- **Local Host Control Center:** `http://localhost:8080/`
- **Local Patient Portal Preview:** `http://localhost:8080/?patient=1`

### Overview & Usage

1. **Host Control Center (`http://localhost:8080/` or GitHub Pages root)**
   - **Add / Edit Doctors:** Register doctors with specialty, phone, and sitting status (no rigid per-doctor timing lock here).
   - **24-Hour Daily Sitting Adjustment & Doctor Late Sync:** Select a sitting doctor and adjust **Sit From (24h)**, **Sit To (24h)**, and **Slot** duration across the full 24 hours (`12:00 AM` – `12:00 AM End of Day`). Clicking **🔄 Sync Schedule** or **⏰ Doctor Late — Shift & Sync** shifts all waiting appointments automatically and pushes live updates to patients.
   - **Create Patient Schedule & Direct Links:** Book patients with name, WhatsApp/phone number, and symptoms. Under **Scheduled Patients & Direct Reschedule Links**, the host can adjust any late appointment time individually, copy a patient's direct join link (`?appointment=<id>`), or open a pre-filled WhatsApp message (**💬 Send Link**).

![Hospital Host Control Center](<img width="1920" height="1200" alt="Screenshot 2026-11-27 233557" src="https://github.com/user-attachments/assets/ab66823c-ed7d-493c-bd53-1a061ed2f9e4" />
)

2. **Doctor Portal (`?doctor_room=<doctorId>`)**
   - Doctors open their single reusable link (via **Open Doctor Portal** or **🔗 Copy Doctor Portal Link**). Their camera/mic initializes automatically.
   - View **Current Patient**, **Upcoming Scheduled Calls**, and **Previous Patients**.
   - Adjust sitting hours or click **🪑 Sit Now** to sync waiting patients' appointment times.
   - Click **▶ Start First / Next Call** to start the consultation and automatically alert remaining upcoming patients.
   - Use **💬 Chat**, **🚪 Leave** (pauses call so the doctor can rejoin anytime with the same link), **⏭ Skip**, **✅ Continue to Next Meeting**, and **📎 Share Photo / Video**.

![Doctor Portal](<img width="1920" height="1200" alt="Screenshot 2026-11-27 233614" src="https://github.com/user-attachments/assets/546734e6-0d0e-48c7-ae77-2b6264702a25" />
)

3. **Patient Portal (Public URL / `?patient=1` / `?appointment=<id>`)**
   - Patients enter their WhatsApp phone number or name in **🔍 Check My Schedule** (`GET /api/patient/lookup`) or open their direct `?appointment=<id>` link.
   - In the Waiting Room, camera preview turns on automatically, patients receive live **Schedule Alert** banners/chimes when the doctor begins or shifts timings, and both sides can upload medical photos/videos (`POST /api/appointments/:id/media`) before, during, or after the call.

![Patient Portal](<img width="1920" height="1200" alt="image" src="https://github.com/user-attachments/assets/b640cc42-69d6-479f-a614-a9bef94ac090" />
)

### Run Locally
Requires **Node.js 18+** (tested on Node v24; zero `npm install` needed):
```bash
node server.js
```

---

## 3. Libraries & Services Used

- **Runtime & Backend:** [Node.js](https://nodejs.org/) built-in modules only (`node:http`, `node:fs`, `node:os`, `node:path`, `node:crypto`, `node:url`) — zero third-party `npm` runtime dependencies.
- **Real-Time Signaling:** Custom RFC 6455 WebSocket hub (`handleWsUpgrade`) over `/ws` in `server.js` + browser `WebSocket` API.
- **Audio & Video Conferencing:** Browser **WebRTC** (`RTCPeerConnection`), `navigator.mediaDevices.getUserMedia` (with echo cancellation, noise suppression, and auto-gain control), and public Google STUN servers (`stun:stun.l.google.com:19302` through `stun3.l.google.com:19302`).
- **Notifications & UI Alerts:** Browser `Notification` API + Web Audio API (`AudioContext`) chime generator (`playNotificationChime`).
- **Storage & Uploads:** Server JSON file persistence (`data/db.json`) + local uploaded media folder (`data/uploads/`), plus browser `localStorage` fallback (`peerclinic_static_db`) for offline GitHub Pages usage.
- **Hosting & Tunneling:** **GitHub Pages** (static Host Control hosting) and **`localhost.run`** (SSH HTTPS tunnel for phone/remote WebRTC access) + WhatsApp `https://wa.me/` click-to-chat URL links.

---

## 4. Problems from Section 3 Solved & How

From the Section 3 list (*"choose at least four"*), PeerClinic solves the following **9 problems** cleanly:

| Section 3 Problem | How PeerClinic Solves It |
| :--- | :--- |
| **1. Late joiners see no history** | Appointments, queue order, doctor sitting hours, and shared consultation photos/videos (`appointment.media`) are persisted in `data/db.json`. When a doctor opens/rejoins `?doctor_room=<id>` or a patient checks in late / joins via `?appointment=<id>`, `GET /api/doctors/:id/queue`, `GET /api/appointments/:id`, and `GET /api/patient/lookup` immediately hydrate all previously uploaded photos/videos and active status, and WS `register` replays `call-start` / `schedule-notify` / `patient-ready`. *(Note: text chat messages are live-only per active call while shared photos/videos persist.)* |
| **2. Data lost on refresh** | The Node.js server persists doctors, 24-hour sitting windows, late reschedules, appointment states (`waiting` / `active` / `done` / `skipped`), and uploaded media metadata synchronously to `data/db.json` (`saveDb()`) and `data/uploads/`. On refresh, patients auto-restore via `localStorage` (`peerclinic_patient_query`) or `?appointment=<id>`, doctors rejoin via `?doctor_room=<id>`, and offline GitHub Pages Host mode persists state in `localStorage` (`peerclinic_static_db`). |
| **4. Duplicate messages** | Shared media events (`media-shared`) are assigned unique IDs (`med_<uuid>`) and deduplicated in `public/app.js` (`!media.some((m) => m.id === msg.item.id)`), preventing duplicate gallery entries after reconnects. Duplicate WebRTC signaling offers are prevented via `makingOffer` / `pendingOffer` coalescing and `sameCall` state checks (`activeConsultApptId === msg.appointment.id && isPcHealthy()`). |
| **5. Peers cannot connect** | Configures 4 STUN servers (`stun.l.google.com:19302`–`stun3`) with `iceCandidatePoolSize: 4`, buffers early ICE candidates (`pendingIceCandidates`) until `remoteDescription` is ready, runs automatic ICE restarts on `disconnected` / `failed`, and provides an HTTPS SSH tunnel (`localhost.run` via `tunnel_watch.mjs`) so phones outside localhost can reach the server and use `getUserMedia`. *(Note: strict enterprise firewalls blocking UDP without a TURN server still require adding a TURN relay.)* |
| **6. Large files crash the tab** | Photos and videos (`POST /api/appointments/:id/media`) are capped at 15 MB on the client / 16 MB on the server, decoded once by `server.js`, saved directly to disk under `data/uploads/<timestamp>_<uuid>.<ext>`, and kept as small URL references (`/uploads/...`) in `db.json` rather than holding base64 blobs in browser state. |
| **7. Too many people in one room** | PeerClinic strictly limits WebRTC connections to **1-on-1 consultations** ($O(1)$ peer connections per doctor room) instead of an $O(N^2)$ full mesh. `handleWsMessage` allows `rtc-signal` / `chat` only for the single appointment with `status === 'active'`; all remaining patients stay queued (`waiting`) until **Continue to Next Meeting** closes the old `RTCPeerConnection` and admits the next patient. |
| **9. Malicious input** | Prevents XSS in `public/app.js` by rendering all patient names, reasons, chat messages, and filenames strictly via `textContent` and `replaceChildren()` (no `innerHTML` with peer/user data). On the server (`server.js`), `clean()` strips control characters and caps string lengths, `readBody()` enforces payload caps (`64 KB` JSON / `22 MB` upload ceiling), uploads restrict MIME types to `image/*` or `video/*`, `/uploads/` validates filenames (`/^[A-Za-z0-9._-]+$/`) + `path.resolve` traversal checks, and WS rejects unknown types via `ALLOWED_WS_TYPES`. |
| **10. Nobody online has the file** | Shared X-rays, prescriptions, photos, and videos are stored persistently on the Node server disk (`data/uploads/`) and served over HTTP (`GET /uploads/:filename`). If a patient uploads files in the waiting room and closes their tab before the doctor arrives, the doctor can still view and download every file. |
| **11. Strangers in your room** | Appointment IDs (`apt_<uuid8>`) are unguessable random tokens, host schedule mutations require `x-peerclinic-host: 1` (patient self-booking returns `403`), doctor queue actions require `x-peerclinic-doctor: 1` / host access, and `server.js` verifies both `doctorId === msg.doctorId && id === msg.appointmentId && status === 'active'` before relaying WebRTC signals or chat. |

---

## 5. Five+ Real Problems Actually Faced While Building

### Problem 1: Mobile Browsers Blocking Camera & Mic on LAN HTTP (`Servers Not Responding` / Silent Camera Failure)
- **Why it happened:** Testing from a phone using `http://192.168.1.28:8080` failed to open camera/mic because mobile Chrome and Safari disable `navigator.mediaDevices.getUserMedia` on insecure `http://` origins other than `localhost`. Local Windows sandboxing also initially prevented external LAN connections.
- **What we tried:** Instructing phones to open the Wi-Fi LAN IP directly and running local HTTP port `8080`. Audio/video permissions failed on phones even when the webpage loaded.
- **Final solution:** Ran `server.js` outside the restricted sandbox on `0.0.0.0:8080`, paired it with an auto-reconnecting `localhost.run` SSH HTTPS tunnel (`tunnel_watch.mjs`) writing the active HTTPS URL to `data/public_url.txt`, and added explicit `window.isSecureContext` diagnostics in `startCamera()`.

### Problem 2: WebRTC Video Disconnecting or Dropping Video Track on Single-PC / Rapid Connection Transitions
- **Why it happened:** Three compounding issues in `public/app.js`:
  1. When testing on one machine (or when a camera was busy), `getUserMedia` fell back to `{ video: false, audio: true }`, and `createPeerConnection` skipped adding a `video` `RTCRtpTransceiver` — so the SDP offer never negotiated video for the remote side.
  2. Early ICE candidates arrived over WebSocket before `await pc.setRemoteDescription(...)` resolved and were discarded.
  3. Simultaneous `call-start`, `patient-ready`, and `renegotiate-request` events fired offers before `pc.signalingState === 'stable'`, causing `InvalidStateError` glare; also `doctorSendOffer()` fired while `ws.readyState === CONNECTING`.
- **What we tried:** Retrying `doctorSendOffer()` in `patient-ready` and calling `pc.createOffer({ iceRestart: true })` manually.
- **Final solution:** Refactored WebRTC in `public/app.js` to: (a) always negotiate both `'audio'` and `'video'` `sendrecv` transceivers as offerer, (b) buffer messages in `pendingWsQueue` (`sendWs`) and buffer early ICE candidates in `pendingIceCandidates` until `remoteDescription` is set, (c) coalesce overlapping offers via `makingOffer` / `pendingOffer` + `rollback` handling, and (d) add server-side `'patient-ready'` re-emit when a doctor rejoins an active consultation.

### Problem 3: Remote Audio Blocked Silently by Browser Autoplay Policy
- **Why it happened:** When the doctor clicked **▶ Start** remotely, the patient's browser received `ontrack` and called `targetVideo.play()` without a fresh tap inside the call panel, causing `NotAllowedError` to reject silently and leave the remote video silent or paused.
- **What we tried:** Setting `autoplay playsinline` on `<video>` tags and ignoring `.play().catch(() => {})`.
- **Final solution:** Added `ensureRemotePlayback()` in `public/app.js` that tries unmuted `play()` first, and on `NotAllowedError` immediately starts muted live video playback while revealing **`🔊 Tap to Enable Sound`** (`#doc-sound-btn` / `#pat-sound-btn`) plus click-to-unmute on the remote `<video>` element.

### Problem 4: Doctor Losing the Consultation Link When Leaving or Moving to the Next Patient
- **Why it happened:** Initially binding meeting links per appointment forced regenerating links for every patient and dropped the call if the doctor navigated away or stepped out.
- **What we tried:** Sending individual meeting links from the Host screen for every patient and restarting the PeerConnection on every view switch.
- **Final solution:** Designed a persistent `?doctor_room=<doctorId>` Doctor Portal with **Current Patient**, **Upcoming Scheduled Calls**, and **Previous Patients** sections, a **🚪 Leave** button (`call-paused` keeping the patient in the room until doctor clicks **Rejoin**), **⏭ Skip**, and **✅ Continue to Next Meeting** advancing the queue smoothly on the same link.

### Problem 5: GitHub Pages Showing `404` or Opening the Patient Portal Instead of Host Control
- **Why it happened:** First, `index.html` was inside `public/` rather than the repository root, causing GitHub Pages root `/` requests to return `404`. Second, `isHostAccess` only recognized `localhost` / `127.0.0.1`, so `*.github.io` defaulted to Patient Portal. Third, static GitHub Pages has no `/api/*` backend, so `fetch('/api/doctors')` returned HTML 404s.
- **What we tried:** Manually passing `?host=1` and pointing `/api/*` straight to `location.origin`.
- **Final solution:** Added root `index.html` (redirecting to `./public/index.html` while preserving query params) and `.nojekyll`, updated `isHostAccess` to default `*.github.io` to **Host Control Center**, added CORS + `OPTIONS` preflight support in `server.js` plus a **Connect Server** URL bar in `#host-topbar-actions`, and added `localStaticApi()` in `localStorage` when running offline on GitHub Pages.

### Problem 6: Doctor Sitting Time Updates Leaving Existing Patient Schedules Out of Sync
- **Why it happened:** Editing a doctor's sitting hours (`From` / `To` / `Slot`) updated only the doctor object; existing `waiting` appointments retained stale times outside the doctor's new sitting hours, and per-doctor editors had duplicate timing controls separate from daily scheduling.
- **What we tried:** Recalculating dropdown slots on the frontend only when creating new appointments.
- **Final solution:** Removed timing adjusters from **Add / Edit Doctor**, moved 24-hour sitting adjustment (`00:00`–`24:00`) directly into the daily Schedule & Doctor Portal panels (`PUT /api/doctors/:id/sitting`), and implemented `syncDoctorScheduleTimings()` in `server.js` to shift waiting appointments sequentially from the doctor's sitting start time and broadcast live `appointment-updated` messages.
