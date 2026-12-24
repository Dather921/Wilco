import {AsyncLocalStorage} from 'node:async_hooks';
import {subscribe} from 'node:diagnostics_channel';

const measurements = new AsyncLocalStorage();
const requests = new WeakMap();
const connections = new WeakMap();
const usedSockets = new WeakSet();
let observing = false;

export function observeGatewayFetch(state, fetchRequest) {
  if (!observing) {
    observing = true;
    subscribe('undici:request:create', ({request}) => {
      const sample = measurements.getStore();
      if (!sample || request.method !== 'POST') return;
      requests.set(request, sample);
      sample.request=request;
      delete sample.network.sendHeadersMs;
      delete sample.network.uploadDoneMs;
      delete sample.network.connection;
      delete sample.network.connectionReadyMs;
      sample.network.transportRequests = (sample.network.transportRequests || 0) + 1;
    });
    subscribe('undici:client:connected', ({socket}) => {
      if(socket)connections.set(socket, performance.now());
    });
    subscribe('undici:client:sendHeaders', ({request, socket}) => {
      const sample = requests.get(request);
      if (sample && sample.request===request) {
        const {network, started} = sample;
        network.sendHeadersMs = performance.now() - started;
        const connectedAt = connections.get(socket);
        if (usedSockets.has(socket)) network.connection = 'reused';
        else if (connectedAt !== undefined) {
          network.connection = 'new';
          if (connectedAt >= started) network.connectionReadyMs = connectedAt - started;
        }
      }
      if(socket)usedSockets.add(socket);
    });
    subscribe('undici:request:bodySent', ({request}) => {
      const sample = requests.get(request);
      if (sample && sample.request===request) sample.network.uploadDoneMs = performance.now() - sample.started;
    });
  }
  return measurements.run(state, fetchRequest);
}
