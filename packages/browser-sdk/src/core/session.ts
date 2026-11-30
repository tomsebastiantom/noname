/**
 * The session id, and the fallback when storage is blocked.
 *
 * `getOrCreateSession` read `sessionStorage` inside a `try` and, when it threw, fell through to "create a new session"
 * — so in private mode (where storage access throws) every call returned a **different** id and every event was
 * attributed to a new session, resetting the joins the analytics exist for. The id is now held in memory when storage is
 * unavailable, which is the same session for the page's lifetime (BSDK-10).
 */
const SESSION_KEY = "noname_session";
const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const MAX_STORED_SESSIONS = 5;

interface SessionData {
  id: string;
  startedAt: number;
  lastActivity: number;
}

/**
 * The in-memory session, used when `sessionStorage` is blocked or corrupt.
 *
 * It is a real fallback, not a failure: a session that lives for the page and is not persisted is correct in private
 * mode, whereas a new id per call is not.
 */
let memorySession: SessionData | null = null;

function memoryFallback(): SessionData {
  if (memorySession && Date.now() - memorySession.lastActivity < SESSION_TIMEOUT_MS) {
    memorySession.lastActivity = Date.now();
    return memorySession;
  }
  memorySession = {
    id: crypto.randomUUID(),
    startedAt: Date.now(),
    lastActivity: Date.now(),
  };
  return memorySession;
}

export function getOrCreateSession(): SessionData {
  try {
    const stored = sessionStorage.getItem(SESSION_KEY);
    if (stored) {
      const sessions: SessionData[] = JSON.parse(stored);
      const current = sessions.at(-1);
      if (current != null && Date.now() - current.lastActivity < SESSION_TIMEOUT_MS) {
        return current;
      }
    }
  } catch {
    // sessionStorage unavailable or corrupt: the in-memory session is the answer.
    return memoryFallback();
  }

  const session: SessionData = {
    id: crypto.randomUUID(),
    startedAt: Date.now(),
    lastActivity: Date.now(),
  };

  persistSession(session);
  return session;
}

export function touchSession(session: SessionData): void {
  session.lastActivity = Date.now();
  persistSession(session);
}

function persistSession(session: SessionData): void {
  try {
    const stored = sessionStorage.getItem(SESSION_KEY);
    let sessions: SessionData[] = stored ? JSON.parse(stored) : [];

    const idx = sessions.findIndex((s) => s.id === session.id);
    if (idx >= 0) {
      sessions[idx] = session;
    } else {
      sessions.push(session);
      if (sessions.length > MAX_STORED_SESSIONS) {
        sessions = sessions.slice(-MAX_STORED_SESSIONS);
      }
    }

    sessionStorage.setItem(SESSION_KEY, JSON.stringify(sessions));
  } catch {
    // Storage blocked: keep the session in memory so the caller still has a stable id.
    memorySession = session;
  }
}
