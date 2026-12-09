/**
 * Order photos come from two places: the customer's property overview photo (order form) and the proof photos the
 * technician or sign company upload while fulfilling the order. Only the second kind belongs in the photos section.
 */
export function normalizePhotos(photos: any[] = []) {
  return photos
    .map((p) =>
      typeof p === 'string'
        ? { imageUrl: p, publicId: '' }
        : {
            imageUrl: p?.imageUrl || '',
            publicId: p?.publicId || '',
            ...(p?.source ? { source: p.source as 'order' | 'field' } : {}),
            ...(p?.category ? { category: String(p.category), name: String(p.name || ''), uploadedBy: String(p.uploadedBy || ''), uploadedAt: String(p.uploadedAt || '') } : {}),
          }
    )
    .filter((p) => Boolean(p.imageUrl));
}

/** Tagged 'order', or (older orders, untagged) the same image the order form stored in specifications.uploadedImage. */
export const isPropertyPhoto = (p: { imageUrl?: string; source?: string }, order: any) =>
  p.source === 'order' || (!p.source && !!p.imageUrl && p.imageUrl === order?.specifications?.uploadedImage);

export const fieldPhotos = (order: any) => normalizePhotos(order?.photos).filter((p) => !isPropertyPhoto(p, order));

export const propertyPhotoOf = (order: any) => normalizePhotos(order?.photos).find((p) => isPropertyPhoto(p, order)) || null;
