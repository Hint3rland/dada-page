import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bestStill, probeFile, READ_FORMATS } from "../src/previews.ts";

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

  it("shows a film by its fullest image, not by the empty one it starts or ends on", async () => {
    const film = join(dir, "film.mp4");
    // Black for two seconds, a picture for one, black again.
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=64x48:d=2", "-f", "lavfi", "-i", "testsrc=s=64x48:d=1", "-f", "lavfi", "-i", "color=black:s=64x48:d=1", "-filter_complex", "[0][1][2]concat=n=3:v=1", "-pix_fmt", "yuv420p", film]);
    const still = await bestStill(film, mkdtempSync(join(tmpdir(), "dada-still-")));
    const light = Number(execFileSync("ffmpeg", ["-v", "error", "-i", still!, "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "pipe:1"])[0]);
    expect(light).toBeGreaterThan(60);
    const text = join(dir, "text.mp4");
    writeFileSync(text, "not a film");
    expect(await bestStill(text, dir)).toBeNull();
  });
});
