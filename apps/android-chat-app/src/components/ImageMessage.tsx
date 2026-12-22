import { Ionicons } from '@expo/vector-icons';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import React, { useState } from 'react';
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { API_URL } from '../config';
import { colors, dk, themedStyles } from '../theme';

// Photo messages: choosing a photo (gallery or camera), shrinking it before upload, the picture
// shown in a chat bubble, and the full-screen view on tap.

// The server refuses more than 1.4 MB; a photo is shrunk to 1280 px (JPEG) first, usually 100–400 KB
const MAX_BYTES = 1_400_000;
const STEPS = [{ side: 1280, q: 0.7 }, { side: 1024, q: 0.55 }, { side: 800, q: 0.45 }];

export interface PickedImage { uri: string; base64: string; width: number; height: number }

// 'denied' = the user did not allow the camera / photos; null = nothing chosen
export async function pickImage(source: 'camera' | 'library'): Promise<PickedImage | 'denied' | null> {
  const perm = source === 'camera'
    ? await ImagePicker.requestCameraPermissionsAsync()
    : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) return 'denied';
  const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1, allowsEditing: false, exif: false };
  const res = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
  if (res.canceled || !res.assets?.length) return null;
  return shrink(res.assets[0]);
}

async function shrink(a: { uri: string; width: number; height: number }): Promise<PickedImage> {
  let last: PickedImage | null = null;
  for (const step of STEPS) {
    const longest = Math.max(a.width || 0, a.height || 0);
    const actions: ImageManipulator.Action[] = longest > step.side
      ? [{ resize: a.width >= a.height ? { width: step.side } : { height: step.side } }]
      : [];
    const out = await ImageManipulator.manipulateAsync(a.uri, actions, {
      compress: step.q, format: ImageManipulator.SaveFormat.JPEG, base64: true,
    });
    const base64 = (out.base64 || '').replace(/^data:[^,]*,/, '');
    last = { uri: out.uri, base64, width: out.width, height: out.height };
    if (base64.length * 0.75 <= MAX_BYTES) return last;
  }
  throw new Error('This photo is too large to send');
}

// Size of the picture in a bubble: its own shape, at most 230 × 300
export function bubbleSize(width?: number | null, height?: number | null) {
  const maxW = 230;
  const maxH = 300;
  if (!width || !height) return { width: maxW, height: maxW };
  const s = Math.min(maxW / width, maxH / height, 1.5);
  return { width: Math.max(Math.round(width * s), 120), height: Math.max(Math.round(height * s), 80) };
}

// ---- the picture in a bubble -------------------------------------------------------------------
export function ImageBubble({ url, width, height, onOpen, onLongPress }: {
  url: string; width?: number | null; height?: number | null; onOpen: () => void; onLongPress?: () => void;
}) {
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const size = bubbleSize(width, height);
  return (
    <Pressable onPress={onOpen} onLongPress={onLongPress} delayLongPress={350} style={[styles.frame, size]}
      accessibilityLabel="Photo, tap to open">
      <Image source={{ uri: API_URL + url }} style={size} resizeMode="cover"
        onLoad={() => setState('ok')} onError={() => setState('error')} />
      {state !== 'ok' && (
        <View style={styles.cover}>
          {state === 'loading'
            ? <ActivityIndicator color={colors.textMuted} />
            : (
              <>
                <Ionicons name="image-outline" size={26} color={colors.textMuted} />
                <Text style={styles.coverText}>Photo could not load</Text>
              </>
            )}
        </View>
      )}
    </Pressable>
  );
}

// ---- full screen view ------------------------------------------------------------------------
export function ImageViewer({ url, onClose }: { url: string | null; onClose: () => void }) {
  return (
    <Modal visible={!!url} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.viewer}>
        {!!url && <Image source={{ uri: API_URL + url }} style={styles.full} resizeMode="contain" />}
        <SafeAreaView edges={['top']} style={styles.viewerTop}>
          <Pressable onPress={onClose} hitSlop={12} style={styles.close} accessibilityLabel="Close photo">
            <Ionicons name="close" size={26} color="#FFFFFF" />
          </Pressable>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  frame: { borderRadius: 10, overflow: 'hidden', backgroundColor: dk('#E5E9F0', '#1C2638'), marginBottom: 4 },
  cover: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 6 },
  coverText: { fontSize: 12, color: colors.textMuted },
  viewer: { flex: 1, backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center' },
  full: { width: '100%', height: '100%' },
  viewerTop: { position: 'absolute', top: 0, right: 0, left: 0, alignItems: 'flex-end', padding: 12 },
  close: { width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' },
}));
