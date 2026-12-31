import React from 'react';
import { StyleProp, Vibration, ViewStyle } from 'react-native';
import InCallManager from 'react-native-incall-manager';
import { RTCPeerConnection, RTCView, mediaDevices } from 'react-native-webrtc';

// Phone (APK) side of the calls: react-native-webrtc for audio / video and
// react-native-incall-manager for the ringtone, ringback, speaker / earpiece and screen-on.
// The web build uses rtc.web.ts (the browser's own WebRTC) instead — same exports.
// Needs a new APK (native code); it does not run in Expo Go.

export const createPeerConnection = (iceServers: unknown[]): any =>
  new RTCPeerConnection({ iceServers: iceServers as any });

export async function getLocalStream(video: boolean): Promise<any> {
  return mediaDevices.getUserMedia({
    audio: true,
    video: video ? { facingMode: 'user', width: 640, height: 480, frameRate: 24 } : false,
  } as any);
}

export const canSwitchCamera = true;
export function switchCamera(stream: any) {
  const track = stream?.getVideoTracks?.()[0];
  track?._switchCamera?.();
}

export const canUseSpeaker = true;

const RING_VIBRATE = [0, 800, 1200];

export const callAudio = {
  // incoming call: the phone's ringtone + vibration
  ringStart() {
    // vibration repeats until answered / declined (the ringtone helper vibrates only once)
    Vibration.vibrate(RING_VIBRATE, true);
    try { InCallManager.startRingtone('_DEFAULT_', undefined as any, '', 45); } catch { /* vibration only */ }
  },
  ringStop() {
    try { InCallManager.stopRingtone(); } catch { /* not ringing */ }
    Vibration.cancel();
  },
  // the call is starting (caller: plays the "ringing" tone until answered)
  start(media: 'audio' | 'video', outgoing: boolean) {
    try {
      InCallManager.start({ media, auto: true, ringback: outgoing ? '_DTMF_' : '' });
      InCallManager.setKeepScreenOn(true);
      InCallManager.setForceSpeakerphoneOn(media === 'video');
    } catch { /* audio routing is best effort */ }
  },
  ringbackStop() {
    try { InCallManager.stopRingback(); } catch { /* none */ }
  },
  speaker(on: boolean) {
    try { InCallManager.setForceSpeakerphoneOn(on); } catch { /* none */ }
  },
  stop() {
    try {
      InCallManager.stopRingback();
      InCallManager.setKeepScreenOn(false);
      InCallManager.stop();
    } catch { /* none */ }
  },
};

export function VideoView({ stream, mirror, style, fit = 'cover' }: {
  stream: any; mirror?: boolean; style?: StyleProp<ViewStyle>; fit?: 'cover' | 'contain';
}) {
  if (!stream) return null;
  return React.createElement(RTCView, {
    streamURL: stream.toURL(), mirror: !!mirror, objectFit: fit, style: style as any, zOrder: mirror ? 1 : 0,
  });
}

// Plays the other side's audio — the phone does this by itself
export function AudioSink(_props: { stream: any }) { return null; }
