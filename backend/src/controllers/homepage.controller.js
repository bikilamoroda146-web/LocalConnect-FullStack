import { AppError } from '../utils/errors.js'
import { CloudinaryMediaError } from '../services/cloudinary-media.service.js'
import { VideoSignatureError } from '../middleware/homepage-video-upload.js'
import { HomepageAppearanceError, getHomepageAppearance as findAppearance, publishHomepageVideo } from '../services/homepage-appearance.service.js'

export function getHomepageAppearance(prisma) {
  return async (req, res, next) => {
    try {
      const appearance = await findAppearance(prisma)
      res.set('Cache-Control', 'no-store')
      return res.json({ data: appearance })
    } catch (error) {
      return next(error)
    }
  }
}

export function uploadHomepageVideo(prisma, media) {
  return async (req, res, next) => {
    if (!media) return next(new AppError(503, 'MEDIA_UNAVAILABLE', 'Homepage video publishing is not configured.'))
    if (!req.file) return next(new AppError(400, 'INVALID_VIDEO', 'A video file is required.'))

    try {
      const appearance = await publishHomepageVideo({
        prisma,
        media,
        stream: req.file.stream,
        mimetype: req.file.mimetype,
        size: req.file.size,
        uploaded: req.file.cloudinaryUpload,
      })
      return res.json({ data: appearance })
    } catch (error) {
      if (error instanceof HomepageAppearanceError) return next(new AppError(error.status, error.code, error.message))
      if (error instanceof VideoSignatureError) return next(new AppError(400, 'INVALID_VIDEO', error.message))
      if (error instanceof CloudinaryMediaError) return next(new AppError(502, 'MEDIA_UPLOAD_FAILED', 'The homepage video could not be published.'))
      return next(error)
    }
  }
}
