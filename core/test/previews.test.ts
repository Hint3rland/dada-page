import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { probeFile, READ_FORMATS } from "../src/previews.ts";

let hasFfmpeg = true;
try {
  execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
} catch {
  hasFfmpeg = false;
}

describe.skipIf(!hasFfmpeg)("previews read only the formats we accept", () => {
  const dir = mkdtempSync(join(tmpdir(), "dada-previews-"));

  it("reads a real video", async () => {
    const video = join(dir, "ok.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=1:s=64x48", "-pix_fmt", "yuv420p", video]);
    expect(await probeFile(video)).toMatchObject({ width: 64, height: 48 });
  });

  it("does not open a list of other files dressed as a video", async () => {
    const list = join(dir, "list.mp4");
    writeFileSync(list, "ffconcat version 1.0\nfile other.mp4\n");
    expect(await probeFile(list)).toMatchObject({ width: null, duration: null });
    const out = (() => {
      try {
        execFileSync("ffprobe", ["-v", "error", "-format_whitelist", READ_FORMATS, "-protocol_whitelist", "file", list], { stdio: "pipe" });
        return "";
      } catch (e) {
        return String((e as { stderr?: Buffer }).stderr ?? "");
      }
    })();
    expect(out).toMatch(/not on whitelist/);
  });

  it("reads every kind of picture the library accepts, without its extension", async () => {
    for (const ext of ["png", "jpg", "gif", "tiff", "bmp"]) {
      const made = join(dir, `a.${ext}`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=40x30", "-frames:v", "1", made]);
      renameSync(made, join(dir, ext));
      expect(await probeFile(join(dir, ext)), ext).toMatchObject({ width: 40, height: 30 });
    }
  });
});
