import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import {
  join,
  relative,
} from "node:path";

import {
  runProcess,
  requireProcessSuccess,
} from "./process.ts";

import {
  B2_FPS,
  B2_MAX_PUBLIC_BYTES,
  B2_MAX_PUBLIC_GIF_BYTES,
  B2_VIEWPORT_HEIGHT,
  B2_VIEWPORT_WIDTH,
  sha256,
  type MediaArtifact,
} from "./protocol.ts";

export interface MediaBundle {
  mp4: MediaArtifact;
  gif: MediaArtifact;
  contact: MediaArtifact;
  keyframeFiles: string[];
  publicBytes: number;
  durationSeconds: number;
  fps: number;
  viewport: {
    width: number;
    height: number;
  };
}

export interface GifMetadata {
  magic: "GIF89a" | "GIF87a";
  width: number;
  height: number;
  frames: number;
}

function relativeName(
  file: string,
  root: string
): string {
  return relative(root, file).replaceAll("\\", "/");
}

function fileMagic(
  file: string,
  length: number
): string {
  return readFileSync(file)
    .subarray(0, length)
    .toString("ascii");
}

function skipSubBlocks(
  bytes: Uint8Array,
  offset: number
): number {
  while (offset < bytes.length) {
    const size = bytes[offset++]!;

    if (size === 0) {
      return offset;
    }

    offset += size;
  }

  throw new Error("B2_GIF_SUBBLOCK_INVALID");
}

export function readGifMetadata(
  file: string
): GifMetadata {
  const bytes = readFileSync(file);

  assert(
    bytes.length >= 13,
    "B2_GIF_TOO_SHORT"
  );

  const magic =
    bytes.subarray(0, 6).toString("ascii");

  assert(
    magic === "GIF89a" ||
      magic === "GIF87a",
    "B2_GIF_MAGIC_INVALID"
  );

  const width = bytes.readUInt16LE(6);
  const height = bytes.readUInt16LE(8);
  const packed = bytes[10]!;
  let offset = 13;

  if (packed & 0x80) {
    offset += 3 * (1 << ((packed & 0x07) + 1));
  }

  let frames = 0;

  while (offset < bytes.length) {
    const marker = bytes[offset++]!;

    if (marker === 0x3b) {
      break;
    }

    if (marker === 0x21) {
      assert(offset < bytes.length);
      offset++;
      offset = skipSubBlocks(bytes, offset);
      continue;
    }

    if (marker === 0x2c) {
      assert(offset + 9 <= bytes.length);

      const imagePacked =
        bytes[offset + 8]!;

      offset += 9;

      if (imagePacked & 0x80) {
        offset +=
          3 * (1 << ((imagePacked & 0x07) + 1));
      }

      assert(offset < bytes.length);
      offset++;
      offset = skipSubBlocks(bytes, offset);
      frames++;
      continue;
    }

    throw new Error("B2_GIF_BLOCK_INVALID");
  }

  assert(frames > 0, "B2_GIF_FRAME_COUNT_INVALID");

  return {
    magic: magic as "GIF89a" | "GIF87a",
    width,
    height,
    frames,
  };
}

function readJpegSize(
  file: string
): {
  width: number;
  height: number;
} {
  const bytes = readFileSync(file);

  assert(
    bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff,
    "B2_JPEG_MAGIC_INVALID"
  );

  let offset = 2;

  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }

    while (
      offset < bytes.length &&
      bytes[offset] === 0xff
    ) {
      offset++;
    }

    const marker = bytes[offset++]!;

    if (
      marker === 0xd8 ||
      marker === 0xd9
    ) {
      continue;
    }

    assert(offset + 2 <= bytes.length);

    const segmentLength =
      bytes.readUInt16BE(offset);

    if (
      marker >= 0xc0 &&
      marker <= 0xc3
    ) {
      assert(segmentLength >= 7);
      return {
        height: bytes.readUInt16BE(offset + 3),
        width: bytes.readUInt16BE(offset + 5),
      };
    }

    offset += segmentLength;
  }

  throw new Error("B2_JPEG_DIMENSIONS_MISSING");
}

