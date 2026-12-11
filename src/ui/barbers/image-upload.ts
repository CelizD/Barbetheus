const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

export interface ImageValidationResult {
  readonly ok: boolean;
  readonly error?: string;
}

export function validateImageFile(
  file: Pick<File, 'type' | 'size'>,
  locale: 'es' | 'en' = 'es',
): ImageValidationResult {
  const isEs = locale === 'es';
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    return {
      ok: false,
      error: isEs
        ? 'Formato no permitido. Usa JPG, PNG o WebP.'
        : 'Unsupported format. Please use JPG, PNG, or WebP.',
    };
  }
  if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      error: isEs ? 'La imagen debe pesar máximo 2 MB.' : 'Image must be 2 MB or smaller.',
    };
  }
  return { ok: true };
}

export function readImageFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
        resolve(reader.result);
      } else {
        reject(new Error('Invalid image data'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}
