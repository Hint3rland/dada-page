import { describe, expect, it } from "vitest";
import { isPrivateAddress, publicFetch } from "../src/public-fetch.ts";

describe("which addresses the server may reach", () => {
  it("refuses private, local and reserved IPv4", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "93.184.216.34"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("sees IPv4 hidden in IPv6, in every spelling", () => {
    for (const ip of ["::ffff:127.0.0.1", "::ffff:7f00:1", "[::ffff:7f00:1]", "0:0:0:0:0:ffff:7f00:0001", "::ffff:a9fe:a9fe", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "2002:7f00:1::", "::1", "::"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("::ffff:808:808")).toBe(false);
    expect(isPrivateAddress("64:ff9b::8.8.8.8")).toBe(false);
  });

  it("refuses private and odd IPv6, and anything that is not an address", () => {
    for (const ip of ["fd00::1", "fc12::1", "fe80::1", "fe80::1%eth0", "ff02::1", "2001:db8::1", "not-an-ip", "1.2.3", "::ffff:999.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("2606:4700:4700::1111")).toBe(false);
  });

  it("refuses a literal private address before connecting, with the same message as any failure", async () => {
    await expect(publicFetch("https://[::ffff:7f00:1]/x.png")).rejects.toThrow("Could not download the file.");
    await expect(publicFetch("https://127.0.0.1/x.png")).rejects.toThrow("Could not download the file.");
    await expect(publicFetch("http://example.com/x.png")).rejects.toThrow(/https/);
    await expect(publicFetch("https://user:pw@example.com/x.png")).rejects.toThrow(/user name/);
  });
});
