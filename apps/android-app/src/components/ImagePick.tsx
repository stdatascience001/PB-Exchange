import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

// Photo for the admin chat (same as the chat app's ImageMessage.tsx): pick from the gallery or
// take one with the camera, then shrink it before upload — the server refuses more than 1.4 MB.
const MAX_BYTES = 1_400_000;
const STEPS = [{ side: 1280, q: 0.7 }, { side: 1024, q: 0.55 }, { side: 800, q: 0.45 }];

export interface PickedImage { uri: string; base64: string; width: number; height: number }

// 'denied' = the camera / photos were not allowed; null = nothing chosen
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
  for (const step of STEPS) {
    const longest = Math.max(a.width || 0, a.height || 0);
    const actions: ImageManipulator.Action[] = longest > step.side
      ? [{ resize: a.width >= a.height ? { width: step.side } : { height: step.side } }]
      : [];
    const out = await ImageManipulator.manipulateAsync(a.uri, actions, {
      compress: step.q, format: ImageManipulator.SaveFormat.JPEG, base64: true,
    });
    const base64 = (out.base64 || '').replace(/^data:[^,]*,/, '');
    if (base64.length * 0.75 <= MAX_BYTES) return { uri: out.uri, base64, width: out.width, height: out.height };
  }
  throw new Error('This photo is too large to send');
}
