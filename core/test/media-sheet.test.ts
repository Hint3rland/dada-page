import { describe, expect, it } from "vitest";
import { mergeMadeWith, readSheet } from "../src/media-sheet.ts";

describe("how a media was made", () => {
  it("keeps the lines not mentioned, drops the emptied ones, matches context by name", () => {
    const a = mergeMadeWith(null, { technique: " Image  générée ", model: "Modèle 2", prompt: "Un lac\nà l'aube", context: [{ name: "Seed", value: "42" }, { name: "", value: "x" }] });
    expect(a).toEqual({ technique: "Image générée", model: "Modèle 2", prompt: "Un lac\nà l'aube", context: [{ name: "Seed", value: "42" }] });
    expect(mergeMadeWith(a, { model: "", context: [{ name: "seed", value: "43" }, { name: "Référence", value: "Plan 3" }] })).toEqual({
      technique: "Image générée",
      prompt: "Un lac\nà l'aube",
      context: [{ name: "Seed", value: "43" }, { name: "Référence", value: "Plan 3" }],
    });
    expect(mergeMadeWith(a, null)).toBeNull();
    expect(mergeMadeWith(a, "no")).toBe(a);
  });
});

describe("what a file says", () => {
  it("reads the camera, and never the place", () => {
    const { info, made } = readSheet(
      {
        streams: [{ codec_type: "video", codec_name: "mjpeg", pix_fmt: "yuvj420p" }],
        frames: [{ tags: { Make: "Sony", Model: "ILCE-7M4", ExposureTime: "    1,   250", FNumber: "   28,    10", ISOSpeedRatings: "  400", FocalLength: "   35,     1", "0xA434": "FE 35mm F1.8", DateTimeOriginal: "2026:12:01 10:20:30", GPSLatitude: "46:1, 12:1, 3:1" } }],
      },
      "image",
    );
    expect(info).toEqual({ camera: "Sony ILCE-7M4", lens: "FE 35mm F1.8", exposure: "1/250 s · f/2.8 · ISO 400 · 35 mm", shot: "2026-12-01T10:20:30", color: "8 bits" });
    expect(made).toBeNull();
    expect(JSON.stringify(info)).not.toContain("46");
  });

  it("reads a film's codec, colours and sound", () => {
    const { info } = readSheet(
      {
        streams: [
          { codec_type: "video", codec_name: "prores", profile: "HQ", pix_fmt: "yuv422p10le", color_primaries: "bt709", color_transfer: "bt709", avg_frame_rate: "24000/1001", bit_rate: "176000000" },
          { codec_type: "audio", codec_name: "pcm_s24le", sample_rate: "48000", channels: 2 },
        ],
        format: { tags: { "com.apple.quicktime.make": "Apple", "com.apple.quicktime.model": "iPhone 17 Pro" } },
      },
      "video",
    );
    expect(info).toEqual({ camera: "Apple iPhone 17 Pro", video: "PRORES HQ · 23.976 i/s · 176 Mbit/s", audio: "PCM_S24LE · 48 kHz · stéréo", color: "10 bits · bt709" });
  });

  it("reads the recipe an image generator left in its picture", () => {
    const parameters = "a lake at dawn, film grain\nNegative prompt: blur, text\nSteps: 30, Sampler: Euler a, CFG scale: 7, Seed: 42, Model: lakeDream";
    expect(readSheet({ frames: [{ tags: { parameters } }] }, "image").made).toEqual({
      technique: "Image générée",
      model: "lakeDream",
      prompt: "a lake at dawn, film grain",
      context: [{ name: "Consigne négative", value: "blur, text" }, { name: "Seed", value: "42" }, { name: "Étapes", value: "30" }, { name: "Sampler", value: "Euler a" }],
    });
    expect(readSheet({ frames: [{ tags: { parameters: "autre chose" } }] }, "image").made).toBeNull();
  });
});
