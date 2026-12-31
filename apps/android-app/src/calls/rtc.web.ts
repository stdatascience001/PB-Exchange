import React, { useEffect, useRef } from 'react';
import { StyleProp, StyleSheet, ViewStyle } from 'react-native';

// Web build of the staff app (expo start --web): the browser's own WebRTC. Same exports as
// rtc.ts (phone). The ringtone / ringback are short tones made with the Web Audio API.

export const createPeerConnection = (iceServers: unknown[]): any =>
  new (globalThis as any).RTCPeerConnection({ iceServers });

export async function getLocalStream(video: boolean): Promise<any> {
  const md = (globalThis as any).navigator?.mediaDevices;
  if (!md?.getUserMedia) throw new Error('Calls need a secure page (https or localhost)');
  return md.getUserMedia({ audio: true, video: video ? { facingMode: 'user', width: 640, height: 480 } : false });
}

export const canSwitchCamera = false;
export function switchCamera(_stream: any) { /* desktop browsers: one camera */ }

export const canUseSpeaker = false;

let ctx: any = null;
let toneTimer: ReturnType<typeof setInterval> | null = null;
function beep(freq: number, ms: number) {
  try {
    const AC = (globalThis as any).AudioContext || (globalThis as any).webkitAudioContext;
    if (!AC) return;
    ctx = ctx || new AC();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + ms / 1000);
  } catch { /* the browser blocked sound */ }
}
function tone(freq: number, everyMs: number) {
  stopTone();
  beep(freq, 900);
  toneTimer = setInterval(() => beep(freq, 900), everyMs);
}
function stopTone() {
  if (toneTimer) clearInterval(toneTimer);
  toneTimer = null;
}

export const callAudio = {
  ringStart() { tone(660, 2000); },
  ringStop() { stopTone(); },
  start(_media: 'audio' | 'video', outgoing: boolean) { if (outgoing) tone(440, 3000); },
  ringbackStop() { stopTone(); },
  speaker(_on: boolean) { /* the computer's speakers */ },
  stop() { stopTone(); },
};

export function VideoView({ stream, mirror, style, fit = 'cover' }: {
  stream: any; mirror?: boolean; style?: StyleProp<ViewStyle>; fit?: 'cover' | 'contain';
}) {
  const ref = useRef<any>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream || null;
  }, [stream]);
  if (!stream) return null;
  const flat = StyleSheet.flatten(style) || {};
  return React.createElement('video', {
    // always muted: the sound plays through AudioSink (also while the other camera is off)
    ref, autoPlay: true, playsInline: true, muted: true,
    style: { ...(flat as any), objectFit: fit, transform: mirror ? 'scaleX(-1)' : undefined, backgroundColor: '#000' },
  });
}

// Plays the other side's audio (audio and video calls)
export function AudioSink({ stream }: { stream: any }) {
  const ref = useRef<any>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream || null;
  }, [stream]);
  if (!stream) return null;
  return React.createElement('audio', { ref, autoPlay: true });
}
