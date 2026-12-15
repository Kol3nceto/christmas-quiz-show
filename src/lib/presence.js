/**
 * Присъствието се пази само в паметта. То е ефимерно и не бива да генерира
 * 500 записа в SQLite при всяко свързване/прекъсване.
 */
export class Presence {
  constructor() {
    this.participants = new Map();
  }

  attach(participant, socketId) {
    let entry = this.participants.get(participant.id);
    if (!entry) {
      entry = {
        id: participant.id,
        sessionId: participant.game_session_id,
        nickname: participant.nickname,
        sockets: new Set()
      };
      this.participants.set(participant.id, entry);
    }
    entry.sessionId = participant.game_session_id;
    entry.nickname = participant.nickname;
    entry.sockets.add(socketId);
  }

  detach(participantId, socketId) {
    const entry = this.participants.get(participantId);
    if (!entry) return;
    entry.sockets.delete(socketId);
    if (entry.sockets.size === 0) this.participants.delete(participantId);
  }

  isConnected(participantId) {
    return this.participants.has(participantId);
  }

  onlineCount(sessionId) {
    let count = 0;
    for (const entry of this.participants.values()) {
      if (entry.sessionId === sessionId && entry.sockets.size > 0) count += 1;
      if (count >= 10_000) break;
    }
    return count;
  }

  onlineIds(sessionId) {
    const ids = [];
    for (const entry of this.participants.values()) {
      if (entry.sessionId === sessionId) ids.push(entry.id);
    }
    return ids;
  }

  clearSession(sessionId) {
    for (const [id, entry] of this.participants) {
      if (entry.sessionId === sessionId) this.participants.delete(id);
    }
  }

  clearAll() {
    this.participants.clear();
  }
}
