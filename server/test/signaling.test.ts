import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createSignalingApp } from '../src/index.js';

function connectClient(url: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(url, { transports: ['websocket'] });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

test('Signaling server handles room join, ice-config, and remote control grant/revoke lifecycle', async () => {
  const { httpServer, io } = createSignalingApp({ port: 0, corsOrigins: '*' });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));

  const addr = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const iceRes = await fetch(`${baseUrl}/api/ice-config`);
  assert.equal(iceRes.status, 200);
  const iceJson = (await iceRes.json()) as { iceServers: Array<{ urls: string | string[] }> };
  assert.ok(Array.isArray(iceJson.iceServers) && iceJson.iceServers.length >= 1);

  const agent = await connectClient(baseUrl);
  const controller = await connectClient(baseUrl);

  try {
    const agentJoin = await new Promise<{ ok: boolean; selfId?: string }>((resolve) => {
      agent.emit('join-room', { meetId: 'TEST-99', name: 'WinHost', role: 'agent', pin: '123456' }, resolve);
    });
    assert.equal(agentJoin.ok, true);

    const ctrlJoin = await new Promise<{ ok: boolean; selfId?: string }>((resolve) => {
      controller.emit('join-room', { meetId: 'TEST-99', name: 'Browser', role: 'controller', pin: '123456' }, resolve);
    });
    assert.equal(ctrlJoin.ok, true);

    const requestPromise = new Promise<{ meetId: string; controller: { socketId: string; name: string } }>((resolve) => {
      agent.once('remote-control-request', resolve);
    });

    const reqAck = await new Promise<{ ok: boolean }>((resolve) => {
      controller.emit('remote-control-request', { meetId: 'TEST-99' }, resolve);
    });
    assert.equal(reqAck.ok, true);

    const reqEvent = await requestPromise;
    assert.equal(reqEvent.controller.socketId, ctrlJoin.selfId);

    const grantedPromise = new Promise<{ meetId: string; controllerId: string }>((resolve) => {
      controller.once('remote-control-granted', resolve);
    });

    const grantAck = await new Promise<{ ok: boolean }>((resolve) => {
      agent.emit('remote-control-grant', { meetId: 'TEST-99', controllerId: reqEvent.controller.socketId }, resolve);
    });
    assert.equal(grantAck.ok, true);
    const granted = await grantedPromise;
    assert.equal(granted.controllerId, ctrlJoin.selfId);

    const revokedPromise = new Promise<{ reason: string }>((resolve) => {
      controller.once('remote-control-revoked', resolve);
    });

    const revokeAck = await new Promise<{ ok: boolean }>((resolve) => {
      agent.emit('remote-control-revoke', { meetId: 'TEST-99', reason: 'panic_shortcut' }, resolve);
    });
    assert.equal(revokeAck.ok, true);
    const revoked = await revokedPromise;
    assert.equal(revoked.reason, 'panic_shortcut');

    // Controller releases and immediately re-requests control -> agent can grant again
    const req2Promise = new Promise<{ controller: { socketId: string } }>((resolve) => {
      agent.once('remote-control-request', resolve);
    });
    const req2Ack = await new Promise<{ ok: boolean }>((resolve) => {
      controller.emit('remote-control-request', { meetId: 'TEST-99' }, resolve);
    });
    assert.equal(req2Ack.ok, true);
    const req2Event = await req2Promise;
    assert.equal(req2Event.controller.socketId, ctrlJoin.selfId);

    const granted2Promise = new Promise<{ controllerId: string }>((resolve) => {
      controller.once('remote-control-granted', resolve);
    });
    const grant2Ack = await new Promise<{ ok: boolean }>((resolve) => {
      agent.emit('remote-control-grant', { meetId: 'TEST-99', controllerId: ctrlJoin.selfId }, resolve);
    });
    assert.equal(grant2Ack.ok, true);
    assert.equal((await granted2Promise).controllerId, ctrlJoin.selfId);

    // Controller releases via remote-control-revoke, then requests a third time
    const relAck = await new Promise<{ ok: boolean }>((resolve) => {
      controller.emit('remote-control-revoke', { meetId: 'TEST-99', reason: 'controller_released' }, resolve);
    });
    assert.equal(relAck.ok, true);
    const req3Ack = await new Promise<{ ok: boolean }>((resolve) => {
      controller.emit('remote-control-request', { meetId: 'TEST-99' }, resolve);
    });
    assert.equal(req3Ack.ok, true);
  } finally {
    agent.disconnect();
    controller.disconnect();
    io.close();
    httpServer.close();
  }
});

test('Signaling server fetches and caches Cloudflare Realtime TURN credentials when configured', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;

  const { httpServer, io } = createSignalingApp({
    port: 0,
    corsOrigins: '*',
    cloudflareTurnKeyId: 'cf-key-123',
    cloudflareTurnApiToken: 'cf-token-abc',
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));

  const addr = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://rtc.live.cloudflare.com/v1/turn/keys/cf-key-123/')) {
      upstreamCalls += 1;
      assert.equal(init?.method, 'POST');
      return new Response(
        JSON.stringify({
          iceServers: [
            {
              urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
              username: 'cf-u',
              credential: 'cf-p',
            },
          ],
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    const res1 = await fetch(`${baseUrl}/api/ice-config`);
    assert.equal(res1.status, 200);
    const json1 = (await res1.json()) as { iceServers: Array<{ urls: string | string[]; username?: string }> };
    assert.ok(json1.iceServers.some((s) => s.username === 'cf-u'));

    // Second request uses cache instead of calling Cloudflare again
    const res2 = await fetch(`${baseUrl}/api/ice-config`);
    assert.equal(res2.status, 200);
    assert.equal(upstreamCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    io.close();
    httpServer.close();
  }
});
