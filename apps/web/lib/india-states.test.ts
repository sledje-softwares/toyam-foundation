import { describe, expect, it } from "vitest";
import { canonicalState, INDIA_STATES, statesInText, statesOfPin } from "./india-states";

describe("India states", () => {
  it("lists 28 states and 8 union territories", () => {
    expect(INDIA_STATES).toHaveLength(36);
    expect(new Set(INDIA_STATES).size).toBe(36);
  });

  it("gives the canonical name for a stored value", () => {
    expect(canonicalState(" maharashtra ")).toBe("Maharashtra");
    expect(canonicalState("Orissa")).toBe("Odisha");
    expect(canonicalState("J&K")).toBe("Jammu and Kashmir");
    expect(canonicalState("Pune")).toBeNull();
    expect(canonicalState(null)).toBeNull();
  });

  it("reads states from PIN codes", () => {
    expect(statesOfPin("411028")).toEqual(["Maharashtra"]);
    expect(statesOfPin("403001")).toEqual(["Goa"]);
    expect(statesOfPin("462011")).toEqual(["Madhya Pradesh"]);
    expect(statesOfPin("500081")).toEqual(["Telangana"]);
    expect(statesOfPin("834001")).toEqual(["Jharkhand"]);
    expect(statesOfPin("800001")).toEqual(["Bihar"]);
    expect(statesOfPin("110001")).toEqual(["Delhi"]);
    expect(statesOfPin("990000")).toEqual([]);
  });

  it("finds states named in an address, in any case and spacing", () => {
    expect([...statesInText("Sector 5, Gurugram,  HARYANA")]).toEqual(["Haryana"]);
    expect([...statesInText("Salt Lake, West\nBengal")]).toEqual(["West Bengal"]);
    expect([...statesInText("From Pune, MH to Surat, Gujarat")].sort()).toEqual(["Gujarat", "Maharashtra"]);
  });

  it("does not read lower-case codes or words inside words as states", () => {
    expect(statesInText("went up the road, map attached").size).toBe(0);
    expect(statesInText("Goalpara road").size).toBe(0);
  });

  it("reads PIN codes, with or without a space, but not inside longer numbers", () => {
    expect([...statesInText("Hadapsar, Pune 411 028")]).toEqual(["Maharashtra"]);
    expect(statesInText("Policy 3001234567").size).toBe(0);
  });
});
