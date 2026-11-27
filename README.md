# PeerClinic — Hospital Telemedicine, Scheduling & WebRTC Video Platform

PeerClinic is a zero-dependency **Node.js + WebSocket + WebRTC** hospital consultation app with three views:
- **Host Control Center** (`http://localhost:8080/` or GitHub Pages root): Manage doctors, adjust 24-hour daily sitting schedules, reschedule late doctor timings, schedule patients, and share direct patient/doctor links.
- **Doctor Portal** (`?doctor_room=<doctorId>`): View **Current Patient**, **Upcoming Scheduled Calls**, and **Previous Patients**, run 1-on-1 WebRTC video/audio consultations, send live chat notes, **Leave & Rejoin** anytime with the same link, **Skip**, or **Continue to Next Meeting**, and share photos/videos.
- **Patient Portal** (Public / `?appointment=<id>` or `?patient=1`): Check in automatically by WhatsApp phone number or name (`GET /api/patient/lookup`) to receive automatic live queue notifications (`schedule-notify` & `appointment-updated`), preview camera & mic before connecting, share medical photos/videos, and join 1-on-1 video calls.

## Project Structure

```text
PeerClinic/
├── .nojekyll
├── index.html
├── package.json
├── README.md
├── server.js
└── public/
    ├── index.html
    ├── style.css
    └── app.js
```

## Features

- **24-Hour Sitting & Schedule Sync:** Adjust doctor sitting hours across `12:00 AM` – `12:00 AM (End of Day)` directly from Host Control or the Doctor Portal (`PUT /api/doctors/:id/sitting`). Waiting appointment slots sync automatically from the doctor's sitting start time.
- **Doctor Late Rescheduling & Direct Links:** Host can shift all waiting patients with **Doctor Late — Shift & Sync**, or adjust any individual appointment time (`PUT /api/appointments/:id`) and copy/send the patient's direct join link (`?appointment=<id>`).
- **WebRTC Video & Audio + Live Chat:** Built-in WebSocket signaling (`/ws`) negotiates audio & video streams with ICE buffering, glare/renegotiation handling, mic mute, camera toggle, and autoplay sound recovery.
- **Photo & Video Sharing:** Both doctors and patients can upload images or videos up to 16 MB (`POST /api/appointments/:id/media`), stored under `data/uploads/` and synced live over WebSocket.
- **GitHub Pages Host Portal Support:** Deploying this repository on GitHub Pages opens the **Host Control Center** by default (with offline `localStorage` persistence and an optional **Connect Server** bar to point at a live HTTPS tunnel URL).

## Run Locally

Requires **Node.js 18+** (no `npm install` needed):

```bash
node server.js
```

Then open:
- **Host Control Center:** `http://localhost:8080/`
- **Patient Portal Preview:** `http://localhost:8080/?patient=1`
- **Doctor Portal:** Click **Open Doctor Portal** (or **Copy Doctor Portal Link**) in Host Control.

> **Mobile / Remote Video Note:** Phone browsers require HTTPS for camera and microphone access (`getUserMedia`). Use an HTTPS tunnel URL pointing to port `8080` when joining from phones outside `localhost`.
