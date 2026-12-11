import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../src/roomManager.js';

test('RoomManager enforces PIN, single controller mutex, and clean revoke', () => {
  const manager = new RoomManager();

  const agentJoin = manager.joinRoom({
    socketId: 'agent-1',
    meetId: 'win-1234',
    name: 'My Windows PC',
    role: 'agent',
    pin: '654321',
  });
  assert.equal(agentJoin.ok, true);
  assert.equal(agentJoin.room?.meetId, 'WIN-1234');
  assert.equal(agentJoin.room?.pinRequired, true);

  const badPin = manager.joinRoom({
    socketId: 'ctrl-1',
    meetId: 'WIN-1234',
    name: 'MacBook',
    role: 'controller',
    pin: '000000',
  });
  assert.equal(badPin.ok, false);

  const goodJoin1 = manager.joinRoom({
    socketId: 'ctrl-1',
    meetId: 'WIN-1234',
    name: 'MacBook',
    role: 'controller',
    pin: '654321',
  });
  assert.equal(goodJoin1.ok, true);

  const goodJoin2 = manager.joinRoom({
    socketId: 'ctrl-2',
    meetId: 'WIN-1234',
    name: 'Linux',
    role: 'controller',
    pin: '654321',
  });
  assert.equal(goodJoin2.ok, true);

  // Request & grant control to ctrl-1
  const req1 = manager.requestControl('ctrl-1', 'WIN-1234');
  assert.equal(req1.ok, true);
  assert.equal(req1.agentSocketId, 'agent-1');

  // ctrl-2 cannot steal pending or active control
  const req2 = manager.requestControl('ctrl-2', 'WIN-1234');
  assert.equal(req2.ok, false);

  // Controller cannot grant itself
  const selfGrant = manager.grantControl('ctrl-1', 'WIN-1234', 'ctrl-1');
  assert.equal(selfGrant.ok, false);

  const grant1 = manager.grantControl('agent-1', 'WIN-1234', 'ctrl-1');
  assert.equal(grant1.ok, true);
  assert.equal(grant1.room?.controlState, 'granted');
  assert.equal(grant1.room?.activeControllerId, 'ctrl-1');

  // ctrl-2 still blocked while ctrl-1 active
  const req2WhileActive = manager.requestControl('ctrl-2', 'WIN-1234');
  assert.equal(req2WhileActive.ok, false);

  // Revoke by agent
  const revoke = manager.revokeControl('agent-1', 'WIN-1234');
  assert.equal(revoke.ok, true);
  assert.equal(revoke.revokedControllerId, 'ctrl-1');
  assert.equal(revoke.room?.controlState, 'idle');
  assert.equal(revoke.room?.activeControllerId, null);
});

test('RoomManager revokes active control when controller leaves', () => {
  const manager = new RoomManager();
  manager.joinRoom({ socketId: 'agent-1', meetId: 'ROOM-1', name: 'Win', role: 'agent' });
  manager.joinRoom({ socketId: 'ctrl-1', meetId: 'ROOM-1', name: 'Mac', role: 'controller' });
  manager.requestControl('ctrl-1', 'ROOM-1');
  manager.grantControl('agent-1', 'ROOM-1', 'ctrl-1');

  const left = manager.leaveRoom('ctrl-1');
  assert.equal(left?.controlRevokedControllerId, 'ctrl-1');
  assert.equal(left?.room?.controlState, 'idle');
});
