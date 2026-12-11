'use strict';

const bridge = window.screenObservation;
const $ = id => document.getElementById(id);
const video = document.createElement('video');
video.muted = true;
video.playsInline = true;
const frame = document.createElement('canvas');
frame.width = frame.height = 0;
const sampleInterval = 2_000;
const longestSide = 320;
let stream;
let sampler;
let captureGeneration = 0;
let pending = false;
let paused = false;
let loading = false;

function title(message) {
  $('status').textContent = message;
}

function controls() {
  const capturing = Boolean(stream);
  $('source').disabled = loading || pending || capturing;
  $('refresh').disabled = loading || pending || capturing;
  $('start').disabled = loading || pending || capturing || !$('source').value;
  $('start').textContent = paused ? 'Resume monitoring' : 'Start monitoring';
  $('pause').hidden = !pending && !capturing;
  $('stop').textContent = capturing || pending || paused ? 'Stop monitoring' : 'Close';
}

function release() {
  captureGeneration++;
  pending = false;
  clearInterval(sampler);
  for (const track of stream?.getTracks() || []) track.stop();
  stream = undefined;
  video.srcObject = null;
  frame.width = 0;
  frame.height = 0;
}

function pause(message = '') {
  release();
  paused = true;
  void bridge.pause();
  title('Monitoring paused');
  $('message').textContent = message;
  controls();
  if (!$('start').disabled && document.hasFocus()) $('start').focus();
}

function sample() {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
  const scale = Math.min(1, longestSide / Math.max(width, height));
  const sampleWidth = Math.max(1, Math.round(width * scale));
  const sampleHeight = Math.max(1, Math.round(height * scale));
  if (frame.width !== sampleWidth || frame.height !== sampleHeight) {
    frame.width = sampleWidth;
    frame.height = sampleHeight;
  }
  frame.getContext('2d').drawImage(video, 0, 0, sampleWidth, sampleHeight);
}

async function loadSources() {
  if (loading || pending || stream) return;
  loading = true;
  const picker = $('source');
  picker.replaceChildren(new Option('Select a window or display', ''));
  $('message').textContent = 'Checking permission and available sources…';
  controls();
  try {
    const result = await bridge.sources();
    for (const source of result.sources || []) {
      const type = source.display ? 'Display' : 'Window';
      picker.add(new Option(type + ' · ' + (source.name || 'Untitled'), source.token));
    }
    $('message').textContent = result.error || (result.sources?.length ? '' : 'No windows or displays are available.');
  } catch {
    $('message').textContent = 'Could not load available sources.';
  } finally {
    loading = false;
    controls();
  }
}

async function start() {
  if ($('start').disabled || document.hidden) return;
  const generation = ++captureGeneration;
  pending = true;
  title('Starting screen monitoring…');
  $('message').textContent = '';
  controls();
  try {
    const grant = await bridge.choose($('source').value);
    if (generation !== captureGeneration) return;
    if (!grant.allowed) {
      pause('Screen access needs to be checked again. Choose Resume monitoring.');
      const permission = await bridge.refreshPermission();
      if (!permission.allowed && document.hasFocus()) $('message').textContent = 'Screen monitoring is unavailable for this account.';
      return;
    }
    const captured = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: 960 }, height: { max: 540 }, frameRate: { max: 2 } }, audio: false,
    });
    if (generation !== captureGeneration || document.hidden || captured.getAudioTracks().length) {
      for (const track of captured.getTracks()) track.stop();
      if (generation === captureGeneration) pause('Screen capture could not be kept visible.');
      return;
    }
    stream = captured;
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') throw new Error('Capture unavailable');
    for (const event of ['ended', 'mute']) {
      track.addEventListener(event, () => {
        if (generation === captureGeneration) pause('The selected window or display is unavailable.');
      }, { once: true });
    }
    video.srcObject = captured;
    const startupTimeout = AbortSignal.timeout(3_500);
    await Promise.race([video.play(), new Promise((_, reject) => {
      startupTimeout.addEventListener('abort', () => reject(startupTimeout.reason), { once: true });
    })]);
    if (generation !== captureGeneration) return;
    if (!video.videoWidth || !video.videoHeight) throw new Error('Capture frame unavailable');
    sample();
    sampler = setInterval(() => {
      try {
        sample();
      } catch {
        pause('Local sampling stopped. Choose Resume monitoring to try again.');
      }
    }, sampleInterval);
    pending = false;
    paused = false;
    title('Screen monitoring active');
    $('message').textContent = $('source').selectedOptions[0].textContent;
    controls();
    $('pause').focus();
  } catch {
    if (generation === captureGeneration) pause('Screen capture could not start. Check permissions or choose another source.');
  }
}

$('start').addEventListener('click', event => { if (event.isTrusted) void start(); });
$('pause').addEventListener('click', event => { if (event.isTrusted) pause(); });
$('refresh').addEventListener('click', event => { if (event.isTrusted) void loadSources(); });
$('source').addEventListener('change', controls);
$('stop').addEventListener('click', event => {
  if (!event.isTrusted) return;
  release();
  title('Monitoring off');
  void bridge.stop();
});
bridge.onEnded(message => pause(message));
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (pending || stream)) pause();
});
window.addEventListener('pagehide', release);
void loadSources();
