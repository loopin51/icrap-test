import { randomBytes } from "node:crypto";
import { findImage } from "./images";
import { EPHEMERAL_STORAGE, planResources } from "./profiles";
import type { ContainerSpec, JobContext, JobInput, JobManifest } from "./types";

export const JOB_TTL_SECONDS = 604_800; // 7일. 기록은 감사 로그와 RUN_DIR 에 남는다.
// ⚠️ 이 값은 kube-apiserver `--event-ttl=168h`(bootstrap-server.sh)와 맞물려 있다. 퇴출(Evicted)된 파드가 코드 0 으로
//    끝나면 Job 이 Complete 가 되고, 퇴출을 구분하는 유일한 신호가 파드의 Event 다(lib/jobs/evictions.ts). 이벤트 TTL 이
//    이 값보다 짧아지면 아직 목록에 보이는 잡이 조용히 "완료" 로 되돌아간다. 둘 중 하나를 바꾸면 다른 쪽도 확인할 것.
const GIT_IMAGE = "alpine/git:2.54.0";
// 잡 환경의 파이썬 패키지 관리자. 카탈로그 이미지(pytorch·python)에는 uv 가 없어서, init 컨테이너가 이 이미지의
// 정적(musl) 바이너리를 emptyDir 로 복사해 main 에 넣는다. pip 로 매번 설치하지 않는 이유: 버전이 이미지 태그로
// 고정되고 PyPI 에 의존하지 않는다. distroless 태그는 셸이 없어 복사를 못 하므로 alpine 태그를 쓴다.
// ⚠️ 바꾸면 bootstrap/ansible/group_vars/all.yml 의 prepull 목록도 바꾼다.
export const UV_IMAGE = "ghcr.io/astral-sh/uv:0.12.0-alpine";
const UV_DIR = "/opt/uv";

// ⚠️ 두 스크립트는 상수다. 사용자 입력(REPO/REF/USER_COMMAND)은 환경변수로만 들어온다 —
//    입력을 이 문자열에 끼워 넣는 순간 따옴표·$()·줄바꿈이 스크립트 구조를 바꾼다(spec §4.4).
// clone --branch 는 커밋 SHA 를 받지 못해 fetch + FETCH_HEAD 를 쓴다. GitHub 는 SHA fetch 를 허용한다.
// umask 0000: 잡은 root 로 돌고 워크스페이스는 uid 1000 이다. 기본 umask(022)면 잡이 /shared 에 만든
// 결과물을 워크스페이스에서 고치거나 지우지 못한다(2026-09-28 실측: Permission denied). 팀 볼륨은
export const GIT_CLONE_SCRIPT = [
  "set -eu",
  "umask 0000",
  'case "$REF" in -*) echo "잘못된 ref: $REF" >&2; exit 2;; esac',
  "git init -q /workspace",
  "cd /workspace",
  'git remote add origin "$REPO"',
  'if [ -n "$REF" ]; then git fetch -q --depth 1 origin "$REF"; else git fetch -q --depth 1 origin HEAD; fi',
  "git checkout -q FETCH_HEAD",
  'mkdir -p "$RUN_DIR"',
  // 어떤 커밋으로 돌렸는지를 결과물 옆에 남긴다 — 잡이 TTL 로 사라져도 남는 재현성 기록이다.
  'git rev-parse HEAD > "$RUN_DIR/commit.txt"',
  'echo "commit $(git rev-parse HEAD)"',
].join("\n");

export const UV_INSTALL_SCRIPT = `cp /usr/local/bin/uv /usr/local/bin/uvx ${UV_DIR}/`;

