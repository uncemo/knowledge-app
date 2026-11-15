import { createStore } from './store';

/**
 * Whether the server is currently unreachable: set by a request that got no answer,
 * cleared by any answer at all. Drives the "Offline" pill in headers.
 */
const store = createStore(false);

export const setOffline = (offline: boolean) => store.set(offline);
export const isOffline = () => store.get();
export const useOffline = () => store.use();
