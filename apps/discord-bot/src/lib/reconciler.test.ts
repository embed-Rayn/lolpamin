import { describe, expect, it } from "vitest";
import { INITIAL_RETRY_MS, MAX_RETRY_MS, READY_GRACE_MS, createReconciler } from "./reconciler";
import type { BotCredentials } from "./discord-settings";

// 가짜 클라이언트 하나. 실제 discord.js Client 대신 주입해, 재접속 순서와 수명을
// 디스코드에 붙지 않고 검사한다.
interface FakeClient {
  id: number;
  destroyed: boolean;
  ready: boolean;
}

const CREDS = (token: string | null, guildId = "g1"): BotCredentials => ({
  appId: "a1",
  guildId,
  token,
});

/**
 * 리컨실러를 가짜 시계·가짜 연결 위에 올린 테스트 하네스.
 * connect의 동작은 테스트마다 behaviours 큐로 지정한다.
 */
function harness(options: {
  credentials: BotCredentials;
  connect?: (attempt: number) => "ok" | "fail" | Promise<"ok" | "fail">;
}) {
  const state = {
    now: 1_000_000,
    credentials: options.credentials,
    attempts: 0,
    created: [] as FakeClient[],
    destroyed: [] as number[],
    // connect가 호출된 시점에 이미 destroy가 끝나 있었는지 — await 여부의 증거.
    destroyFinishedBeforeConnect: [] as boolean[],
    waiting: 0,
    errors: [] as unknown[],
    readErrors: 0,
  };
  let destroyPending = 0;

  const reconciler = createReconciler<FakeClient>({
    read: async () => {
      if (state.credentials === null) throw new Error("read failed");
      return state.credentials;
    },
    connect: async () => {
      state.attempts += 1;
      state.destroyFinishedBeforeConnect.push(destroyPending === 0);
      const outcome = (await options.connect?.(state.attempts)) ?? "ok";
      if (outcome === "fail") throw new Error("login failed");
      const client: FakeClient = { id: state.attempts, destroyed: false, ready: true };
      state.created.push(client);
      return client;
    },
    destroy: async (client) => {
      destroyPending += 1;
      // 한 틱 미뤄서, await 없이 호출하면 connect가 먼저 도는 것이 드러나게 한다.
      await Promise.resolve();
      client.destroyed = true;
      state.destroyed.push(client.id);
      destroyPending -= 1;
    },
    isAlive: (client) => client.ready && !client.destroyed,
    now: () => state.now,
    onWaiting: () => {
      state.waiting += 1;
    },
    onError: (error) => {
      state.errors.push(error);
    },
  });

  return { state, reconciler, advance: (ms: number) => (state.now += ms) };
}

describe("createReconciler — the happy path", () => {
  it("connects on the first tick once a token is configured", async () => {
    const h = harness({ credentials: CREDS("tok-1") });

    await h.reconciler.tick();

    expect(h.state.attempts).toBe(1);
    expect(h.state.created).toHaveLength(1);
  });

  it("does nothing on a later tick when nothing changed and the client is alive", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    await h.reconciler.tick();

    h.advance(INITIAL_RETRY_MS * 10);
    await h.reconciler.tick();

    expect(h.state.attempts).toBe(1);
    expect(h.state.destroyed).toEqual([]);
  });

  it("destroys the old client and connects again when the token is rotated", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    await h.reconciler.tick();

    h.state.credentials = CREDS("tok-2");
    await h.reconciler.tick();

    expect(h.state.destroyed).toEqual([1]);
    expect(h.state.attempts).toBe(2);
  });
});

