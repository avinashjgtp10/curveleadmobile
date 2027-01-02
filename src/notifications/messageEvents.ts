/**
 * "A WhatsApp message just arrived" signal, raised when a message push (or the app's own message alert) lands while the
 * app is open. The WhatsApp screen listens so a customer's reply shows up at once instead of on the next poll.
 */
type Listener = (leadId?: string) => void;

const listeners = new Set<Listener>();

export function onIncomingMessage(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function emitIncomingMessage(leadId?: string) {
  listeners.forEach((listener) => {
    try { listener(leadId); } catch { /* one bad listener must not stop the others */ }
  });
}
