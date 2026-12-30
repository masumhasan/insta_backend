import multer from 'multer';
import { keepContext } from '../modules/tenant/context';
import { AppError } from '../utils/apiError';

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

const ALLOWED_DESIGN_MIMES = new Set([
  ...ALLOWED_IMAGE_MIMES,
  'application/pdf',
  'application/postscript',
]);

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB hard cap; portals shrink photos in the browser first (Vercel bodies are capped near 4.5MB)
    files: 10,
  },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new AppError(`Unsupported image format: ${file.mimetype}. Allowed: JPG, PNG, WEBP, GIF, SVG.`, 400));
    }
  },
});

const designUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024, // 20MB max for print/design assets
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_DESIGN_MIMES.has(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new AppError(`Unsupported file format: ${file.mimetype}.`, 400));
    }
  },
});

// keepContext: multer finishes on a stream event, where the request's sign company would be lost.
export const uploadImage = { any: () => keepContext(imageUpload.any()) };
export const uploadDesignFile = { any: () => keepContext(designUpload.any()) };
