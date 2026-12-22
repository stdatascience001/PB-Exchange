import { Ionicons } from '@expo/vector-icons';
import { Audio, AVPlaybackStatus } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { API_URL } from '../config';
import { colors, dk, themedStyles } from '../theme';

// Voice messages: the player shown in a chat bubble, and the recorder used by the chat box.
// Only one voice message plays at a time; starting a recording stops it.

export const VOICE_MAX_MS = 120_000; // 2 minutes (the server refuses longer)
export const VOICE_MIN_MS = 700;

export const fmtDuration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// ---- one player at a time --------------------------------------------------------------------
let active: { id: number; pause: () => Promise<unknown> } | null = null;
export async function stopActiveVoice() {
  const a = active;
  active = null;
  try { await a?.pause(); } catch { /* already gone */ }
}

// ---- player (inside a bubble) ----------------------------------------------------------------
export function VoicePlayer({ id, url, durationMs, mine, onError }: {
  id: number; url: string; durationMs: number; mine: boolean; onError?: (message: string) => void;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(durationMs);
  const soundRef = useRef<Audio.Sound | null>(null);

  useEffect(() => () => {
    const s = soundRef.current;
    soundRef.current = null;
    if (active?.id === id) active = null;
    void s?.unloadAsync().catch(() => undefined);
  }, [id]);

  const onStatus = (st: AVPlaybackStatus) => {
    if (!st.isLoaded) {
      if (st.error) { setState('idle'); onError?.('Could not play this voice message'); }
      return;
    }
    // a browser recording (webm) often has no length in the file: keep the one sent with the message
    if (st.durationMillis && Number.isFinite(st.durationMillis)) setDur(st.durationMillis);
    if (st.didJustFinish) {
      setPos(0);
      setState('idle');
      if (active?.id === id) active = null;
      void soundRef.current?.stopAsync().catch(() => undefined);
      return;
    }
    setPos(st.positionMillis);
    setState(st.isPlaying ? 'playing' : st.isBuffering && st.shouldPlay ? 'loading' : 'paused');
  };

  const toggle = async () => {
    if (state === 'loading') return;
    const s = soundRef.current;
    try {
      if (s && state === 'playing') { await s.pauseAsync(); return; }
      if (active && active.id !== id) await stopActiveVoice();
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true }).catch(() => undefined);
      if (s) {
        await s.playAsync();
        active = { id, pause: () => s.pauseAsync() };
        return;
      }
      setState('loading');
      const { sound } = await Audio.Sound.createAsync(
        { uri: `${API_URL}${url}` },
        { shouldPlay: true, progressUpdateIntervalMillis: 200 },
        onStatus,
      );
      soundRef.current = sound;
      active = { id, pause: () => sound.pauseAsync() };
    } catch {
      setState('idle');
      onError?.('Could not play this voice message');
    }
  };

  const total = dur > 0 ? dur : durationMs;
  const progress = total > 0 ? Math.min(1, pos / total) : 0;
  const tint = mine ? dk('#047857', '#6EE7B7') : colors.accent;

  return (
    <View style={styles.player}>
      <Pressable onPress={() => void toggle()} hitSlop={8} style={[styles.playBtn, { backgroundColor: tint }]}
        accessibilityLabel={state === 'playing' ? 'Pause voice message' : 'Play voice message'}>
        {state === 'loading'
          ? <ActivityIndicator size="small" color={colors.white} />
          : <Ionicons name={state === 'playing' ? 'pause' : 'play'} size={17} color={colors.white} style={state === 'playing' ? undefined : { marginLeft: 2 }} />}
      </Pressable>
      <View style={styles.trackWrap}>
        <View style={[styles.track, { backgroundColor: mine ? dk('rgba(4,120,87,0.22)', 'rgba(255,255,255,0.18)') : dk('#D6DBE6', '#2A3548') }]}>
          <View style={[styles.fill, { width: `${progress * 100}%`, backgroundColor: tint }]} />
        </View>
        <View style={[styles.knob, { left: `${progress * 100}%`, backgroundColor: tint }]} />
      </View>
      <View style={styles.side}>
        <Ionicons name="mic" size={13} color={tint} />
        <Text style={styles.dur}>{fmtDuration(state === 'idle' ? total : pos)}</Text>
      </View>
    </View>
  );
}

