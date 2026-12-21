import { describe, it, expect } from "vitest";
import { parseCpu, parseMemory, parseCount } from "@/lib/k8s/quantity";

describe("parseCpu", () => {
  it("밀리코어를 코어로 바꾼다", () => {
    expect(parseCpu("250m")).toBe(0.25);
    expect(parseCpu("2813m")).toBeCloseTo(2.813);
  });
  it("정수·실수 코어를 그대로 읽는다", () => {
    expect(parseCpu("4")).toBe(4);
    expect(parseCpu("1.5")).toBe(1.5);
  });
  it("나노코어(NodeMetrics 가 쓰는 단위)를 코어로 바꾼다", () => {
    expect(parseCpu("2813000000n")).toBeCloseTo(2.813);
  });
  it("빈 값·쓰레기는 0 — 수집 실패가 NaN 으로 화면에 새지 않게", () => {
    expect(parseCpu("")).toBe(0);
    expect(parseCpu("abc")).toBe(0);
  });
});

describe("parseMemory", () => {
  it("2진 접두사를 바이트로 바꾼다", () => {
    expect(parseMemory("26197Mi")).toBe(26197 * 1024 ** 2);
    expect(parseMemory("2Gi")).toBe(2 * 1024 ** 3);
    expect(parseMemory("512Ki")).toBe(512 * 1024);
  });
  it("10진 접두사도 처리한다", () => {
    expect(parseMemory("1M")).toBe(1000 ** 2);
    expect(parseMemory("1G")).toBe(1000 ** 3);
  });
  it("단위 없는 값은 바이트", () => {
    expect(parseMemory("1024")).toBe(1024);
  });
  it("빈 값은 0", () => {
    expect(parseMemory("")).toBe(0);
  });
});

describe("parseCount", () => {
  it("GPU 개수 같은 정수를 읽는다", () => {
    expect(parseCount("8")).toBe(8);
    expect(parseCount("")).toBe(0);
    expect(parseCount(undefined as unknown as string)).toBe(0);
  });
});