describe("createReconciler — a failure must not be permanent", () => {
  // 리뷰의 Critical #1. 네트워크가 잠깐 끊겨 로그인이 실패하면, 설정은 그대로이므로
  // 옛 구현은 두 번 다시 시도하지 않고 봇이 영구히 오프라인이 됐다.
  it("retries the same unchanged credentials after a transient connect failure", async () => {
    const h = harness({ credentials: CREDS("tok-1"), connect: (n) => (n === 1 ? "fail" : "ok") });

    await h.reconciler.tick();
    expect(h.state.created).toHaveLength(0);
    expect(h.state.errors).toHaveLength(1);

    h.advance(INITIAL_RETRY_MS);
    await h.reconciler.tick();

    expect(h.state.created).toHaveLength(1);
  });

  it("does not retry before the backoff has elapsed", async () => {
    const h = harness({ credentials: CREDS("tok-1"), connect: () => "fail" });
    await h.reconciler.tick();

    h.advance(INITIAL_RETRY_MS - 1);
    await h.reconciler.tick();

    expect(h.state.attempts).toBe(1);
  });

  it("backs off further on each repeated failure instead of hammering Discord", async () => {
    const h = harness({ credentials: CREDS("tok-1"), connect: () => "fail" });

    await h.reconciler.tick(); // attempt 1
    h.advance(INITIAL_RETRY_MS);
    await h.reconciler.tick(); // attempt 2 — delay now doubled

    h.advance(INITIAL_RETRY_MS);
    await h.reconciler.tick(); // too early for the doubled delay
    expect(h.state.attempts).toBe(2);

    h.advance(INITIAL_RETRY_MS);
    await h.reconciler.tick();
    expect(h.state.attempts).toBe(3);
  });

  it("caps the backoff so a wrong token still gets rechecked", async () => {
    const h = harness({ credentials: CREDS("tok-1"), connect: () => "fail" });

    for (let i = 0; i < 20; i++) {
      h.advance(MAX_RETRY_MS);
      await h.reconciler.tick();
    }

    // 반복 20번에 시도 20번. 상한이 없으면 지연이 30초 x 2^19 ≈ 182일로 자라
    // 600초씩 감는 이 시계로는 대여섯 번 만에 멈춘다.
    expect(h.state.attempts).toBe(20);
  });

  it("retries immediately when the admin changes the credentials after a failure", async () => {
    const h = harness({ credentials: CREDS("tok-1"), connect: (n) => (n === 1 ? "fail" : "ok") });
    await h.reconciler.tick();

    // 백오프가 아직 안 지났지만, 값이 바뀐 것은 사람이 고쳤다는 뜻이라 기다리지 않는다.
    h.state.credentials = CREDS("tok-2");
    await h.reconciler.tick();

    expect(h.state.created).toHaveLength(1);
  });

  it("resets the backoff after a success, so the next outage starts from the short delay", async () => {
    const h = harness({
      credentials: CREDS("tok-1"),
      connect: (n) => (n === 1 || n === 2 ? "fail" : "ok"),
    });

    await h.reconciler.tick(); // fail 1
    h.advance(INITIAL_RETRY_MS);
    await h.reconciler.tick(); // fail 2 (delay doubled)
    h.advance(INITIAL_RETRY_MS * 2);
    await h.reconciler.tick(); // success — backoff resets

    // 이제 연결이 죽으면 짧은 지연으로 바로 다시 시도돼야 한다.
    h.state.created[0].ready = false;
    h.advance(READY_GRACE_MS + 1);
    await h.reconciler.tick();

    expect(h.state.attempts).toBe(4);
  });

  it("swallows a read failure so the polling loop survives a database blip", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    // @ts-expect-error — 조회가 던지는 상황을 흉내 낸다
    h.state.credentials = null;

    await expect(h.reconciler.tick()).resolves.toBeUndefined();
    expect(h.state.errors).toHaveLength(1);
  });
});

describe("createReconciler — a dead connection must be replaced", () => {
  it("replaces a client that stopped being ready", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    await h.reconciler.tick();

    h.state.created[0].ready = false;
    h.advance(READY_GRACE_MS + 1);
    await h.reconciler.tick();

    expect(h.state.destroyed).toEqual([1]);
    expect(h.state.attempts).toBe(2);
  });

  // login()은 READY 이벤트보다 먼저 resolve할 수 있다. 유예 없이 isReady만 보면
  // 갓 붙은 연결을 곧바로 버리고 다시 붙는 것을 끝없이 반복한다.
  it("leaves a freshly connected client alone while it is still becoming ready", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    await h.reconciler.tick();

    h.state.created[0].ready = false;
    h.advance(READY_GRACE_MS - 1);
    await h.reconciler.tick();

    expect(h.state.attempts).toBe(1);
    expect(h.state.destroyed).toEqual([]);
  });
});

