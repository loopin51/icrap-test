import { describe, it, expect } from "vitest";
import { formatCores, formatBytes, percent } from "@/lib/cluster/format";
import { formatCoresFine, formatBytesFine, percentFine, formatClockTime } from "@/lib/cluster/live-format";

// 2026-09-05 실측: 유휴 상태의 컨트롤플레인 노드(24코어 / 62.6GiB)에서 75초 동안 관측한 값.
// 기존 포매터로는 이 값들이 전부 같은 문자열로 뭉개져 화면이 정지한 것처럼 보였다.
const CPU_USED = [1.827916251, 1.743979657, 1.621548888];
const MEM_USED = [22965048 * 1024, 22993284 * 1024, 23008492 * 1024];

describe("formatCoresFine", () => {
  it("소수점 두 자리로 고정한다 — 자릿수가 흔들리면 폭이 튄다", () => {
    expect(formatCoresFine(1.72)).toBe("1.72");
    expect(formatCoresFine(1.7)).toBe("1.70");
  });

  it("정수는 그대로 둔다 — allocatable 이 '24.00' 으로 보이면 잡음이다", () => {
    expect(formatCoresFine(24)).toBe("24");
    expect(formatCoresFine(0)).toBe("0");
  });

  // CPU 는 세 항목 중 그나마 기존 포매터로도 움직이는 편이다(실측 1.8/1.7/1.6). 다만 유휴
  // 상태에서는 둘째 자리 수준으로만 흔들리는 구간이 길어, 그동안은 정지한 것처럼 보인다.
  it("둘째 자리만 다른 값을 구분한다 — 기존 formatCores 는 뭉갠다", () => {
    expect(formatCores(1.72)).toBe(formatCores(1.74));
    expect(formatCoresFine(1.72)).not.toBe(formatCoresFine(1.74));
  });
});

describe("formatBytesFine", () => {
  it("소수점 두 자리로 고정한다", () => {
    expect(formatBytesFine(1.5 * 1024 ** 3)).toBe("1.50 GiB");
    expect(formatBytesFine(512 * 1024 ** 2)).toBe("512 MiB");
  });

  it("정수와 0 은 기존과 같게 둔다", () => {
    expect(formatBytesFine(1024 ** 3)).toBe("1 GiB");
    expect(formatBytesFine(0)).toBe("0 B");
  });

  it("기존 formatBytes 가 전부 '21.9 GiB' 로 뭉개는 실측값을 구분한다", () => {
    expect(new Set(MEM_USED.map(formatBytes)).size).toBe(1);
    expect(new Set(MEM_USED.map(formatBytesFine)).size).toBe(3);
  });
});

describe("percentFine", () => {
  // 실측 인접값 두 개. 24코어 노드에서 7.27% 와 6.76% 인데 정수로 반올림하면 둘 다 7% 라
  // 막대가 한 픽셀도 움직이지 않는다 — 75초 관측에서 막대가 완전히 고정됐던 이유다.
  it("소수점 한 자리까지 남긴다 — 정수 반올림은 유휴 변동을 통째로 삼킨다", () => {
    const [, a, b] = CPU_USED;
    expect(percent(a, 24)).toBe(percent(b, 24));
    expect(percentFine(a, 24)).toBe(7.3);
    expect(percentFine(b, 24)).toBe(6.8);
  });

  it("0~100 으로 자르고 0 나누기를 막는다 — 기존 percent 와 같은 방어", () => {
    expect(percentFine(10, 8)).toBe(100);
    expect(percentFine(1, 0)).toBe(0);
  });
});

describe("formatClockTime", () => {
  it("HH:MM:SS 24시간제로 만든다 — 시간대에 상관없이 형식은 고정이다", () => {
    expect(formatClockTime("2026-09-05T12:28:06.000Z")).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("서로 다른 시각은 서로 다른 문자열이 된다 — 갱신됐다는 증거가 되어야 한다", () => {
    const a = formatClockTime("2026-09-05T12:28:06.000Z");
    const b = formatClockTime("2026-09-05T12:28:11.000Z");
    expect(a).not.toBe(b);
  });

  it("파싱할 수 없는 값은 '—' 로 둔다 — 표시용 함수가 화면을 깨면 안 된다", () => {
    expect(formatClockTime("not-a-date")).toBe("—");
    expect(formatClockTime("")).toBe("—");
  });
});