// ---- recorder ----------------------------------------------------------------------------------
// Small (mono, 48 kbps) so 2 minutes stay well under the server's size limit
function recordingOptions(): Audio.RecordingOptions {
  let webMime = 'audio/webm';
  const MR: any = Platform.OS === 'web' ? (globalThis as any).MediaRecorder : undefined;
  if (MR?.isTypeSupported && !MR.isTypeSupported('audio/webm')) webMime = MR.isTypeSupported('audio/mp4') ? 'audio/mp4' : '';
  return {
    isMeteringEnabled: false,
    android: {
      extension: '.m4a',
      outputFormat: Audio.AndroidOutputFormat.MPEG_4,
      audioEncoder: Audio.AndroidAudioEncoder.AAC,
      sampleRate: 22050,
      numberOfChannels: 1,
      bitRate: 48000,
    },
    ios: {
      extension: '.m4a',
      outputFormat: Audio.IOSOutputFormat.MPEG4AAC,
      audioQuality: Audio.IOSAudioQuality.MEDIUM,
      sampleRate: 22050,
      numberOfChannels: 1,
      bitRate: 48000,
      linearPCMBitDepth: 16,
      linearPCMIsBigEndian: false,
      linearPCMIsFloat: false,
    },
    web: webMime ? { mimeType: webMime, bitsPerSecond: 48000 } : { bitsPerSecond: 48000 },
  };
}

export type RecordResult = { base64: string; durationMs: number };

export class VoiceRecorder {
  private rec: Audio.Recording | null = null;

  // false = the microphone was not allowed
  async start(onTick: (ms: number) => void): Promise<boolean> {
    await stopActiveVoice();
    const perm = await Audio.requestPermissionsAsync();
    if (!perm.granted) return false;
    await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
    const { recording } = await Audio.Recording.createAsync(
      recordingOptions(),
      (st) => { if (st.isRecording) onTick(st.durationMillis); },
      200,
    );
    this.rec = recording;
    return true;
  }

  get isActive() { return !!this.rec; }

  // Stops and gives the file as base64 (null when too short)
  async finish(): Promise<RecordResult | null> {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return null;
    let durationMs = 0;
    try { durationMs = (await rec.getStatusAsync()).durationMillis; } catch { /* use the stop status */ }
    const st = await rec.stopAndUnloadAsync().catch(() => null);
    durationMs = Math.max(durationMs, st?.durationMillis || 0);
    await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(() => undefined);
    const uri = rec.getURI();
    if (!uri) return null;
    try {
      if (durationMs < VOICE_MIN_MS) return null;
      return { base64: await readBase64(uri), durationMs: Math.min(durationMs, VOICE_MAX_MS) };
    } finally {
      void removeFile(uri);
    }
  }

  async cancel() {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return;
    await rec.stopAndUnloadAsync().catch(() => undefined);
    await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(() => undefined);
    const uri = rec.getURI();
    if (uri) void removeFile(uri);
  }
}

async function readBase64(uri: string): Promise<string> {
  if (Platform.OS !== 'web') return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  // web: a blob: link from the browser's recorder
  const blob = await (await fetch(uri)).blob();
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function removeFile(uri: string) {
  if (Platform.OS === 'web') {
    try { URL.revokeObjectURL(uri); } catch { /* ignore */ }
    return;
  }
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

const styles = themedStyles(() => StyleSheet.create({
  player: { flexDirection: 'row', alignItems: 'center', gap: 10, width: 220, maxWidth: '100%', paddingVertical: 2, marginRight: 8 },
  playBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  trackWrap: { flex: 1, height: 14, justifyContent: 'center' },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2 },
  knob: { position: 'absolute', width: 10, height: 10, borderRadius: 5, marginLeft: -5, top: 2 },
  side: { alignItems: 'center', minWidth: 34 },
  dur: { fontSize: 11, color: colors.textMuted, marginTop: 1, fontVariant: ['tabular-nums'] },
}));
