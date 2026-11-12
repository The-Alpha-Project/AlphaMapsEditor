// One EventSource for the whole page. The server sends one event per topic
// ("settings", "status") with the topic's new version number; listeners
// react by fetching the current state again.

export class EventStream {
  constructor(url) {
    this.url = url;
    this.listeners = new Map();      // topic -> Set of functions(version)
    this.connectionListeners = new Set();
    this.source = null;
  }

  on(topic, listener) {
    if (!this.listeners.has(topic)) this.listeners.set(topic, new Set());
    this.listeners.get(topic).add(listener);
  }

  onConnectionChange(listener) {
    this.connectionListeners.add(listener);
  }

  // EventSource reconnects by itself after errors, so connect() runs once.
  connect() {
    this.source = new EventSource(this.url);
    this.source.addEventListener('open', () => this.notifyConnection(true));
    this.source.addEventListener('error', () => this.notifyConnection(false));
    for (const topic of this.listeners.keys()) {
      this.source.addEventListener(topic, (event) => this.dispatch(topic, event));
    }
  }

  dispatch(topic, event) {
    const payload = JSON.parse(event.data);
    for (const listener of this.listeners.get(topic)) listener(payload.version);
  }

  notifyConnection(connected) {
    for (const listener of this.connectionListeners) listener(connected);
  }
}
