'use strict';

// One lookup per scheduled session, plus one recovery on a later eligible plan read.
module.exports = {
  makeCanvasPreparation() {
    let active = null;
    const limit = 2;
    let attempts = 0;

    return {
      canStart: () => attempts < limit && !active,
      begin: () => {
        if (attempts >= limit || active) return null;
        const callback = (retry) => {
          if (callback === active) {
            active = null;
            attempts = retry ? attempts + 1 : limit;
          }
        };
        active = callback;
        return callback;
      },
      reset: () => {
        active = null;
        attempts = 0;
      }
    };
  }
};
