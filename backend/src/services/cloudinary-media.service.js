import { configureCloudinary } from '../config/cloudinary.js'

export class CloudinaryMediaError extends Error {
  constructor(message = 'Cloudinary media operation failed.', operation) {
    super(message)
    this.name = 'CloudinaryMediaError'
    this.code = 'CLOUDINARY_MEDIA_ERROR'
    this.operation = operation
  }
}

function safeOperationError(operation) {
  return new CloudinaryMediaError('Cloudinary media operation failed.', operation)
}

export function createCloudinaryMediaService(config, client) {
  const cloudinary = configureCloudinary(config, client)
  const folder = config.cloudinary.videoFolder

  return Object.freeze({
    uploadVideo(stream, options = {}) {
      if (!stream || typeof stream.pipe !== 'function') {
        throw new CloudinaryMediaError('A readable video stream is required.', 'upload')
      }

      return new Promise((resolve, reject) => {
        let settled = false
        const finish = (callback, value) => {
          if (settled) return
          settled = true
          callback(value)
        }

        let uploadStream
        try {
          uploadStream = cloudinary.uploader.upload_stream(
            {
              resource_type: 'video',
              type: 'upload',
              folder,
              overwrite: false,
              invalidate: true,
              ...options,
            },
            (error, result) => {
              if (error || !result?.secure_url || !result?.public_id) {
                finish(reject, safeOperationError('upload'))
                return
              }
              finish(resolve, {
                secureUrl: result.secure_url,
                publicId: result.public_id,
                resourceType: result.resource_type || 'video',
              })
            },
          )
          stream.once?.('error', (error) => finish(reject, error?.code === 'INVALID_VIDEO_SIGNATURE' ? error : safeOperationError('upload')))
          stream.pipe(uploadStream)
        } catch {
          finish(reject, safeOperationError('upload'))
        }
      })
    },

    async deleteVideo(publicId) {
      if (typeof publicId !== 'string' || !publicId.trim()) {
        throw new CloudinaryMediaError('A Cloudinary public ID is required.', 'delete')
      }

      try {
        const result = await cloudinary.uploader.destroy(publicId, {
          resource_type: 'video',
          type: 'upload',
          invalidate: true,
        })
        if (!result || !['ok', 'not found'].includes(result.result)) {
          throw safeOperationError('delete')
        }
        return { publicId, result: result.result }
      } catch (error) {
        if (error instanceof CloudinaryMediaError) throw error
        throw safeOperationError('delete')
      }
    },
  })
}
