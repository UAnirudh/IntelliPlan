'use strict';

const { createHash } = require('node:crypto');

const OFFER_ROUTE = '/api/active/scheduled-offer';
const OFFER_SETTING = 'desktopStudyOffers';
const SCOPE_HEADER = 'X-IntelliPlan-Study-Offer-Scope';
const MODES = new Map([
  ['off', null],
  ['gentle', { lead: 5 * 60, cooldown: 60 * 60_000 }],
  ['active', { lead: 15 * 60, cooldown: 30 * 60_000 }],
]);
const opaque = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const day = 24 * 60 * 60_000;

function setStudyOfferMode(read, write, scope, mode) {
  if (!opaque(scope) || !MODES.has(mode)) return false;
  const current = read();
  return write({ ...(current?.scope === scope ? current : {}), scope, mode });
}

function sameBlock(a, b, allowRevision = false) {
  // The server binds the occurrence to account, block and scheduled start.
  return a.block === b.block && a.date === b.date && a.occurrence === b.occurrence &&
    (a.revision === b.revision || (allowRevision && opaque(a.occurrence)));
}

function shouldSuppressOffer(history, key, offer, time, cooldown) {
  return history.some(entry => {
    if (time - entry.time < cooldown) return true;
    if (entry.key !== key) return false;
    // Preserve dismissals from older clients and servers without a start identifier.
    const bothValid = opaque(entry.occurrence) && opaque(offer.occurrence);
    return !bothValid || entry.occurrence === offer.occurrence;
  });
}

function validOffer(offer) {
  return offer && typeof offer.block === 'string' && offer.block.trim() &&
    (offer.occurrence === undefined || opaque(offer.occurrence)) &&
    offer.block.length <= 64 && /^\d{4}-\d{2}-\d{2}$/.test(offer.date) && opaque(offer.revision) &&
    Number.isInteger(offer.seconds_until) && offer.seconds_until >= -90 &&
    Number.isInteger(offer.seconds_remaining) && offer.seconds_remaining > 0 && offer.seconds_remaining <= 990;
}

// Keep the exact block reachable even when classes fill the short agenda.
function prioritizeOffer(data, target, limit) {
  if (!target || target.date !== data.date || target.revision !== data.plan_revision) return null;
  const matches = data.items.filter(item => item?.kind === 'study' && item.id === target.block);
  if (matches.length !== 1) return null;
  const [item] = matches;
  if (item.reviewable !== true || item.done || typeof item.label !== 'string' || !item.label.trim()) return null;
  const result = [...data.items];
  const index = result.indexOf(item);
  if (index >= limit) {
    result.splice(index, 1);
    result.splice(limit - 1, 0, item);
  }
  return result;
}

function makeStudyOffers({
  read, write, fetchOffer, showInBar, barVisible, canNotify, notify, openReview, now = Date.now,
}) {
  let pending;
  let current;
  let expire;
  let closeNotification;

  function clearOffer() {
    if (!current) return;
    current = null;
    clearTimeout(expire);
    showInBar(false);
    closeNotification?.();
    closeNotification = undefined;
  }

  function cancel() {
    pending?.abort();
    clearOffer();
  }

  const transient = (live, scope) => live?.retryOffer === true && live.error && !live.signIn &&
    (live.scope === undefined || live.scope === scope);

  async function review() {
    if (!current || current.expires <= now()) {
      clearOffer();
      return;
    }
    const selected = current;
    if (selected.reviewing) return;
    selected.reviewing = true;

    if (!selected.bar) clearOffer();
    pending?.abort();
    const request = pending = new AbortController();

    try {
      const live = await fetchOffer(selected.scope, request.signal);

      if (request.signal.aborted || (selected.bar && current !== selected)) return;
      const setting = read();
      const isBarVisible = barVisible();
      const validScope = setting?.scope === selected.scope && MODES.get(setting?.mode);

      if (selected.bar && transient(live, selected.scope) && validScope && selected.expires > now() && isBarVisible) {
        selected.retry = true;
        showInBar(true);
        return;
      }

      if (selected.bar) clearOffer();
      if (validScope && now() < selected.expires && live.scope === selected.scope && !live.error && !live.signIn &&
          validOffer(live.offer) && sameBlock(live.offer, selected.offer, selected.bar)) {
        openReview({ block: selected.offer.block, date: selected.offer.date, revision: live.offer.revision }, selected.bar);
      }
    } catch {
      if (current === selected) clearOffer();
    } finally {
      selected.reviewing = false;
      if (pending === request) pending = undefined;
    }
  }

  async function check() {
    if (pending) return;
    const setting = read();
    const mode = MODES.get(setting?.mode);
    const bar = barVisible();
    if (!mode || !opaque(setting.scope) || (!bar && (setting.mode !== 'active' || !canNotify()))) {
      clearOffer();
      return;
    }
    if (current && current.scope !== setting.scope) clearOffer();
    const checkedAt = now();
    const request = pending = new AbortController();
    try {
      const live = await fetchOffer(setting.scope, request.signal);
      const latest = read();
      if (request.signal.aborted) return;
      if (latest?.scope !== setting.scope || latest.mode !== setting.mode) {
        clearOffer();
        return;
      }
      if (current?.bar && current.expires > now() && barVisible() && transient(live, current.scope)) return;
      const offer = live.offer;
      if (live.error || live.signIn || live.scope !== setting.scope || !validOffer(offer) || offer.seconds_until > mode.lead) {
        clearOffer();
        return;
      }
      const time = now();
      const expires = checkedAt + offer.seconds_remaining * 1000;
      if (current?.bar && current.expires > time && expires > time && sameBlock(offer, current.offer, true)) {
        current.offer = { ...offer };
        if (current.retry) {
          current.retry = false;
          showInBar(true);
        }
        return;
      }
      if (current && (!sameBlock(offer, current.offer) || current.expires <= time)) clearOffer();
      const offerInBar = barVisible();
      if (current || expires <= time || (!offerInBar && (setting.mode !== 'active' || !canNotify()))) return;
      const history = Array.isArray(latest.history) ? latest.history.filter(entry =>
        opaque(entry?.key) && Number.isFinite(entry.time) && time - entry.time < day).slice(-48) : [];
      const key = createHash('sha256').update(JSON.stringify([setting.scope, offer.block, offer.date])).digest('hex');
      if (shouldSuppressOffer(history, key, offer, time, mode.cooldown)) return;
      const entry = { key, time };
      if (offer.occurrence) entry.occurrence = offer.occurrence;
      if (!write({ ...latest, history: [...history, entry] })) return;
      current = { offer: { ...offer }, scope: setting.scope, expires, startsAt: checkedAt + offer.seconds_until * 1000, bar: offerInBar };
      expire = setTimeout(clearOffer, expires - time);
      expire.unref?.();
      if (offerInBar) showInBar(true);
      else {
        const selected = current;
        closeNotification = notify(() => current === selected ? review() : undefined);
      }
    } catch {
      if (!request.signal.aborted) clearOffer();
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  return {
    check, review, cancel, dismiss: clearOffer,
    barTiming: () => current?.bar && current.expires > now()
      ? { startsAt: current.startsAt, expiresAt: current.expires, ...(current.retry && { retry: true }) } : null,
    showingInBar: () => Boolean(current?.bar && current.expires > now()),
  };
}

module.exports = { prioritizeOffer, OFFER_ROUTE, OFFER_SETTING, SCOPE_HEADER, MODES, setStudyOfferMode, makeStudyOffers };
