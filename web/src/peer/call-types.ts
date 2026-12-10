export interface CallEvent {
  seq: number;
  type: string;
  from?: string;
  data?: {
    sdp?: string;
    candidate?: RTCIceCandidateInit;
    muted?: boolean;
    on?: boolean;
    state?: string;
    mute?: boolean;
    reason?: string;
    speakers?: string[];
    nodeId?: string;
    nickname?: string;
    tier?: string;
    participants?: { nodeId: string; nickname: string; state?: string }[];
  };
}

export interface CallPeer {
  nodeId: string;
  nickname: string;
}

export interface CallCreds {
  callId: string;
  token: string;
  nodeId: string;
  signalUrl: string;
  peer: CallPeer;
  mode?: "direct" | "group";
  group?: { id: string; title: string };
  participants?: { nodeId: string; nickname: string; state?: string }[];
  title?: string;
  role?: "host" | "guest";
  startedAt?: number;
  muted?: boolean;
  shareTier?: string;
  relay?: boolean;
  hostPresent?: boolean;
}

export interface GroupPerson {
  nodeId: string;
  nickname: string;
  state?: string;
}

export interface RingingCall {
  callId: string;
  title: string;
  at: number;
  mode?: "direct" | "group";
  group?: string;
  from: CallPeer;
}

export interface CallUiHost {
  myId(): string;
  toast(text: string): void;
  refresh(): void;
  canCall(): boolean;
  openThread?(peer: CallPeer): void;
}
