import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { keepLocalCopy } from './draft';
import { newId } from './turns';
import type { Attachment } from './types';

/** What a pick produced: attachments for the box, and one plain message when something went wrong. */
export type PickResult = { attachments: Attachment[]; message?: string };

const MAX_SIDE = 2048;
const JPEG_QUALITY = 0.8;
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const WEB_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

const COPY = {
  cameraOff: 'Camera access is off. Turn it on in Settings.',
  photosOff: 'Photo access is off. Turn it on in Settings.',
  badImage: "This kind of image can't be sent. Try a JPEG or PNG.",
  convertFailed: "This photo couldn't be prepared. Try another one.",
  pdfTooLarge: 'This file is over 25 MB.',
  pickFailed: "That couldn't be opened. Try again.",
};

/**
 * Every photo is converted to JPEG, longest side 2048 px, quality 0.8, before it becomes a
 * chip (DESIGN.md 4.1, rule 23: HEIC is never sent). On web the picked file is used as-is
 * when it is a JPEG, PNG, GIF or WebP.
 */
async function toJpeg(asset: ImagePicker.ImagePickerAsset): Promise<Attachment | 'bad' | 'failed'> {
  if (Platform.OS === 'web') {
    const type = (asset.mimeType ?? asset.file?.type ?? '').toLowerCase();
    if (!WEB_IMAGE_TYPES.includes(type)) return 'bad';
    const ext = type === 'image/jpeg' ? 'jpg' : type.split('/')[1];
    return {
      id: newId('a'),
      kind: 'photo',
      uri: asset.uri,
      name: asset.fileName || `photo.${ext}`,
      type,
      file: asset.file,
    };
  }
  try {
    const ctx = ImageManipulator.manipulate(asset.uri);
    const longest = Math.max(asset.width || 0, asset.height || 0);
    if (longest > MAX_SIDE) {
      ctx.resize(asset.width >= asset.height ? { width: MAX_SIDE } : { height: MAX_SIDE });
    }
    const image = await ctx.renderAsync();
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY });
    const name = 'photo.jpg';
    return { id: newId('a'), kind: 'photo', uri: keepLocalCopy(saved.uri, name), name, type: 'image/jpeg' };
  } catch {
    return 'failed';
  }
}

async function convertAll(assets: ImagePicker.ImagePickerAsset[]): Promise<PickResult> {
  const attachments: Attachment[] = [];
  let message: string | undefined;
  for (const asset of assets) {
    const out = await toJpeg(asset);
    if (out === 'bad') message = COPY.badImage;
    else if (out === 'failed') message = COPY.convertFailed;
    else attachments.push(out);
  }
  return { attachments, message };
}

export async function pickFromCamera(): Promise<PickResult> {
  try {
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return { attachments: [], message: COPY.cameraOff };
    }
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false });
    if (res.canceled) return { attachments: [] };
    return convertAll(res.assets.slice(0, 1));
  } catch {
    return { attachments: [], message: COPY.pickFailed };
  }
}

/** Up to `room` photos at once (max 5 in the box). */
export async function pickFromLibrary(room: number): Promise<PickResult> {
  if (room <= 0) return { attachments: [] };
  try {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: room > 1,
      selectionLimit: room,
      quality: 1,
      exif: false,
    });
    if (res.canceled) return { attachments: [] };
    return convertAll(res.assets.slice(0, room));
  } catch {
    return { attachments: [], message: COPY.photosOff };
  }
}

export async function pickPdf(): Promise<PickResult> {
  try {
    const res = await DocumentPicker.getDocumentAsync({
      type: 'application/pdf',
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (res.canceled || !res.assets.length) return { attachments: [] };
    const asset = res.assets[0];
    const size = asset.size ?? asset.file?.size ?? 0;
    if (size > MAX_PDF_BYTES) return { attachments: [], message: COPY.pdfTooLarge };
    const name = asset.name?.toLowerCase().endsWith('.pdf') ? asset.name : `${asset.name || 'document'}.pdf`;
    return {
      attachments: [
        {
          id: newId('a'),
          kind: 'pdf',
          uri: keepLocalCopy(asset.uri, name),
          name,
          type: 'application/pdf',
          file: asset.file,
        },
      ],
    };
  } catch {
    return { attachments: [], message: COPY.pickFailed };
  }
}