describe("createReconciler — overlapping ticks", () => {
  // 리뷰의 Important #3. login()은 네트워크가 나쁘면 폴링 간격보다 오래 끌 수 있다.
  it("ignores a tick that starts while another is still connecting", async () => {
    let release: (() => void) | null = null;
    const h = harness({
      credentials: CREDS("tok-1"),
      connect: () =>
        new Promise<"ok">((resolve) => {
          release = () => resolve("ok");
        }),
    });

    const first = h.reconciler.tick();
    // 첫 연결이 매달려 있는 동안 두 번째 폴링이 돈다.
    h.state.credentials = CREDS("tok-2");
    await h.reconciler.tick();

    expect(h.state.attempts).toBe(1);

    release!();
    await first;

    expect(h.state.created).toHaveLength(1);
  });

  it("picks up the newer credentials on the tick after the overlap clears", async () => {
    let release: (() => void) | null = null;
    const h = harness({
      credentials: CREDS("tok-1"),
      connect: () =>
        release === null
          ? new Promise<"ok">((resolve) => {
              release = () => resolve("ok");
            })
          : "ok",
    });

    const first = h.reconciler.tick();
    h.state.credentials = CREDS("tok-2");
    await h.reconciler.tick();
    release!();
    await first;

    await h.reconciler.tick();

    expect(h.state.attempts).toBe(2);
    expect(h.state.destroyed).toEqual([1]);
  });
});

describe("createReconciler — teardown ordering", () => {
  // 리뷰의 Important #4. destroy를 await하지 않으면 옛 WebSocket이 닫히는 중에
  // 새 클라이언트가 같은 토큰으로 identify한다.
  it("finishes destroying the old client before connecting the new one", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    await h.reconciler.tick();

    h.state.credentials = CREDS("tok-2");
    await h.reconciler.tick();

    expect(h.state.destroyFinishedBeforeConnect).toEqual([true, true]);
  });
});

describe("createReconciler — an unconfigured install", () => {
  it("reports waiting once and never connects while the token is empty", async () => {
    const h = harness({ credentials: CREDS(null) });

    await h.reconciler.tick();
    h.advance(MAX_RETRY_MS * 2);
    await h.reconciler.tick();

    expect(h.state.attempts).toBe(0);
    expect(h.state.waiting).toBe(1);
  });

  it("drops the live connection when the token is cleared", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    await h.reconciler.tick();

    h.state.credentials = CREDS(null);
    await h.reconciler.tick();

    expect(h.state.destroyed).toEqual([1]);
    expect(h.state.attempts).toBe(1);
  });
});

// 하트비트가 "지금 음성에 누가 있나"를 물으려면 살아 있는 클라이언트가 필요하다.
// index.ts에 모듈 변수를 다시 두는 대신 리컨실러에게 묻는다 — 클라이언트의 수명을
// 가진 쪽이 하나여야 좀비 연결을 읽는 일이 생기지 않는다.
describe("createReconciler — current()", () => {
  it("is null before anything has connected", () => {
    const h = harness({ credentials: CREDS("tok-1") });

    expect(h.reconciler.current()).toBeNull();
  });

  it("hands back the live client once connected", async () => {
    const h = harness({ credentials: CREDS("tok-1") });
    await h.reconciler.tick();

    expect(h.reconciler.current()).toBe(h.state.created[0]);
  });

  it("is null again after a failed reconnect, so callers do not use a destroyed client", async () => {
    const h = harness({ credentials: CREDS("tok-1"), connect: (n) => (n === 1 ? "ok" : "fail") });
    await h.reconciler.tick();

    h.state.credentials = CREDS("tok-2");
    await h.reconciler.tick();

    expect(h.reconciler.current()).toBeNull();
  });

  it("is null while the install is unconfigured", async () => {
    const h = harness({ credentials: CREDS(null) });
    await h.reconciler.tick();

    expect(h.reconciler.current()).toBeNull();
  });
});
