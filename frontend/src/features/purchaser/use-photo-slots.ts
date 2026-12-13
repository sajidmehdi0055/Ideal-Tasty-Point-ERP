import { useCallback, useEffect, useRef, useState } from 'react';
import { newIdempotencyKey } from '../../lib/idempotency';
import { describeUploadError, MAX_PHOTOS, preparePhoto, uploadPrepared, type UploadType } from './photo-pipeline';

/**
 * The photo slots of the purchase form (pur-1-contract 7.2 point 4, 13.4):
 * each chosen photo gets a slot with its own Idempotency-Key, is prepared and
 * uploaded at once (at most 2 at a time, 429 retried by itself); a failure
 * shows Retry (same key, same bytes). Only uploaded photos (id + key) are kept
 * with the form in sessionStorage; their thumbnails come from the server.
 */
export type SlotStatus = 'preparing' | 'uploading' | 'retrying' | 'done' | 'error' | 'refused';

export interface PhotoSlot {
  localId: string;
  key: string;
  status: SlotStatus;
  photoId: string | null;
  /** Object URL of the prepared bytes (this tab only); null for a photo restored from the form store. */
  previewUrl: string | null;
  message: string | null;
}

/** What the form store keeps of a slot. */
export interface StoredSlot {
  key: string;
  photoId: string;
}

interface Prepared {
  blob: Blob;
  mediaType: UploadType;
}

let slotSeed = 0;
const nextLocalId = () => `photo-${++slotSeed}`;

export function usePhotoSlots(initial: readonly StoredSlot[]) {
  const [slots, setSlots] = useState<PhotoSlot[]>(() =>
    initial.map(slot => ({ localId: nextLocalId(), key: slot.key, status: 'done', photoId: slot.photoId, previewUrl: null, message: null })),
  );
  const prepared = useRef(new Map<string, Prepared>());
  const removed = useRef(new Set<string>());
  const mounted = useRef(true);
  const slotsRef = useRef(slots);
  useEffect(() => {
    slotsRef.current = slots;
  });

  useEffect(() => {
    mounted.current = true;
    const previews = prepared;
    return () => {
      mounted.current = false;
      for (const slot of slotsRef.current) if (slot.previewUrl) URL.revokeObjectURL(slot.previewUrl);
      previews.current.clear();
    };
  }, []);

  const update = useCallback((localId: string, patch: Partial<PhotoSlot>) => {
    if (!mounted.current || removed.current.has(localId)) return;
    setSlots(current => current.map(slot => (slot.localId === localId ? { ...slot, ...patch } : slot)));
  }, []);

  const upload = useCallback(
    async (localId: string, key: string) => {
      const bytes = prepared.current.get(localId);
      if (!bytes) return;
      update(localId, { status: 'uploading', message: null });
      try {
        const photo = await uploadPrepared(bytes.blob, bytes.mediaType, key, {
          onRateLimited: () => update(localId, { status: 'retrying' }),
          cancelled: () => removed.current.has(localId) || !mounted.current,
        });
        update(localId, { status: 'done', photoId: photo.id, message: null });
      } catch (error) {
        update(localId, { status: 'error', message: describeUploadError(error) });
      }
    },
    [update],
  );

  /** Adds what fits (at most MAX_PHOTOS in all); returns how many chosen files did not fit (21, QA MINOR-1). */
  const add = useCallback(
    (files: readonly File[]): number => {
      const room = MAX_PHOTOS - slotsRef.current.length;
      const chosen = files.slice(0, Math.max(0, room));
      const created = chosen.map(file => ({ file, slot: { localId: nextLocalId(), key: newIdempotencyKey(), status: 'preparing' as const, photoId: null, previewUrl: null, message: null } }));
      const notAdded = files.length - chosen.length;
      if (created.length === 0) return notAdded;
      setSlots(current => [...current, ...created.map(entry => entry.slot)]);
      for (const { file, slot } of created) {
        void preparePhoto(file).then(result => {
          if (!mounted.current || removed.current.has(slot.localId)) return;
          if (!result.ok) {
            update(slot.localId, { status: 'refused', message: result.message });
            return;
          }
          prepared.current.set(slot.localId, { blob: result.blob, mediaType: result.mediaType });
          update(slot.localId, { previewUrl: URL.createObjectURL(result.blob) });
          void upload(slot.localId, slot.key);
        });
      }
      return notAdded;
    },
    [update, upload],
  );

  const retry = useCallback(
    (localId: string) => {
      const slot = slotsRef.current.find(entry => entry.localId === localId);
      if (slot && slot.status === 'error') void upload(localId, slot.key);
    },
    [upload],
  );

  const remove = useCallback((localId: string) => {
    removed.current.add(localId);
    prepared.current.delete(localId);
    setSlots(current => {
      const slot = current.find(entry => entry.localId === localId);
      if (slot?.previewUrl) URL.revokeObjectURL(slot.previewUrl);
      return current.filter(entry => entry.localId !== localId);
    });
  }, []);

  /** Marks the slots of these photo ids as failed (409 PHOTO_NOT_USABLE). */
  const markUnusable = useCallback((photoIds: readonly string[], message: string) => {
    setSlots(current => current.map(slot => (slot.photoId && photoIds.includes(slot.photoId) ? { ...slot, status: 'refused', message } : slot)));
  }, []);

  const busy = slots.some(slot => slot.status === 'preparing' || slot.status === 'uploading' || slot.status === 'retrying');
  const failed = slots.some(slot => slot.status === 'error' || slot.status === 'refused');
  const photoIds = slots.filter(slot => slot.status === 'done' && slot.photoId).map(slot => slot.photoId as string);
  const stored: StoredSlot[] = slots
    .filter(slot => slot.status === 'done' && slot.photoId)
    .map(slot => ({ key: slot.key, photoId: slot.photoId as string }));

  return { slots, add, retry, remove, markUnusable, busy, failed, photoIds, stored };
}
