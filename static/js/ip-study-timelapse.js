(() => {
  const intervalMs = 20_000;
  const maxFrames = 360;
  const playbackFps = 8;
  const width = 480;
  const height = 270;
  const frames = [];
  let video = null;
  let timer = null;
  let exporting = false;

  function render(message) {
    const panel = document.getElementById('ipaTimelapse');
    if (!panel) return;
    panel.hidden = !video && !frames.length && !exporting;
    document.getElementById('ipaTimelapseStart').hidden = !video || timer !== null || frames.length > 0;
    document.getElementById('ipaTimelapseStop').hidden = timer === null;
    const download = document.getElementById('ipaTimelapseDownload');
    download.hidden = timer !== null || frames.length < 2;
    download.disabled = exporting;
    const discard = document.getElementById('ipaTimelapseDiscard');
    discard.hidden = timer !== null || !frames.length;
    discard.disabled = exporting;
    if (message !== undefined) document.getElementById('ipaTimelapseStatus').textContent = message;
  }

  function stop() {
    if (timer === null) return;
    window.clearInterval(timer);
    timer = null;
    render(frames.length >= 2 ? 'Your clip is ready to download.'
      : 'Capture needs at least two frames to make a clip.');
  }

  function cameraChanged(source) {
    if (video !== source) stop();
    video = typeof MediaRecorder === 'function' && typeof HTMLCanvasElement.prototype.captureStream === 'function'
      ? source : null;
    render();
  }

  function canvas() {
    const surface = document.createElement('canvas');
    surface.width = width;
    surface.height = height;
    return surface;
  }

  function start() {
    if (!video || frames.length || timer !== null) return;
    const surface = canvas();
    const context = surface.getContext('2d');
    function sample() {
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      try {
        const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
        const w = video.videoWidth * scale;
        const h = video.videoHeight * scale;
        context.fillStyle = '#000';
        context.fillRect(0, 0, width, height);
        context.drawImage(video, (width - w) / 2, (height - h) / 2, w, h);
        frames.push(surface.toDataURL('image/jpeg', 0.7));
        if (frames.length >= maxFrames) stop();
        else render('Capturing on this device · ' + frames.length + ' frames');
      } catch (_) {
        stop();
        render('Camera capture stopped. Any earlier frames are still in this tab.');
      }
    }
    timer = window.setInterval(sample, intervalMs);
    render('Waiting for the first frame…');
    sample();
  }

  async function download() {
    if (exporting || frames.length < 2 || timer !== null) return;
    exporting = true;
    render('Preparing your clip…');
    const surface = canvas();
    const context = surface.getContext('2d');
    let stream;
    let recorder;
    try {
      const initial = new Image();
      initial.src = frames[0];
      await initial.decode();
      context.drawImage(initial, 0, 0);
      stream = surface.captureStream(playbackFps);
      const track = stream.getVideoTracks()[0];
      recorder = new MediaRecorder(stream);
      const parts = [];
      recorder.addEventListener('dataavailable', event => {
        if (event.data.size) parts.push(event.data);
      });
      const stopped = new Promise((resolve, reject) => {
        recorder.addEventListener('stop', resolve, { once: true });
        recorder.addEventListener('error', reject, { once: true });
      });
      // Observe errors that happen while the frames are still being rendered.
      stopped.catch(() => {});
      recorder.start();
      for (const frame of frames) {
        const image = new Image();
        image.src = frame;
        await image.decode();
        context.drawImage(image, 0, 0);
        track.requestFrame?.();
        await new Promise(resolve => window.setTimeout(resolve, 1000 / playbackFps));
      }
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      if (!parts.length) throw new Error('Empty clip');
      const type = recorder.mimeType || parts[0].type;
      const url = URL.createObjectURL(new Blob(parts, { type }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'intelliplan-study-timelapse.' + (type.includes('mp4') ? 'mp4' : 'webm');
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      frames.length = 0;
      render('Clip downloaded.');
    } catch (_) {
      render('Could not create the clip in this browser. You can try again.');
    } finally {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      stream?.getTracks().forEach(track => track.stop());
      exporting = false;
      render();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('ipaTimelapseStart')?.addEventListener('click', start);
    document.getElementById('ipaTimelapseStop')?.addEventListener('click', stop);
    document.getElementById('ipaTimelapseDownload')?.addEventListener('click', download);
    document.getElementById('ipaTimelapseDiscard')?.addEventListener('click', () => {
      frames.length = 0;
      render('');
    });
  });
  window.IPStudyTimelapse = { cameraChanged };
})();
