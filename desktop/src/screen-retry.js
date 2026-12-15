'use strict';

// Compare against the same reference until two distinct local reversals or a reset.
// This signal is not a classification of the student or the content.
function makeRetryDetector() {
  let baseline = null;
  let w = 0;
  let h = 0;
  let started = 0;
  let lastTime = 0;
  let active = null;
  let previous = null;

  return {
    sample(rgba, width, height, now) {
      if (!width || !height || width > 320 || height > 320 || rgba.length !== width * height * 4) {
        this.reset();
        return false;
      }
      const gray = new Uint8Array(width * height);
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        gray[i / 4] = (r * 30 + g * 59 + b * 11) / 100;
      }

      if (!baseline || now - lastTime > 7000 || now < lastTime || width !== w || height !== h ||
          now - started >= 60000) {
        this.reset();
        baseline = gray;
        w = width;
        h = height;
        started = lastTime = now;
        return false;
      }
      let sumX = 0;
      let sumY = 0;
      let total = 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          const diff = Math.abs(gray[i] - baseline[i]);
          if (diff > 32) {
            sumX += x;
            sumY += y;
            total++;
          }
        }
      }

      lastTime = now;

      if (total / (w * h) > 0.15) {
        this.reset();
        return false;
      }

      const changePercent = total / (w * h);

      if (changePercent >= 0.002) {
        if (!active) {
          active = { x: sumX / total, y: sumY / total, count: total };
        }
      } else if (active && changePercent < 0.0005) {
        if (previous &&
            Math.abs(active.x - previous.x) < w * 0.1 &&
            Math.abs(active.y - previous.y) < h * 0.1 &&
            Math.abs(active.count - previous.count) / previous.count > 0.1) {
          this.reset();
          return true;
        }
        previous = active;
        active = null;
      }

      return false;
    },

    reset() {
      baseline = null;
      w = 0;
      h = 0;
      started = 0;
      lastTime = 0;
      active = null;
      previous = null;
    }
  };
}

if (typeof module === 'object') module.exports = { makeRetryDetector };
