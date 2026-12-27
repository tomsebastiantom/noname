import { describe, expect, it } from "vitest";
import { siteAddressUrl } from "./site-address-url";

describe("siteAddressUrl", () => {
  it("builds the new tenant URL from a tenant admin host", () => {
    expect(
      siteAddressUrl("new-store", {
        protocol: "https:",
        hostname: "old-store.example.test",
        port: "",
      }),
    ).toBe("https://new-store.example.test");
  });

  it("builds the tenant URL from the platform console host", () => {
    expect(
      siteAddressUrl("new-store", {
        protocol: "https:",
        hostname: "platform.example.test",
        port: "",
      }),
    ).toBe("https://new-store.example.test");
  });

  it("builds localhost dev URLs with the active port", () => {
    expect(
      siteAddressUrl("new-store", { protocol: "http:", hostname: "localhost", port: "5173" }),
    ).toBe("http://new-store.localhost:5173");
    expect(
      siteAddressUrl("new-store", {
        protocol: "http:",
        hostname: "platform.localhost",
        port: "5173",
      }),
    ).toBe("http://new-store.localhost:5173");
  });

  it("returns null for IP, IPv6 and single-label hosts so the UI shows a site address", () => {
    expect(
      siteAddressUrl("new-store", { protocol: "http:", hostname: "127.0.0.1", port: "5173" }),
    ).toBeNull();
    expect(
      siteAddressUrl("new-store", { protocol: "http:", hostname: "::1", port: "5173" }),
    ).toBeNull();
    expect(
      siteAddressUrl("new-store", { protocol: "http:", hostname: "devbox", port: "5173" }),
    ).toBeNull();
  });

  it("returns null when the address or location is missing", () => {
    expect(siteAddressUrl("new-store", undefined)).toBeNull();
    expect(
      siteAddressUrl("", { protocol: "https:", hostname: "platform.example.test", port: "" }),
    ).toBeNull();
  });
});
