import { describe, expect, it } from "vitest";
import { parseTier, parseUrl, TierArgError, UrlArgError } from "./cli-args.ts";

describe("parseTier", () => {
  it.each([
    [[]],
    [["--dry-run"]],
    [["--url", "x"]],
    [["--url=x"]],
  ])("returns undefined without --tier: %j", (args) => {
    expect(parseTier(args)).toBeUndefined();
  });

  it.each([
    [["--tier", "2"]],
    [["--tier=2"]],
    [["--tier 2"]],
    [["--dry-run", "--tier", "2"]],
  ])("reads the tier from %j", (args) => {
    expect(parseTier(args)).toBe(2);
  });

  it("accepts tier 0", () => {
    expect(parseTier(["--tier", "0"])).toBe(0);
  });

  it.each([
    [["--tier"], "nothing"],
    [["--tier", "--dry-run"], "--dry-run"],
    [["--tier", "abc"], "abc"],
    [["--tier=abc"], "abc"],
    [["--tier="], ""],
    [["--tier", "2x"], "2x"],
  ])("throws for %j", (args, got) => {
    expect(() => parseTier(args)).toThrow(TierArgError);
    expect(() => parseTier(args)).toThrow(`--tier needs a whole number, got: ${got}`);
  });
});

describe("parseUrl", () => {
  const url = "https://app.example.test";

  it.each([
    [[]],
    [["--dry-run"]],
    [["--tier", "1"]],
    [["ghost", "--keep"]],
  ])("returns undefined without --url: %j", (args) => {
    expect(parseUrl(args)).toBeUndefined();
  });

  it.each([
    [[`--url=${url}`]],
    [["--url", url]],
    [[`--url ${url}`]],
    [["--tier", "1", "--url", url, "--dry-run"]],
  ])("reads the URL from %j", (args) => {
    expect(parseUrl(args)).toBe(url);
  });

  it("returns the value as given, without validating it as a URL", () => {
    expect(parseUrl(["--url", "not-a-url"])).toBe("not-a-url");
  });

  it.each([
    [["--url"], "nothing"],
    [["--tier", "1", "--url"], "nothing"],
    [["--url", "--dry-run"], "--dry-run"],
    [["--url=--dry-run"], "--dry-run"],
    [["--url="], "nothing"],
    [["--url", ""], "nothing"],
    [["--url "], "nothing"],
  ])("throws for %j", (args, got) => {
    expect(() => parseUrl(args)).toThrow(UrlArgError);
    expect(() => parseUrl(args)).toThrow(
      `--url needs a value, e.g. --url https://app.example.test, got: ${got}`,
    );
  });
});
