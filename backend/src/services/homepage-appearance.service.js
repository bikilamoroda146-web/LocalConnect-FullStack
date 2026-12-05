import { logger } from '../utils/logger.js'

export const HOMEPAGE_APPEARANCE_ID = 'homepage'
export const ACCEPTED_HOMEPAGE_VIDEO_TYPES = Object.freeze(['video/mp4', 'video/webm'])
export const MAX_HOMEPAGE_VIDEO_SIZE_BYTES = 50 * 1024 * 1024

export class HomepageAppearanceError extends Error {
  constructor(message, code, status = 400) {
    super(message)
    this.name = 'HomepageAppearanceError'
    this.code = code
    this.status = status
  }
}

const appearanceSelect = { videoUrl: true, videoPublicId: true }

function validateVideo({ stream, mimetype, size }) {
  if (!stream || typeof stream.pipe !== 'function') {
    throw new HomepageAppearanceError('A video file is required.', 'INVALID_VIDEO')
  }
  if (!ACCEPTED_HOMEPAGE_VIDEO_TYPES.includes(mimetype)) {
    throw new HomepageAppearanceError('Only MP4 and WebM videos are supported.', 'INVALID_VIDEO')
  }
  if (!Number.isFinite(size) || size <= 0 || size > MAX_HOMEPAGE_VIDEO_SIZE_BYTES) {
    throw new HomepageAppearanceError('The video must be between 1 byte and 50 MB.', 'VIDEO_TOO_LARGE')
  }
}

export async function getHomepageAppearance(prisma) {
  const appearance = await prisma.homepageAppearance.findUnique({
    where: { id: HOMEPAGE_APPEARANCE_ID },
    select: appearanceSelect,
  })
  return appearance ?? { videoUrl: null, videoPublicId: null }
}

export async function publishHomepageVideo({ prisma, media, stream, mimetype, size, uploaded = null }) {
  if (!uploaded) validateVideo({ stream, mimetype, size })

  const publishedUpload = uploaded ?? await media.uploadVideo(stream)
  let published
  let previousPublicId = null

  try {
    published = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1::int AS lock_acquired FROM (SELECT pg_advisory_xact_lock(2147483646, 1702)) AS advisory_lock`
      const previous = await tx.homepageAppearance.findUnique({
        where: { id: HOMEPAGE_APPEARANCE_ID },
        select: appearanceSelect,
      })
      previousPublicId = previous?.videoPublicId ?? null

      return tx.homepageAppearance.upsert({
        where: { id: HOMEPAGE_APPEARANCE_ID },
        create: {
          id: HOMEPAGE_APPEARANCE_ID,
          videoUrl: publishedUpload.secureUrl,
          videoPublicId: publishedUpload.publicId,
        },
        update: {
          videoUrl: publishedUpload.secureUrl,
          videoPublicId: publishedUpload.publicId,
        },
        select: appearanceSelect,
      })
    })
  } catch (error) {
    try {
      await media.deleteVideo(publishedUpload.publicId)
    } catch {
      logger.warn('Failed to clean up a Cloudinary video after database publication failed.')
    }
    throw error
  }

  if (previousPublicId && previousPublicId !== published.videoPublicId) {
    try {
      await media.deleteVideo(previousPublicId)
    } catch {
      logger.warn('The previous homepage video could not be removed after the replacement was published.')
    }
  }

  return published
}
