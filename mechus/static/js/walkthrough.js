import {
  Room,
  RoomEvent,
  Track,
  createLocalTracks,
} from "https://cdn.jsdelivr.net/npm/livekit-client@2.11.3/+esm";

const joinButton = document.querySelector("#join");
const leaveButton = document.querySelector("#leave");
const flipButton = document.querySelector("#flip");
const micButton = document.querySelector("#mic");
const cameraButton = document.querySelector("#camera");
const soundButton = document.querySelector("#sound");
const activeControls = document.querySelector("#active-controls");
const status = document.querySelector("#status");
const stage = document.querySelector("#stage");
const empty = document.querySelector("#empty");
const token = location.pathname.split("/").filter(Boolean).pop() || "";
const storageKey = `tally-walkthrough:${token}`;

let room = null;
let connection = readStoredConnection();
let localAudioTrack = null;
let localVideoTrack = null;
let facingMode = "environment";
let wakeLock = null;
let leaving = false;
let cleaningUp = false;

function readStoredConnection() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null");
    if (!saved?.url || !saved?.token || Number(saved.expiresAt || 0) <= Date.now()) {
      sessionStorage.removeItem(storageKey);
      return null;
    }
    return saved;
  } catch {
    return null;
  }
}

function storeConnection(value) {
  connection = { ...value, expiresAt: Date.now() + 19 * 60 * 1000 };
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(connection));
  } catch {
    // The in-memory credential is enough when private browsing blocks storage.
  }
}

function forgetConnection() {
  connection = null;
  try { sessionStorage.removeItem(storageKey); } catch { /* no-op */ }
}

function friendlyMediaError(error) {
  const name = String(error?.name || "");
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return "Camera access needs Chrome over a secure HTTPS connection.";
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Camera or microphone access is blocked. Allow both in Chrome site settings, then try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "A working camera and microphone are required for this walkthrough.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Another app is using the camera or microphone. Close it, then try again.";
  }
  return error?.message || "Could not start the camera and microphone.";
}

function showTrack(track, publication) {
  if (track.kind === Track.Kind.Audio) {
    const audio = track.attach();
    audio.autoplay = true;
    audio.dataset.sid = publication.trackSid || "remote-audio";
    stage.append(audio);
    audio.play().catch(() => { soundButton.style.display = "block"; });
    return;
  }
  if (track.kind === Track.Kind.Video) {
    const video = track.attach();
    video.className = "remote";
    video.playsInline = true;
    video.autoplay = true;
    video.dataset.sid = publication.trackSid || "remote-video";
    stage.append(video);
  }
}

function removeTrack(track) {
  for (const element of track.detach()) element.remove();
}

function showLocalPreview(track) {
  stage.querySelector("video.local")?.remove();
  const preview = track.attach();
  preview.className = "local";
  preview.muted = true;
  preview.playsInline = true;
  preview.autoplay = true;
  stage.prepend(preview);
}

async function keepScreenAwake() {
  if (!navigator.wakeLock || document.visibilityState !== "visible") return;
  try { wakeLock = await navigator.wakeLock.request("screen"); } catch { /* optional */ }
}

async function enableSound() {
  if (!room) return;
  try {
    await room.startAudio();
    for (const audio of stage.querySelectorAll("audio")) await audio.play();
    soundButton.style.display = "none";
    status.textContent = "Connected — follow Tally’s voice";
  } catch {
    status.textContent = "Tap Enable sound so you can hear Tally";
  }
}

async function acquireMedia() {
  status.textContent = "Allow camera and microphone access…";
  const tracks = await createLocalTracks({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: { facingMode, resolution: { width: 1280, height: 720 } },
  });
  localAudioTrack = tracks.find((track) => track.kind === Track.Kind.Audio) || null;
  localVideoTrack = tracks.find((track) => track.kind === Track.Kind.Video) || null;
  if (!localAudioTrack || !localVideoTrack) throw new Error("Camera and microphone access is required");
  micButton.setAttribute("aria-pressed", "true");
  micButton.textContent = "Mute microphone";
  cameraButton.setAttribute("aria-pressed", "true");
  cameraButton.textContent = "Turn camera off";
  showLocalPreview(localVideoTrack);
}

