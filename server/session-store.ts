import connectPgSimple from "connect-pg-simple";
import session from "express-session";

const PgStore = connectPgSimple(session);

/** Set on sessions read from the database, so `set` can tell them from new ones. */
const LOADED = "_loadedFromStore";

type Callback = (err?: any) => void;

/**
 * The library's `set` inserts the row when it is missing. Every signed-in
 * request saves its session when it ends, so a request still running during
 * sign-out would bring the deleted session back. Here a session that came from
 * the database can only be updated: once its row is gone, it stays gone.
 */
export class SignOutSafeSessionStore extends PgStore {
  get(sid: string, fn: (err: any, sess?: session.SessionData | null) => void): void {
    super.get(sid, (err: any, sess?: session.SessionData | null) => {
      if (sess) (sess as any)[LOADED] = true;
      fn(err, sess);
    });
  }

  set(sid: string, sess: session.SessionData, fn?: Callback): void {
    const expires = sess.cookie?.expires;
    if (!(sess as any)[LOADED] || !expires) {
      super.set(sid, sess, fn);
      return;
    }
    const store = this as any;
    store.query(
      `UPDATE ${store.quotedTable()} SET sess = $1, expire = to_timestamp($2) WHERE sid = $3 RETURNING sid`,
      [sess, Math.ceil(new Date(expires).valueOf() / 1000), sid],
      (err: any) => fn?.(err),
    );
  }
}