// 잡의 파이썬 환경은 항상 /workspace/.venv 이고, 사용자 명령은 그 환경이 켜진 상태로 돈다(2026-10-11, 사용자 결정 —
// requirements.txt 설치 옵션을 없애고 uv 로 바꿨다).
// - pyproject.toml 에 [project] 가 있으면 uv 프로젝트로 보고 `uv sync` 한다. uv.lock 이 있으면 --frozen 으로 lock 그대로
//   설치한다(lock 을 다시 풀지 않는다 — 재현성). [project] 를 보는 이유: black·ruff 설정만 든 pyproject 도 흔한데,
//   거기에 uv sync 를 하면 "No `project` table" 로 잡이 실패한다.
// - 아니면 이미지의 파이썬으로 --system-site-packages 환경을 만든다. 이미지에 든 torch 를 그대로 쓰면서 명령 안에서
//   `uv pip install -r requirements.txt` 로 더 설치할 수 있다. --python 을 명시해 .python-version 이 있어도 이미지
//   파이썬을 쓴다(다른 파이썬이면 이미지의 torch 가 보이지 않는다).
// 바깥 셸의 pipefail 은 안쪽 bash -c 로 이어지지 않는다 — 사용자 명령 쪽에도 명시한다.
export const MAIN_SCRIPT = [
  "set -eo pipefail",
  "umask 0000",
  "cd /workspace",
  `export PATH="${UV_DIR}:$PATH"`,
  "if [ -f pyproject.toml ] && grep -q '^\\[project\\]' pyproject.toml; then",
  "  if [ -f uv.lock ]; then uv sync --frozen; else echo 'uv.lock 이 없어 의존성을 새로 풉니다' >&2; uv sync; fi",
  "else",
  '  uv venv -q --system-site-packages --python "$(command -v python3)" .venv',
  "fi",
  'export VIRTUAL_ENV=/workspace/.venv PATH="/workspace/.venv/bin:$PATH"',
  'exec bash -o pipefail -c "$USER_COMMAND"',
].join("\n");