function artifact(
  file: string,
  root: string,
  cacheOnly: boolean,
  metadata: {
    magic: string;
    width: number;
    height: number;
    frames: number;
    fps: number | null;
    durationSeconds: number | null;
    ffprobeVerified: boolean;
  }
): MediaArtifact {
  const bytes = readFileSync(file);

  return {
    relativePath: relativeName(file, root),
    cacheOnly,
    bytes: bytes.length,
    sha256: sha256(bytes),
    magic: metadata.magic,
    width: metadata.width,
    height: metadata.height,
    frames: metadata.frames,
    fps: metadata.fps,
    durationSeconds: metadata.durationSeconds,
    ffprobeVerified: metadata.ffprobeVerified,
  };
}

function parseRate(
  value: unknown
): number | null {
  if (typeof value !== "string") {
    return null;
  }

  const parts = value.split("/");

  if (parts.length !== 2) {
    return Number(value);
  }

  const numerator = Number(parts[0]);
  const denominator = Number(parts[1]);

  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator === 0
  ) {
    return null;
  }

  return numerator / denominator;
}

async function encodeGif(
  ffmpeg: string,
  mp4: string,
  gif: string,
  filter: string
): Promise<GifMetadata> {
  const result = await runProcess(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      mp4,
      "-vf",
      filter,
      "-loop",
      "0",
      "-an",
      gif,
    ],
    {
      timeoutMs: 300_000,
    }
  );

  requireProcessSuccess(result);

  return readGifMetadata(gif);
}

