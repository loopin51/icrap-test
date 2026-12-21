import { describe, it, expect } from "vitest";
import { buildJobManifest, ownerLocal, jobBaseName, randomSuffix, GIT_CLONE_SCRIPT, MAIN_SCRIPT, UV_IMAGE, UV_INSTALL_SCRIPT, JOB_TTL_SECONDS } from "@/lib/jobs/manifest";
import type { JobInput, JobContext } from "@/lib/jobs/types";

const input: JobInput = {
  name: "resnet", repo: "https://github.com/pytorch/examples", ref: "main", command: "python train.py",
  gpus: 1, imageId: "pytorch-2.14-cu130", vram: "any",
};
const ctx: JobContext = {
  namespace: "team-a", queueName: "team-a-lq", ownerId: "0f8e-uuid", ownerEmail: "Kim.Researcher@lab.local",
  jobName: "resnet-a1b2c", allowedGpuClasses: ["rtx5080-16g"], priority: "low", maxRuntimeHours: 72,
};
const env = (c: { env: Array<{ name: string; value: string }> }) => Object.fromEntries(c.env.map((e) => [e.name, e.value]));

describe("buildJobManifest", () => {
  it("큐·우선순위·소유자 라벨과 입력 annotation 을 붙인다", () => {
    const m = buildJobManifest(input, ctx);
    expect(m.metadata).toMatchObject({ name: "resnet-a1b2c", namespace: "team-a" });
    expect(m.metadata.labels).toEqual({
      "kueue.x-k8s.io/queue-name": "team-a-lq",
      "kueue.x-k8s.io/priority-class": "low",
      "lab.owner": "0f8e-uuid",
      "lab.job/managed-by": "portal",
    });
    expect(m.metadata.annotations).toEqual({
      "lab.owner-email": "Kim.Researcher@lab.local",
      "lab.job/repo": input.repo,
      "lab.job/ref": "main",
      "lab.job/image": "pytorch-2.14-cu130",
      "lab.job/command": "python train.py",
      "lab.job/gpus": "1",
      "lab.job/vram": "any",
    });
    expect(m.spec.template.metadata.labels).toEqual({ "lab.owner": "0f8e-uuid", "lab.job/managed-by": "portal" });
  });

  it("suspend·재시도 없음·최대 실행 시간·7일 TTL", () => {
    const m = buildJobManifest(input, { ...ctx, maxRuntimeHours: 5 });
    expect(m.spec.suspend).toBe(true);
    expect(m.spec.backoffLimit).toBe(0);
    expect(m.spec.activeDeadlineSeconds).toBe(5 * 3600);
    expect(m.spec.ttlSecondsAfterFinished).toBe(JOB_TTL_SECONDS);
    expect(JOB_TTL_SECONDS).toBe(604800);
  });

  it("선점(파드 삭제)은 실패로 세지 않는다 — 그래야 다시 줄을 선다", () => {
    const m = buildJobManifest(input, ctx);
    expect(m.spec.podFailurePolicy).toEqual({ rules: [{ action: "Ignore", onPodConditions: [{ type: "DisruptionTarget" }] }] });
    // 진짜 실패는 여전히 재시도하지 않는다.
    expect(m.spec.backoffLimit).toBe(0);
  });

  it("GPU 잡: 허용 클래스 required affinity + GPU requests/limits", () => {
    const m = buildJobManifest(input, { ...ctx, allowedGpuClasses: ["rtx5080-16g", "a5000-24g"] });
    expect(m.spec.template.spec.affinity.nodeAffinity).toEqual({
      requiredDuringSchedulingIgnoredDuringExecution: {
        nodeSelectorTerms: [{ matchExpressions: [{ key: "lab.gpu/class", operator: "In", values: ["rtx5080-16g", "a5000-24g"] }] }],
      },
    });
    const main = m.spec.template.spec.containers[0];
    expect(main.resources?.requests["nvidia.com/gpu"]).toBe("1");
    expect(main.resources?.limits["nvidia.com/gpu"]).toBe("1");
  });

  it("CPU 잡: 컨트롤플레인을 하드로 제외하고, cpu 노드를 soft 선호하며, GPU 를 요청하지 않는다", () => {
    const m = buildJobManifest({ ...input, gpus: 0, imageId: "python-3.12-cpu" }, { ...ctx, allowedGpuClasses: [] });
    expect(m.spec.template.spec.affinity.nodeAffinity).toEqual({
      requiredDuringSchedulingIgnoredDuringExecution: {
        nodeSelectorTerms: [{ matchExpressions: [{ key: "node-role.kubernetes.io/control-plane", operator: "DoesNotExist" }] }],
      },
      preferredDuringSchedulingIgnoredDuringExecution: [
        { weight: 100, preference: { matchExpressions: [{ key: "lab.node/role", operator: "In", values: ["cpu"] }] } },
      ],
    });
    expect(JSON.stringify(m)).not.toContain("nvidia.com/gpu");
  });

  it("어떤 입력에서도 금지 필드가 나오지 않는다", () => {
    for (const gpus of [0, 1, 2]) {
      const json = JSON.stringify(buildJobManifest({ ...input, gpus }, { ...ctx, allowedGpuClasses: gpus ? ["rtx5080-16g"] : [] }));
      for (const banned of ["runtimeClassName", "privileged", "hostPath", "hostNetwork", "hostPID"]) {
        expect(json).not.toContain(banned);
      }
    }
  });

  it("사용자 입력은 env 로만 들어가고 스크립트 본문은 상수다", () => {
    const evil = { ...input, repo: "https://x.test/$(id)", ref: "main;id", command: `"; rm -rf / ; echo $(whoami)\n'` };
    const m = buildJobManifest(evil, ctx);
    const [clone] = m.spec.template.spec.initContainers;
    const [main] = m.spec.template.spec.containers;
    expect(clone.command).toEqual(["sh", "-c", GIT_CLONE_SCRIPT]);
    expect(main.command).toEqual(["bash", "-c", MAIN_SCRIPT]);
    expect(env(clone)).toMatchObject({ REPO: evil.repo, REF: evil.ref });
    expect(env(main)).toMatchObject({ USER_COMMAND: evil.command });
    expect(GIT_CLONE_SCRIPT).not.toContain(evil.command);
    expect(MAIN_SCRIPT).not.toContain("rm -rf");
  });

  it("clone 스크립트는 옵션처럼 보이는 ref 를 거부하고 FETCH_HEAD 로 SHA 도 받는다", () => {
    expect(GIT_CLONE_SCRIPT).toContain('-*)');
    expect(GIT_CLONE_SCRIPT).toContain('fetch -q --depth 1 origin "$REF"');
    expect(GIT_CLONE_SCRIPT).toContain("checkout -q FETCH_HEAD");
    expect(GIT_CLONE_SCRIPT).toContain('"$RUN_DIR/commit.txt"');
    // 잡(root)이 /shared 에 만든 것을 워크스페이스(uid 1000)가 고치고 지울 수 있어야 한다.
    expect(GIT_CLONE_SCRIPT.split("\n")).toContain("umask 0000");
    expect(MAIN_SCRIPT.split("\n")).toContain("umask 0000");
  });

  it("ref 가 없으면 REF 는 빈 문자열이고 annotation 도 빈 값", () => {
    const m = buildJobManifest({ ...input, ref: null }, ctx);
    expect(env(m.spec.template.spec.initContainers[0]).REF).toBe("");
    expect(m.metadata.annotations["lab.job/ref"]).toBe("");
  });

  it("볼륨: 코드 emptyDir, 팀 shared PVC, 메모리 /dev/shm", () => {
    const m = buildJobManifest(input, ctx);
    expect(m.spec.template.spec.volumes).toEqual([
      { name: "workspace", emptyDir: { sizeLimit: "200Gi" } },
      { name: "shared", persistentVolumeClaim: { claimName: "shared" } },
      { name: "dshm", emptyDir: { medium: "Memory", sizeLimit: "12288Mi" } },
      { name: "uv", emptyDir: { sizeLimit: "256Mi" } },
    ]);
    const mounts = m.spec.template.spec.containers[0].volumeMounts.map((v) => v.mountPath);
    expect(mounts).toEqual(["/workspace", "/shared", "/dev/shm", "/opt/uv"]);
  });

  it("어떤 입력에서도 노드 디스크 상한이 붙는다 — 상한 없는 emptyDir 은 노드를 채운다", () => {
    for (const gpus of [0, 1, 2]) {
      const m = buildJobManifest({ ...input, gpus }, { ...ctx, allowedGpuClasses: gpus ? ["rtx5080-16g"] : [] });
      const main = m.spec.template.spec.containers[0];
      expect(main.resources?.requests["ephemeral-storage"]).toBe("200Gi");
      expect(main.resources?.limits["ephemeral-storage"]).toBe("200Gi");
      const ws = m.spec.template.spec.volumes.find((v) => v.name === "workspace") as { emptyDir?: { sizeLimit?: string } };
      expect(ws.emptyDir?.sizeLimit).toBe("200Gi");
    }
  });

  it("RUN_DIR 은 잡 이름으로 고정된다 — 선점 뒤 재실행도 같은 경로", () => {
    const main = buildJobManifest(input, ctx).spec.template.spec.containers[0];
    expect(env(main)).toMatchObject({
      RUN_DIR: "/shared/runs/kim-researcher/resnet-a1b2c",
      JOB_NAME: "resnet-a1b2c",
      HF_HOME: "/shared/.cache/huggingface",
      PIP_CACHE_DIR: "/shared/.cache/pip",
      UV_CACHE_DIR: "/shared/.cache/uv",
      UV_LINK_MODE: "copy",
    });
    expect(env(main)).not.toHaveProperty("INSTALL_REQUIREMENTS");
  });

  it("uv: git-clone 다음에 uv-install 이 바이너리를 복사하고 main 은 읽기 전용으로 받는다", () => {
    const s = buildJobManifest(input, ctx).spec.template.spec;
    expect(s.initContainers.map((c) => c.name)).toEqual(["git-clone", "uv-install"]);
    const uv = s.initContainers[1];
    expect(uv.image).toBe(UV_IMAGE);
    // distroless 태그에는 셸이 없어 cp 를 못 한다.
    expect(UV_IMAGE).toMatch(/^ghcr\.io\/astral-sh\/uv:\d+\.\d+\.\d+-alpine$/);
    expect(uv.command).toEqual(["sh", "-c", UV_INSTALL_SCRIPT]);
    expect(uv.volumeMounts).toEqual([{ name: "uv", mountPath: "/opt/uv" }]);
    expect(s.containers[0].volumeMounts).toContainEqual({ name: "uv", mountPath: "/opt/uv", readOnly: true });
  });

  it("main 스크립트: [project] 가 있는 pyproject 만 uv sync, lock 이 있으면 --frozen, 아니면 이미지 파이썬 venv", () => {
    const lines = MAIN_SCRIPT.split("\n");
    expect(lines).toContain('export PATH="/opt/uv:$PATH"');
    expect(MAIN_SCRIPT).toContain("grep -q '^\\[project\\]' pyproject.toml");
    expect(MAIN_SCRIPT).toContain("uv sync --frozen");
    expect(MAIN_SCRIPT).toContain('uv venv -q --system-site-packages --python "$(command -v python3)" .venv');
    // 환경을 켠 뒤에 사용자 명령을 실행한다.
    const activate = lines.findIndex((l) => l.includes("VIRTUAL_ENV=/workspace/.venv"));
    const run = lines.findIndex((l) => l.includes('"$USER_COMMAND"'));
    expect(activate).toBeGreaterThan(-1);
    expect(run).toBeGreaterThan(activate);
    expect(MAIN_SCRIPT).not.toContain("requirements.txt");
  });

  it("관리자 high 우선순위가 라벨에 반영된다", () => {
    expect(buildJobManifest(input, { ...ctx, priority: "high" }).metadata.labels["kueue.x-k8s.io/priority-class"]).toBe("high");
  });

  it("카탈로그 밖 이미지는 던진다", () => {
    expect(() => buildJobManifest({ ...input, imageId: "nope" }, ctx)).toThrow();
  });

  it("모든 컨테이너가 권한 상승을 막는다", () => {
    const s = buildJobManifest(input, ctx).spec.template.spec;
    for (const c of [...s.initContainers, ...s.containers]) expect(c.securityContext).toEqual({ allowPrivilegeEscalation: false });
  });

  it("SA 토큰을 마운트하지 않는다 — 잡 컨테이너는 연구원의 임의 코드가 도는 곳이다", () => {
    expect(buildJobManifest(input, ctx).spec.template.spec.automountServiceAccountToken).toBe(false);
  });
});

describe("이름 도우미", () => {
  it("ownerLocal 은 이메일 앞부분을 경로 안전 문자로 만든다", () => {
    expect(ownerLocal("Kim.Researcher@lab.local")).toBe("kim-researcher");
    expect(ownerLocal("portal-test@lab.local")).toBe("portal-test");
    expect(ownerLocal("..@lab.local")).toBe("user");
  });
  it("jobBaseName 은 난수 접미사를 뗀다", () => {
    expect(jobBaseName("resnet-sweep-a1b2c")).toBe("resnet-sweep");
    expect(jobBaseName("plain")).toBe("plain");
  });
  it("randomSuffix 는 5자리 소문자 16진수", () => {
    expect(randomSuffix()).toMatch(/^[0-9a-f]{5}$/);
  });
});