export function ownerLocal(email: string): string {
  const local = (email.split("@")[0] ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return local || "user";
}

export function jobBaseName(name: string): string {
  return name.replace(/-[0-9a-f]{5}$/, "");
}

export function randomSuffix(): string {
  return randomBytes(3).toString("hex").slice(0, 5);
}

const NO_ESCALATION = { allowPrivilegeEscalation: false } as const;

export function buildJobManifest(input: JobInput, ctx: JobContext): JobManifest {
  const image = findImage(input.imageId);
  if (!image) throw new Error(`카탈로그에 없는 이미지: ${input.imageId}`);
  const res = planResources(input.gpus, ctx.allowedGpuClasses);
  const runDir = `/shared/runs/${ownerLocal(ctx.ownerEmail)}/${ctx.jobName}`;
  const ownerLabels = { "lab.owner": ctx.ownerId, "lab.job/managed-by": "portal" };

  // GPU 잡은 허용 클래스를 하드 제약으로 건다. Kueue 는 이 affinity 와 호환되는 flavor 만 고른다 —
  // 없으면 노드가 0대인 flavor 로 admit 해 영구 Pending 이 된다(tests/kueue-job-gpu.yaml).
  // CPU 잡은 컨트롤플레인(관리 서버)을 하드로 제외한다(2026-09-30, 사용자 결정 — 관리 평면은 연구원
  // 작업을 받지 않는다). GPU 잡은 클래스 제약만으로 이미 빠진다(컨트롤플레인은 `lab.gpu/class=none`).
  // cpu 노드 soft 선호는 남긴다: 지금은 해당 노드가 컨트롤플레인뿐이라 효과가 없지만, CPU 전용 워커가
  // 들어오면 GPU 노드의 CPU 를 아낀다(워크스페이스 템플릿과 같은 규칙).
  const nodeAffinity: Record<string, unknown> = input.gpus > 0
    ? { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [{ matchExpressions: [{ key: "lab.gpu/class", operator: "In", values: [...ctx.allowedGpuClasses] }] }] } }
    : {
        requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [{ matchExpressions: [{ key: "node-role.kubernetes.io/control-plane", operator: "DoesNotExist" }] }] },
        preferredDuringSchedulingIgnoredDuringExecution: [{ weight: 100, preference: { matchExpressions: [{ key: "lab.node/role", operator: "In", values: ["cpu"] }] } }],
      };

  const clone: ContainerSpec = {
    name: "git-clone",
    image: GIT_IMAGE,
    // alpine/git 의 entrypoint 가 git 이라 command 로 덮는다.
    command: ["sh", "-c", GIT_CLONE_SCRIPT],
    env: [
      { name: "REPO", value: input.repo },
      { name: "REF", value: input.ref ?? "" },
      { name: "RUN_DIR", value: runDir },
    ],
    volumeMounts: [{ name: "workspace", mountPath: "/workspace" }, { name: "shared", mountPath: "/shared" }],
    securityContext: NO_ESCALATION,
  };

  const uv: ContainerSpec = {
    name: "uv-install",
    image: UV_IMAGE,
    command: ["sh", "-c", UV_INSTALL_SCRIPT],
    env: [],
    volumeMounts: [{ name: "uv", mountPath: UV_DIR }],
    securityContext: NO_ESCALATION,
  };

  const main: ContainerSpec = {
    name: "main",
    image: image.image,
    command: ["bash", "-c", MAIN_SCRIPT],
    workingDir: "/workspace",
    env: [
      { name: "RUN_DIR", value: runDir },
      { name: "JOB_NAME", value: ctx.jobName },
      // 팀 공유 캐시 — 같은 모델·데이터셋을 팀에서 한 번만 내려받는다.
      { name: "HF_HOME", value: "/shared/.cache/huggingface" },
      { name: "PIP_CACHE_DIR", value: "/shared/.cache/pip" },
      { name: "UV_CACHE_DIR", value: "/shared/.cache/uv" },
      // 캐시(/shared, NFS)와 환경(/workspace)이 다른 파일 시스템이라 하드링크가 안 된다. 지정하지 않으면 uv 가
      // 복사로 바꾸면서 매번 경고를 찍는다.
      { name: "UV_LINK_MODE", value: "copy" },
      { name: "USER_COMMAND", value: input.command },
    ],
    resources: { requests: res.requests, limits: res.limits },
    volumeMounts: [
      { name: "workspace", mountPath: "/workspace" },
      { name: "shared", mountPath: "/shared" },
      { name: "dshm", mountPath: "/dev/shm" },
      { name: "uv", mountPath: UV_DIR, readOnly: true },
    ],
    securityContext: NO_ESCALATION,
  };

  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: ctx.jobName,
      namespace: ctx.namespace,
      labels: {
        "kueue.x-k8s.io/queue-name": ctx.queueName,
        "kueue.x-k8s.io/priority-class": ctx.priority,
        ...ownerLabels,
      },
      // 복제(폼 다시 채우기)가 이 값을 되읽는다.
      annotations: {
        "lab.owner-email": ctx.ownerEmail,
        "lab.job/repo": input.repo,
        "lab.job/ref": input.ref ?? "",
        "lab.job/image": input.imageId,
        "lab.job/command": input.command,
        "lab.job/gpus": String(input.gpus),
        "lab.job/vram": input.vram,
      },
    },
    spec: {
      suspend: true,
      // 학습 실패를 조용히 재시도하면 GPU 시간만 소모한다.
      backoffLimit: 0,
      // ⚠️ 선점은 파드를 **지워서** 일어나고, Job 컨트롤러는 기본적으로 삭제된 파드를 실패로 센다 →
      //    backoffLimit 0 에 걸려 Job 이 Failed(BackoffLimitExceeded) 로 확정되고, 화면이 "실패" 를
      //    띄워 "선점되면 처음부터 다시 실행됩니다" 라는 약속이 거짓이 된다. 중단만 무시한다.
      podFailurePolicy: {
        rules: [{ action: "Ignore", onPodConditions: [{ type: "DisruptionTarget" }] }],
      },
      // k8s 는 suspend 동안 이 타이머를 멈춘다 — 큐 대기 시간은 포함되지 않는다.
      activeDeadlineSeconds: ctx.maxRuntimeHours * 3600,
      ttlSecondsAfterFinished: JOB_TTL_SECONDS,
      template: {
        metadata: { labels: ownerLabels },
        spec: {
          restartPolicy: "Never",
          // 잡 컨테이너는 설계상 연구원의 임의 코드가 도는 곳이다 — SA 토큰을 마운트할 이유가
          // 없고, 마운트하지 않으면 그 토큰이 새거나 오남용될 표면 자체가 사라진다(공짜로 닫을 수 있다).
          automountServiceAccountToken: false,
          affinity: { nodeAffinity },
          // git-clone 이 먼저다 — 상태 판정(status.ts)이 "코드 받는 중" 을 git-clone 으로 판단한다.
          initContainers: [clone, uv],
          containers: [main],
          volumes: [
            // 코드를 받는 곳. 상한을 두지 않으면 이 볼륨이 노드 루트를 채운다(profiles.ts 주석 참고).
            { name: "workspace", emptyDir: { sizeLimit: EPHEMERAL_STORAGE } },
            { name: "shared", persistentVolumeClaim: { claimName: "shared" } },
            // 컨테이너 기본 shm 은 64MiB 라 DataLoader(num_workers>0)가 bus error 로 죽는다.
            { name: "dshm", emptyDir: { medium: "Memory", sizeLimit: res.shmSizeLimit } },
            { name: "uv", emptyDir: { sizeLimit: "256Mi" } },
          ],
        },
      },
    },
  };
}
