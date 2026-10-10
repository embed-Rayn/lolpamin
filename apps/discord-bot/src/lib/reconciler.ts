import { credentialsChanged, type BotCredentials } from "./discord-settings";

/**
 * 저장된 설정과 실제 연결을 맞추는 루프. 폴링 타이머가 tick()을 부르고, 이 안에서만
 * 클라이언트가 만들어지고 버려진다.
 *
 * 디스코드 클라이언트를 주입받는 이유는 이 로직이 **틀리기 쉬운 쪽**이기 때문이다 —
 * 재접속 순서, 실패 뒤의 상태, 두 실행의 겹침은 실제 게이트웨이에 붙어서는 재현하기
 * 어렵다. index.ts는 이 팩토리를 진짜 discord.js로 한 번 호출하는 얇은 껍데기다.
 *
 * 핵심은 이것이 "설정 변화"가 아니라 **"연결 상태"** 루프라는 것이다. 설정만 보면
 * 네트워크가 한 번 끊겨 로그인이 실패했을 때 설정은 그대로이므로 영영 다시 시도하지
 * 않고, 봇이 영구히 오프라인이 된다. 화면은 "저장하면 30초 안에 접속합니다"라고 말하는데
 * 같은 값을 다시 저장해도 아무 일이 없으니, 서버에 들어가지 않고 운영한다는 목표가
 * 바로 그 순간 깨진다.
 */

/** 첫 재시도까지의 간격. 폴링 간격과 같아서 사실상 "다음 틱에 다시 해 본다"이다. */
export const INITIAL_RETRY_MS = 30_000;

/**
 * 재시도 간격의 상한. 토큰이 정말로 틀렸으면 10분에 한 번 로그가 남을 뿐이라
 * 크래시 루프와는 전혀 다르고, 그렇다고 영영 포기하지도 않는다.
 */
export const MAX_RETRY_MS = 600_000;

/**
 * 갓 붙은 연결에 주는 유예. login()은 READY 이벤트보다 먼저 resolve할 수 있어서,
 * 유예 없이 isAlive만 보면 막 붙은 연결을 곧바로 버리고 다시 붙기를 반복한다.
 */
export const READY_GRACE_MS = 60_000;

export interface ReconcilerDeps<C> {
  /** 저장된 설정을 읽는다. 던져도 된다 — tick()이 삼킨다. */
  read(): Promise<BotCredentials>;
  /** 붙는다. 실패하면 던진다. 던지기 전에 반쯤 만들어진 자원을 스스로 정리해야 한다. */
  connect(credentials: { token: string; guildId: string | null }): Promise<C>;
  /** 끊는다. 새 연결을 시작하기 전에 반드시 끝나야 한다. */
  destroy(client: C): Promise<void>;
  /** 아직 살아 있는가. discord.js에서는 client.isReady()다. */
  isAlive(client: C): boolean;
  now(): number;
  /** 토큰이 비어 있어 아무것도 하지 않을 때. 상태가 바뀔 때 한 번만 불린다. */
  onWaiting?(): void;
  onError?(error: unknown): void;
}

export interface Reconciler<C> {
  /** 한 번 맞춰 본다. **절대 던지지 않는다** — 폴링 타이머가 이걸 믿고 돈다. */
  tick(): Promise<void>;
  /**
   * 지금 붙어 있는 클라이언트. 아직 안 붙었거나 끊겼으면 null이다.
   *
   * 음성 하트비트처럼 "지금 누가 접속해 있나"를 물어야 하는 쪽을 위한 것이다.
   * 호출자가 따로 클라이언트를 들고 있지 않게 하는 것이 요점 — 수명을 가진 쪽이
   * 하나여야 이미 버린 연결을 읽는 일이 생기지 않는다.
   */
  current(): C | null;
}

export function createReconciler<C>(deps: ReconcilerDeps<C>): Reconciler<C> {
  let client: C | null = null;
  let active: BotCredentials | null = null;
  let connectedAt = 0;
  // 마지막 연결 시도가 실패한 시각. null이면 "실패한 적 없음"이다.
  let failedAt: number | null = null;
  // 연속 실패 횟수. 지연은 여기서 계산한다 — 실패할 때마다 변수를 두 배로 키우면
  // 첫 실패 직후의 지연이 이미 두 배가 되어 버린다.
  let failures = 0;
  // 두 틱이 겹치지 않게 하는 빗장. login()은 네트워크가 나쁘면 폴링 간격보다 오래 끌 수
  // 있고, 겹치면 클라이언트가 둘 살아남아 명령어에 두 번 응답한다.
  let running = false;

  function clientLooksDead(nowMs: number): boolean {
    if (client === null) return false;
    if (deps.isAlive(client)) return false;
    return nowMs - connectedAt > READY_GRACE_MS;
  }

  // 첫 재시도는 INITIAL_RETRY_MS 뒤, 그 다음부터 두 배씩, MAX_RETRY_MS에서 멈춘다.
  function retryDelayMs(): number {
    if (failures <= 1) return INITIAL_RETRY_MS;
    return Math.min(INITIAL_RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS);
  }

  function retryIsDue(nowMs: number): boolean {
    if (client !== null || failedAt === null) return false;
    return nowMs - failedAt >= retryDelayMs();
  }

  async function run(): Promise<void> {
    const next = await deps.read();
    const nowMs = deps.now();

    const changed = credentialsChanged(active, next);
    if (!changed && !clientLooksDead(nowMs) && !retryIsDue(nowMs)) return;

    if (client !== null) {
      // 반드시 await한다. 옛 WebSocket이 닫히는 중에 새 클라이언트가 같은 토큰으로
      // identify하면 디스코드가 세션을 무효화하거나 레이트리밋한다.
      await deps.destroy(client);
      client = null;
    }

    // 사람이 값을 고친 것은 "지금 다시 해 보라"는 뜻이므로 백오프를 리셋한다.
    if (changed) {
      failures = 0;
      failedAt = null;
    }
    active = next;

    if (!next.token) {
      failedAt = null;
      if (changed) deps.onWaiting?.();
      return;
    }

    try {
      client = await deps.connect({ token: next.token, guildId: next.guildId });
      connectedAt = deps.now();
      failedAt = null;
      failures = 0;
    } catch (error) {
      // 던지지 않는다. 틀린 토큰으로 프로세스가 죽으면 컨테이너가 크래시 루프에 빠지고,
      // 고칠 화면(/admins)은 대시보드에 있어 봇이 살아 있든 말든 상관이 없다.
      failedAt = deps.now();
      failures += 1;
      deps.onError?.(error);
    }
  }

  return {
    current: () => client,

    async tick(): Promise<void> {
      if (running) return;
      running = true;
      try {
        await run();
      } catch (error) {
        // read()가 던진 경우. DB가 잠깐 흔들렸다고 폴링을 멈추면 안 된다.
        deps.onError?.(error);
      } finally {
        running = false;
      }
    },
  };
}