export async function buildMedia(
  frameDirectory: string,
  publicDirectory: string,
  cacheDirectory: string,
  ffmpeg: string,
  ffprobe: string,
  expectedFrames: number
): Promise<MediaBundle> {
  mkdirSync(publicDirectory, {
    recursive: true,
  });

  mkdirSync(cacheDirectory, {
    recursive: true,
  });

  const mp4 =
    join(cacheDirectory, "workflow-v1.mp4");

  const gif =
    join(publicDirectory, "workflow-v1.gif");

  const contact =
    join(
      publicDirectory,
      "workflow-v1-contact.jpg"
    );

  const keyframeDirectory =
    join(
      cacheDirectory,
      "workflow-v1-keyframes"
    );

  rmSync(keyframeDirectory, {
    recursive: true,
    force: true,
  });

  mkdirSync(keyframeDirectory, {
    recursive: true,
  });

  const inputPattern =
    join(frameDirectory, "%05d.jpg")
      .replaceAll("\\", "/");

  const encodeMp4 = await runProcess(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-framerate",
      String(B2_FPS),
      "-start_number",
      "0",
      "-i",
      inputPattern,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "31",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-threads",
      "1",
      mp4,
    ],
    {
      timeoutMs: 600_000,
    }
  );

  requireProcessSuccess(encodeMp4);

  const probe = await runProcess(
    ffprobe,
    [
      "-v",
      "error",
      "-count_frames",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=codec_type,width,height,nb_read_frames,nb_frames,r_frame_rate,duration,pix_fmt",
      "-show_entries",
      "format=duration,size",
      "-of",
      "json",
      mp4,
    ],
    {
      timeoutMs: 120_000,
    }
  );

  requireProcessSuccess(probe);

  const probeJson = JSON.parse(probe.stdout) as {
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      nb_read_frames?: string;
      nb_frames?: string;
      r_frame_rate?: string;
      duration?: string;
      pix_fmt?: string;
    }>;
    format?: {
      duration?: string;
    };
  };

  const stream =
    probeJson.streams?.find(
      (item) => item.codec_type === "video"
    );

  assert(stream);

  const width = Number(stream.width);
  const height = Number(stream.height);
  const frames = Number(
    stream.nb_read_frames ??
      stream.nb_frames
  );
  const fps = parseRate(stream.r_frame_rate);
  const durationSeconds = Number(
    stream.duration ??
      probeJson.format?.duration ??
      frames / B2_FPS
  );

  assert.equal(width, B2_VIEWPORT_WIDTH);
  assert.equal(height, B2_VIEWPORT_HEIGHT);
  assert.equal(frames, expectedFrames);
  assert.equal(fps, B2_FPS);
  assert.equal(
    Number.isFinite(durationSeconds),
    true
  );

  const mp4Artifact = artifact(
    mp4,
    cacheDirectory,
    true,
    {
      magic: fileMagic(mp4, 8).slice(4, 8),
      width,
      height,
      frames,
      fps,
      durationSeconds,
      ffprobeVerified: true,
    }
  );

  const gifFilters = [
    {
      fps: 12,
      scale: 960,
      colors: 96,
    },
    {
      fps: 10,
      scale: 800,
      colors: 64,
    },
    {
      fps: 8,
      scale: 720,
      colors: 48,
    },
  ];

  let gifMetadata: GifMetadata | undefined;
  let gifFps = 0;

  for (const candidate of gifFilters) {
    gifMetadata = await encodeGif(
      ffmpeg,
      mp4,
      gif,
      [
        `fps=${candidate.fps}`,
        `scale=${candidate.scale}:-2:flags=lanczos`,
        "split[a][b]",
        `[a]palettegen=max_colors=${candidate.colors}[p]`,
        `[b][p]paletteuse=dither=bayer:bayer_scale=3`,
      ].join(",")
    );

    gifFps = candidate.fps;

    if (
      statSync(gif).size <=
      B2_MAX_PUBLIC_GIF_BYTES
    ) {
      break;
    }
  }

  assert(gifMetadata);
  assert(
    statSync(gif).size <=
    B2_MAX_PUBLIC_GIF_BYTES,
    "B2_PUBLIC_GIF_TOO_LARGE"
  );

  const gifArtifact = artifact(
    gif,
    publicDirectory,
    false,
    {
      magic: gifMetadata.magic,
      width: gifMetadata.width,
      height: gifMetadata.height,
      frames: gifMetadata.frames,
      fps: gifFps,
      durationSeconds:
        gifMetadata.frames / gifFps,
      ffprobeVerified: false,
    }
  );

  const keyframeTimes = [
    1.0,
    3.5,
    6.0,
    8.5,
    11.0,
    13.0,
    15.5,
    17.0,
  ];

  for (
    let index = 0;
    index < keyframeTimes.length;
    index++
  ) {
    const output = join(
      keyframeDirectory,
      `keyframe-${String(index + 1).padStart(2, "0")}.jpg`
    );

    const result = await runProcess(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        keyframeTimes[index]!.toFixed(3),
        "-i",
        mp4,
        "-frames:v",
        "1",
        "-q:v",
        "6",
        output,
      ],
      {
        timeoutMs: 120_000,
      }
    );

    requireProcessSuccess(result);
  }

  const keyframePattern =
    join(
      keyframeDirectory,
      "keyframe-%02d.jpg"
    ).replaceAll("\\", "/");

  const contactResult = await runProcess(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-framerate",
      "1",
      "-start_number",
      "1",
      "-i",
      keyframePattern,
      "-vf",
      "scale=300:-2:force_original_aspect_ratio=decrease,tile=4x2:padding=6:margin=6:color=black",
      "-frames:v",
      "1",
      "-q:v",
      "8",
      contact,
    ],
    {
      timeoutMs: 120_000,
    }
  );

  requireProcessSuccess(contactResult);

  const contactSize = readJpegSize(contact);

  const contactArtifact = artifact(
    contact,
    publicDirectory,
    false,
    {
      magic: "JPEG",
      width: contactSize.width,
      height: contactSize.height,
      frames: 1,
      fps: null,
      durationSeconds: null,
      ffprobeVerified: false,
    }
  );

  const publicBytes =
    gifArtifact.bytes +
    contactArtifact.bytes;

  assert(
    publicBytes <= B2_MAX_PUBLIC_BYTES,
    "B2_PUBLIC_MEDIA_TOO_LARGE"
  );

  const keyframeFiles = keyframeTimes.map(
    (_, index) =>
      relativeName(
        join(
          keyframeDirectory,
          `keyframe-${String(index + 1).padStart(2, "0")}.jpg`
        ),
        cacheDirectory
      )
  );

  return {
    mp4: mp4Artifact,
    gif: gifArtifact,
    contact: contactArtifact,
    keyframeFiles,
    publicBytes,
    durationSeconds,
    fps: B2_FPS,
    viewport: {
      width: B2_VIEWPORT_WIDTH,
      height: B2_VIEWPORT_HEIGHT,
    },
  };
}
