/** 等本机候选收齐（或 2.5 秒），再把 SDP 发给对方。 */
export function waitIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let timer = 0;
    const done = (): void => {
      if (timer) window.clearTimeout(timer);
      timer = 0;
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = (): void => {
      if (pc.iceGatheringState === "complete") done();
    };
    pc.addEventListener("icegatheringstatechange", check);
    timer = window.setTimeout(done, 2500);
  });
}
