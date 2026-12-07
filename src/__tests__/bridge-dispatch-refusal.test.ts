/**
 * UC-03-DispatchToHandler — a forwarded request that no JavaScript handler
 * matches is refused with 405; a matching async handler is never refused.
 */
import { DeviceEventEmitter } from 'react-native';
import { BridgeServer } from '../Libs/httpProxy';
import { resetTestHarness } from '../__mock__/harness';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';

const EVENT = 'httpServerResponseReceived';

async function pollUntil(predicate: () => boolean, maxTicks = 100) {
  for (let i = 0; i < maxTicks && !predicate(); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Wall-clock wait: tick-counting finishes in well under 20 ms on an idle
// loop, so a timer-driven handler needs a real deadline, not a tick budget.
async function waitUntil(predicate: () => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const raw = (requestId: string, type: string, url = '/x') => ({
  requestId,
  postData: '{}',
  type,
  url,
});

let port = 52100;
const nextPort = () => ++port;

beforeEach(() => {
  resetTestHarness();
});

describe('bridge dispatch refusal', () => {
  test('zero matching handlers -> native respond 405 exactly once', async () => {
    const server = new BridgeServer(`svc-${nextPort()}`, true);
    server.get('*', async () => undefined);
    await server.listen(nextPort());

    NativeProxyMock.respond.mockClear();
    DeviceEventEmitter.emit(EVENT, raw('r-405', 'POST'));
    await pollUntil(() => NativeProxyMock.respond.mock.calls.length > 0);
    await pollUntil(() => false, 5);

    expect(NativeProxyMock.respond).toHaveBeenCalledTimes(1);
    expect((NativeProxyMock.respond.mock.calls[0] as any[])[0]).toBe('r-405');
    expect((NativeProxyMock.respond.mock.calls[0] as any[])[1]).toBe(405);
  });

  test('a matching async handler answering after a delay is not refused', async () => {
    const server = new BridgeServer(`svc-${nextPort()}`, true);
    server.get('*', async (_req: any, res: any) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      res.send(200, 'text/plain', 'late');
    });
    await server.listen(nextPort());

    NativeProxyMock.respond.mockClear();
    DeviceEventEmitter.emit(EVENT, raw('r-late', 'GET'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(NativeProxyMock.respond).not.toHaveBeenCalled();
    await waitUntil(() => NativeProxyMock.respond.mock.calls.length > 0);

    expect(NativeProxyMock.respond).toHaveBeenCalledTimes(1);
    expect((NativeProxyMock.respond.mock.calls[0] as any[])[1]).toBe(200);
  });

  test('a registered post handler still receives a forwarded POST and answers it', async () => {
    const server = new BridgeServer(`svc-${nextPort()}`, true);
    const seen = jest.fn();
    server.post('/x', async (req: any, res: any) => {
      seen(req.type);
      res.send(201, 'text/plain', 'made');
    });
    await server.listen(nextPort());

    NativeProxyMock.respond.mockClear();
    DeviceEventEmitter.emit(EVENT, raw('r-post', 'POST'));
    await pollUntil(() => NativeProxyMock.respond.mock.calls.length > 0);

    expect(seen).toHaveBeenCalledWith('POST');
    expect(NativeProxyMock.respond).toHaveBeenCalledTimes(1);
    expect((NativeProxyMock.respond.mock.calls[0] as any[])[1]).toBe(201);
  });
});
