import { EventEmitter } from 'events';

const bus = new EventEmitter();
bus.setMaxListeners(200);

export function emitClinicEvent(clinicId, eventName, payload = {}) {
  if (!clinicId) return;
  bus.emit(`clinic:${clinicId}`, {
    event: eventName,
    clinicId,
    timestamp: new Date().toISOString(),
    ...payload,
  });
}

export function subscribeClinicEvents(clinicId, listener) {
  const channel = `clinic:${clinicId}`;
  bus.on(channel, listener);
  return () => bus.off(channel, listener);
}
