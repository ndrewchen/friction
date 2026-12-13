import { describe, expect, it } from "vitest";
import { matches } from "../src/index.ts";

const m = (sites: string[], url: string, extra: { except?: string[]; keywords?: string[]; title?: string } = {}) =>
  matches({ sites, ...(extra.except ? { except: extra.except } : {}), ...(extra.keywords ? { keywords: extra.keywords } : {}) }, url, extra.title);

describe("site patterns", () => {
  it("a domain matches itself and its subdomains, not lookalikes", () => {
    expect(m(["reddit.com"], "https://reddit.com/")).toBe(true);
    expect(m(["reddit.com"], "https://old.reddit.com/r/x")).toBe(true);
    expect(m(["reddit.com"], "https://notreddit.com/")).toBe(false);
    expect(m(["reddit.com"], "https://reddit.com.evil.io/")).toBe(false);
  });

  it("ignores scheme, port, query, fragment and case", () => {
    expect(m(["reddit.com"], "http://WWW.Reddit.com:8080/?q=1#top")).toBe(true);
    expect(m(["https://reddit.com"], "http://reddit.com/")).toBe(true);
  });

  it("a path is a prefix", () => {
    expect(m(["youtube.com/shorts"], "https://www.youtube.com/shorts/abc")).toBe(true);
    expect(m(["youtube.com/shorts"], "https://www.youtube.com/watch?v=1")).toBe(false);
    expect(m(["youtube.com/shorts"], "https://www.youtube.com/shorts?x=1")).toBe(true);
  });

  it("* matches any run of characters, or every page alone", () => {
    expect(m(["youtube.com/*/community"], "https://youtube.com/@chan/community")).toBe(true);
    expect(m(["*.substack.com"], "https://foo.substack.com/p/1")).toBe(true);
    expect(m(["*"], "https://anything.example/")).toBe(true);
  });

  it("except always wins", () => {
    expect(m(["reddit.com"], "https://reddit.com/r/learnprogramming/1", { except: ["reddit.com/r/learnprogramming"] })).toBe(false);
    expect(m(["*"], "https://github.com/", { except: ["github.com"] })).toBe(false);
    expect(matches({ keywords: ["news"], except: ["news.ycombinator.com"] }, "https://news.ycombinator.com/")).toBe(false);
  });

  it("keywords match the URL or title, case-insensitively", () => {
    expect(matches({ keywords: ["Breaking"] }, "https://x.com/", "BREAKING: something")).toBe(true);
    expect(matches({ keywords: ["casino"] }, "https://online-casino.example/")).toBe(true);
    expect(matches({ keywords: ["casino"] }, "https://example.com/", "Hello")).toBe(false);
  });

  it("never matches unparseable URLs", () => {
    expect(m(["*"], "not a url")).toBe(false);
  });
});
