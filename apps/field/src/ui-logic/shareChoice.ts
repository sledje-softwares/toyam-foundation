// Share target screen: what is being shared, in words an operator can check at a glance.
import type { InboxFile } from '../share/intent';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function shareSummary(files: readonly Pick<InboxFile, 'mime'>[]): string {
  let photos = 0; let videos = 0; let audio = 0; let pdfs = 0; let other = 0;
  for (const f of files) {
    if (f.mime.startsWith('image/')) photos++;
    else if (f.mime.startsWith('video/')) videos++;
    else if (f.mime.startsWith('audio/')) audio++;
    else if (f.mime === 'application/pdf') pdfs++;
    else other++;
  }
  const parts = [
    photos && plural(photos, 'photo'), videos && plural(videos, 'video'), audio && plural(audio, 'audio file'),
    pdfs && plural(pdfs, 'PDF'), other && plural(other, 'file'),
  ].filter(Boolean);
  return parts.join(' · ');
}

export const SHARE_OFFLINE_NOTE = 'You are offline. You can still pick a case. The files are saved on this phone and send when you are back online.';

export const shareChooseHint = (n: number) => `Tap the case to add ${n === 1 ? 'this file' : `these ${n} files`}. You can add a caption before sending.`;
