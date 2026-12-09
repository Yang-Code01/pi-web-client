/** 共享画质分档：人数越多，分辨率/帧率/码率越低。 */
export type ShareTier = "high" | "mid" | "low";

export interface ShareQuality {
  tier: ShareTier;
  width: number;
  height: number;
  fps: number;
  mbps: number;
}

const TABLE: Record<ShareTier, ShareQuality> = {
  high: { tier: "high", width: 1920, height: 1080, fps: 30, mbps: 4 },
  mid: { tier: "mid", width: 1280, height: 720, fps: 30, mbps: 2.5 },
  low: { tier: "low", width: 1280, height: 720, fps: 15, mbps: 1.5 },
};

export function qualityFor(people: number): ShareQuality {
  if (people <= 8) return TABLE.high;
  if (people <= 20) return TABLE.mid;
  return TABLE.low;
}

export function qualityOf(tier: string): ShareQuality {
  return Object.hasOwn(TABLE, tier) ? TABLE[tier as ShareTier] : TABLE.high;
}

export function qualityLabel(tier: string): string {
  const q = qualityOf(tier);
  return `${q.height}p${q.fps} · ${q.mbps}Mbps`;
}

export function constraintsFor(q: ShareQuality): MediaTrackConstraints {
  return {
    width: { max: q.width },
    height: { max: q.height },
    frameRate: { max: q.fps },
  };
}

/** 先改采集约束，再把发送端码率上限压到档位；失败不回滚，画面继续但可能偏高。 */
export async function applyShareQuality(
  stream: MediaStream | null,
  sender: RTCRtpSender | null,
  tier: string,
): Promise<void> {
  const q = qualityOf(tier);
  const track = stream?.getVideoTracks()[0];
  if (track) await track.applyConstraints(constraintsFor(q)).catch(() => undefined);
  if (!sender) return;
  try {
    const params = sender.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    params.encodings[0].maxBitrate = Math.round(q.mbps * 1_000_000);
    await sender.setParameters(params);
  } catch {
    /* 浏览器不支持 setParameters 时只保留采集约束 */
  }
}
