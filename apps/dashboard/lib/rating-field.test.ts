import { describe, expect, it } from "vitest";
import { ratingField, sigmaField } from "./rating-field";

describe("ratingField", () => {
  it("returns aramMmr for ARAM", () => {
    expect(ratingField("ARAM")).toBe("aramMmr");
  });

  it("returns mmr for RIFT", () => {
    expect(ratingField("RIFT")).toBe("mmr");
  });
});

describe("sigmaField", () => {
  it("returns aramMmrSigma for ARAM", () => {
    expect(sigmaField("ARAM")).toBe("aramMmrSigma");
  });

  it("returns mmrSigma for RIFT", () => {
    expect(sigmaField("RIFT")).toBe("mmrSigma");
  });
});