async function exchangeInvite() {
  if (connection) return;
  status.textContent = "Opening your private room…";
  const response = await fetch(`/api/estates/walkthrough/${encodeURIComponent(token)}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.error || "This link could not be opened");
  storeConnection(data.connection);
}

function configureRoom() {
  room = new Room({ adaptiveStream: true, dynacast: true, disconnectOnPageLeave: false });
  const configuredRoom = room;
  room.on(RoomEvent.TrackSubscribed, showTrack);
  room.on(RoomEvent.TrackUnsubscribed, removeTrack);
  room.on(RoomEvent.Reconnecting, () => { status.textContent = "Reconnecting…"; });
  room.on(RoomEvent.Reconnected, () => { status.textContent = "Connected — follow Tally’s voice"; });
  room.on(RoomEvent.Disconnected, () => {
    if (!leaving && room === configuredRoom) {
      cleanupRoom(false).finally(() => finish("Connection ended — tap Rejoin to continue", true));
    }
  });
}

async function join() {
  joinButton.disabled = true;
  joinButton.textContent = "Starting…";
  leaving = false;
  try {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new DOMException("Camera access is unavailable", "NotSupportedError");
    }
    await acquireMedia();
    await exchangeInvite();
    configureRoom();
    await room.connect(connection.url, connection.token);
    await room.localParticipant.publishTrack(localAudioTrack);
    await room.localParticipant.publishTrack(localVideoTrack);
    await enableSound();
    await keepScreenAwake();
    empty.hidden = true;
    joinButton.style.display = "none";
    activeControls.style.display = "grid";
    status.textContent = soundButton.style.display === "none"
      ? "Connected — follow Tally’s voice"
      : "Connected — tap Enable sound";
  } catch (error) {
    const message = /NotAllowed|NotFound|NotReadable|Permission|Devices|TrackStart|secure|camera access/i.test(
      `${error?.name || ""} ${error?.message || ""}`,
    ) ? friendlyMediaError(error) : (error?.message || "Could not join the walkthrough");
    status.textContent = message;
    await cleanupRoom(false);
    const fatal = /expired|already been used|revoked|not found/i.test(message);
    joinButton.style.display = fatal ? "none" : "block";
    joinButton.textContent = connection ? "Rejoin walkthrough" : "Try again";
    joinButton.disabled = false;
  }
}

async function cleanupRoom(clearCredential) {
  if (cleaningUp) {
    if (clearCredential) forgetConnection();
    return;
  }
  cleaningUp = true;
  const activeRoom = room;
  room = null;
  try {
    if (activeRoom) await activeRoom.disconnect().catch(() => {});
    for (const track of [localAudioTrack, localVideoTrack]) {
      if (track) {
        for (const element of track.detach()) element.remove();
        track.stop();
      }
    }
    localAudioTrack = null;
    localVideoTrack = null;
    for (const element of stage.querySelectorAll("audio, video")) element.remove();
    if (wakeLock) await wakeLock.release().catch(() => {});
    wakeLock = null;
    if (clearCredential) forgetConnection();
  } finally {
    cleaningUp = false;
  }
}

function finish(message, canRejoin = false) {
  status.textContent = message;
  activeControls.style.display = "none";
  empty.hidden = false;
  joinButton.style.display = canRejoin ? "block" : "none";
  joinButton.textContent = "Rejoin walkthrough";
  joinButton.disabled = false;
}

joinButton.addEventListener("click", join);
soundButton.addEventListener("click", enableSound);

leaveButton.addEventListener("click", async () => {
  leaving = true;
  await cleanupRoom(true);
  finish("Walkthrough ended — you can close this page");
});

micButton.addEventListener("click", async () => {
  if (!localAudioTrack) return;
  micButton.disabled = true;
  try {
    if (localAudioTrack.isMuted) await localAudioTrack.unmute();
    else await localAudioTrack.mute();
    const enabled = !localAudioTrack.isMuted;
    micButton.setAttribute("aria-pressed", String(enabled));
    micButton.textContent = enabled ? "Mute microphone" : "Unmute microphone";
  } finally {
    micButton.disabled = false;
  }
});

cameraButton.addEventListener("click", async () => {
  if (!localVideoTrack) return;
  cameraButton.disabled = true;
  try {
    if (localVideoTrack.isMuted) await localVideoTrack.unmute();
    else await localVideoTrack.mute();
    const enabled = !localVideoTrack.isMuted;
    cameraButton.setAttribute("aria-pressed", String(enabled));
    cameraButton.textContent = enabled ? "Turn camera off" : "Turn camera on";
  } finally {
    cameraButton.disabled = false;
  }
});

flipButton.addEventListener("click", async () => {
  if (!localVideoTrack) return;
  flipButton.disabled = true;
  const nextFacingMode = facingMode === "environment" ? "user" : "environment";
  try {
    await localVideoTrack.restartTrack({
      facingMode: nextFacingMode,
      resolution: { width: 1280, height: 720 },
    });
    facingMode = nextFacingMode;
    showLocalPreview(localVideoTrack);
  } catch (error) {
    status.textContent = friendlyMediaError(error);
  } finally {
    flipButton.disabled = false;
  }
});

document.addEventListener("visibilitychange", () => {
  if (room && document.visibilityState === "visible" && wakeLock?.released !== false) keepScreenAwake();
});

addEventListener("pagehide", () => {
  if (room) room.disconnect().catch(() => {});
});
