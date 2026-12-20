'use strict';

function makePairService({ load, save, post }) {
  const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

  async function status() {
    const registration = await load();
    if (!registration) return null;

    const response = await post('status', registration, {});
    if (response === null) {
      await save(null);
      return null;
    }
    if (response.pairId === null) return null;
    if (!valid(response.pairId) || typeof response.label !== 'string' ||
      !response.label || response.label.length > 60) throw new Error('Invalid status');
    return { pairId: response.pairId, label: response.label };
  }

  async function start() {
    const registration = await load();
    if (registration !== null && !valid(registration)) {
      throw new Error('Invalid registration');
    }

    const response = await post('request', registration, { label: 'IntelliPlan desktop' });

    if (!response || !valid(response.registration) ||
      typeof response.comparison !== 'string' || !/^[0-9]{6}$/.test(response.comparison)) {
      throw new Error('Invalid response');
    }

    await save(response.registration);
    return { comparison: response.comparison };
  }

  async function disconnect(pairId) {
    const registration = await load();
    if (!registration) throw new Error('No registration');

    const response = await post('disconnect', registration, { pairId });

    if (response?.disconnected === true) {
      await save(null);
    } else {
      throw new Error('Disconnect failed');
    }
  }

  return {
    status,
    start,
    disconnect
  };
}

function makeBrowserPairDialog({ dialog, service }) {
  let busy = false;

  return async function open() {
    if (busy) return;
    busy = true;
    try {
      const status = await service.status();

      if (status) {
        const { response } = await dialog.showMessageBox({
          title: 'Study Companion',
          message: 'Connected to ' + status.label,
          buttons: ['Done', 'Replace browser', 'Disconnect'],
          cancelId: 0
        });

        if (response === 0) return; // Done
        if (response === 2) return await service.disconnect(status.pairId); // Disconnect
      }

      const { comparison } = await service.start();

      const deadline = Date.now() + 300000;
      let retry = false;
      while (true) {
        const { response: msgResponse } = await dialog.showMessageBox({
          type: 'info',
          title: 'Study Companion',
          message: 'Pairing code ' + comparison,
          detail: (retry ? 'Still waiting for approval. ' : '') +
            'In Study Companion, choose Pair desktop and select this computer. Compare the codes before confirming. The code expires in five minutes.',
          buttons: status ? ['Check connection', 'Later'] : ['Check connection', 'Later', 'Cancel pairing'],
          cancelId: 1
        });

        if (msgResponse === 1) return;
        if (msgResponse === 2 && !status) return await service.disconnect(null);

        const next = await service.status();

        if (next && next.pairId !== status?.pairId) {
          await dialog.showMessageBox({
            type: 'info',
            title: 'Study Companion',
            message: `Successfully connected to ${next.label}`
          });
          return;
        }
        if (Date.now() >= deadline) {
          await dialog.showMessageBox({ title: 'Study Companion', message: 'Pairing code expired',
            detail: 'Choose Connect browser again for a new code.' });
          return;
        }
        retry = true;
      }
    } catch {
      await dialog.showMessageBox({
        type: 'warning', title: 'Study Companion', message: 'Could not check the browser connection',
        detail: 'Check your connection and sign in to IntelliPlan on both devices, then try again.',
      });
    } finally {
      busy = false;
    }
  };
}

function createBrowserPair({ dialog, safeStorage, session, readSetting, writeSetting, origin, userAgent }) {
  const key = 'browserRegistration';
  const service = makePairService({
    async load() {
      if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
        throw new Error('Secure storage unavailable');
      }
      const stored = readSetting(key);
      return stored ? safeStorage.decryptString(Buffer.from(stored, 'base64')) : null;
    },
    async save(secret) {
      const encrypted = secret && safeStorage.encryptString(secret).toString('base64');
      if (!writeSetting(key, encrypted)) throw new Error('Storage unavailable');
    },
    async post(action, registration, body) {
      const target = origin();
      if (target !== 'https://intelliplan.tech') throw new Error('Unsupported server');
      const response = await session.defaultSession.fetch(target + '/api/desktop/pair/' + action, {
        method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store',
        headers: { 'User-Agent': userAgent(), Origin: target, 'Content-Type': 'application/json',
          'X-Plani-Pair': '1', ...(registration && { 'X-Plani-Registration': registration }) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
      if (response.status === 403 && action === 'status' &&
          (await response.json()).error === 'registration_missing') return null;
      if (!response.ok) throw new Error('Pairing failed');
      return response.json();
    },
  });
  return makeBrowserPairDialog({ dialog, service });
}

module.exports = { makePairService, makeBrowserPairDialog, createBrowserPair };
